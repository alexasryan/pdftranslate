import { getDocument, GlobalWorkerOptions, Util } from "./pdf.min.mjs";
GlobalWorkerOptions.workerSrc = new URL(
  "./pdf.worker.min.mjs",
  import.meta.url,
).href;
const canvas = (w, h) =>
  Object.assign(document.createElement("canvas"), {
    width: Math.ceil(w),
    height: Math.ceil(h),
  });
function blocks(items, viewport) {
  const rows = [];
  for (const item of items) {
    if (!item.str?.trim()) continue;
    let [a, b, c, d, x, y] = Util.transform(viewport.transform, item.transform),
      size = Math.hypot(c, d),
      w = item.width;
    if (!size || !w) continue;
    let row = rows.at(-1),
      gap = x - (row?.x + row?.w);
    if (
      row &&
      Math.abs(y - row.y) < size * 0.2 &&
      Math.abs(row.size - size) < 1 &&
      gap >= -1 &&
      gap < size * 0.85 &&
      !row.rotated
    ) {
      row.text += (gap > size * 0.1 ? " " : "") + item.str;
      row.w = Math.max(row.w, x + w - row.x);
    } else
      rows.push({
        x,
        y,
        w,
        size,
        text: item.str,
        rotated: Math.abs(b) > 0.01 || a < 0,
      });
  }
  const groups = [];
  for (let row of rows) {
    const g = groups.at(-1),
      prev = g?.rows.at(-1);
    if (
      prev &&
      !prev.rotated &&
      !row.rotated &&
      Math.abs(prev.size - row.size) < 0.5 &&
      Math.abs(prev.x - row.x) < row.size * 0.5 &&
      row.y - prev.y > row.size * 0.85 &&
      row.y - prev.y < row.size * 1.9 &&
      g.text.length + row.text.length < 470 &&
      /\p{L}/u.test(prev.text) &&
      /\p{L}/u.test(row.text)
    ) {
      g.rows.push(row);
      g.text += " " + row.text;
    } else groups.push({ rows: [row], text: row.text });
  }
  return groups;
}
function colors(ctx, r, s) {
  const x = Math.max(0, Math.floor(r.x * s)),
    y = Math.max(0, Math.floor((r.y - r.size * 0.88) * s));
  const data = ctx.getImageData(
    x,
    y,
    Math.max(1, Math.min(700, Math.round(r.w * s))),
    Math.max(1, Math.min(120, Math.round(r.size * s))),
  ).data;
  const counts = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const c = (data[i] << 16) + (data[i + 1] << 8) + data[i + 2];
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  const list = [...counts].sort((a, b) => b[1] - a[1]);
  const rgb = (x) => [x >> 16, (x >> 8) & 255, x & 255],
    bg = rgb(list[0][0]);
  let best = 0,
    fg = bg[0] > 130 ? [0, 0, 0] : [255, 255, 255];
  for (const [color, n] of list.slice(0, 60)) {
    const sample = rgb(color),
      diff = sample.reduce((s, v, i) => s + Math.abs(v - bg[i]), 0);
    if (n > 1 && diff > best) {
      best = diff;
      fg = sample;
    }
  }
  return ["rgb(" + bg + ")", "rgb(" + fg + ")"];
}
function layout(ctx, g) {
  const size = g.rows[0].size,
    width = Math.max(...g.rows.map((r) => r.w));
  const words = g.result.split(/\s+/);
  for (let f = size; f >= size * 0.65; f -= size * 0.035) {
    ctx.font = f + "px Arial,sans-serif";
    let lines = [""];
    for (const word of words) {
      let attempt = (lines.at(-1) + " " + word).trim();
      if (lines.at(-1) && ctx.measureText(attempt).width > width * 1.04)
        lines.push(word);
      else lines[lines.length - 1] = attempt;
    }
    if (
      lines.length <= g.rows.length &&
      lines.every((l) => ctx.measureText(l).width <= width * 1.12)
    )
      return { lines, f, width };
  }
  return { lines: [g.result], f: size * 0.85, width, problem: true };
}
export async function processPdf(
  file,
  source,
  target,
  signal,
  stage,
  openModel,
) {
  let model, task;
  try {
    stage(1);
    task = getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      isEvalSupported: false,
      enableXfa: false,
      maxImageSize: 16000000,
      standardFontDataUrl: new URL("./standard_fonts/", import.meta.url).href,
      cMapUrl: new URL("./cmaps/", import.meta.url).href,
      cMapPacked: true,
    });
    const doc = await task.promise;
    if (doc.numPages > 15) throw Error("Максимум 15 страниц в PDF.");
    stage(2);
    const pages = [],
      jobs = [],
      text = [];
    let compact = 0;
    let skipped = 0,
      blank = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      stage(3, i - 1, doc.numPages);
      const page = await doc.getPage(i),
        v = page.getViewport({ scale: 1 }),
        { items } = await page.getTextContent();
      if (
        Math.max(v.width, v.height) > 5000 ||
        Math.min(v.width, v.height) < 10 ||
        items.length > 12000
      )
        throw Error("Слишком крупная страница PDF.");
      const groups = blocks(items, v);
      let active = 0;
      for (let g of groups) {
        g.text = g.text.trim();
        if (!/\p{L}/u.test(g.text)) continue;
        if (
          g.rows[0].rotated ||
          g.text.length > 900 ||
          /https?:|@/.test(g.text)
        ) {
          skipped++;
          continue;
        }
        jobs.push(g);
        active++;
      }
      if (!active) blank++;
      pages.push({ page, v, groups });
    }
    if (!jobs.length)
      throw Error(
        "Нет доступного текста. Для сканов и PDF из изображений сначала нужно распознавание текста (OCR).",
      );
    if (
      jobs.length > 800 ||
      jobs.reduce((s, g) => s + g.text.length, 0) > 55000
    )
      throw Error("Слишком много текста. Выберите меньший PDF.");
    const sample = jobs
      .map((g) => g.text)
      .join(" ")
      .slice(0, 2500);
    if (source === "auto") {
      if (/[а-яё]{3}/i.test(sample)) source = "ru";
      else if (
        /\b(le|les|des|pour|une|dans|vous|aux|avec|est|sur|du)\b/i.test(
          sample,
        ) ||
        /[éàçè]/i.test(sample)
      )
        source = "fr";
      else if (/\b(the|is|of|this|that|and|to|for|in)\b/i.test(sample))
        source = "en";
      else throw Error("Выберите исходный язык PDF вручную.");
    }
    if (source === target)
      throw Error("Исходный и целевой языки совпадают. Выберите другой язык.");
    stage(4, 0, jobs.length);
    model = await openModel(source, target, signal);
    const cache = new Map();
    let done = 0,
      translatedCount = 0;
    for (const g of jobs) {
      signal.throwIfAborted();
      try {
        if (!cache.has(g.text))
          cache.set(g.text, await model.translate(g.text, { signal }));
        let result = cache.get(g.text)?.trim();
        if (result && source === "ru" && target === "fr") {
          if (g.text === "Документ") result = "Document";
          if (g.text === "Акт приёма и передачи")
            result = "Procès-verbal de remise";
          if (/составляют акт/i.test(g.text))
            result = result.replace(
              /font une loi/i,
              "dressent un procès-verbal",
            );
          if (/фотографии повреждений/i.test(g.text))
            result = result.replace(
              /photos des dommages-intérêts/gi,
              "photos des dégradations",
            );
          if (g.text.includes("№"))
            result = result.replace(/\bn[o°]\s*(?=\d)/gi, "№ ");
        }
        if (
          !result ||
          result === g.text ||
          String(result.match(/\d+/g)) !== String(g.text.match(/\d+/g))
        )
          skipped++;
        else {
          g.result = result;
          translatedCount++;
        }
      } catch {
        skipped++;
      }
      stage(4, ++done, jobs.length);
    }
    if (!translatedCount)
      throw Error(
        "Не удалось перевести текст PDF. Проверьте языки и подключение.",
      );
    const totalH = pages.reduce((n, p) => n + p.v.height + 8, 0),
      maxW = Math.max(...pages.map((p) => p.v.width)),
      k = Math.min(1.7, 1250 / maxW, 11000 / totalH);
    const original = canvas(k * maxW, k * totalH),
      translated = canvas(k * maxW, k * totalH);
    for (let c of [original, translated]) {
      let ctx = c.getContext("2d");
      ctx.fillStyle = "#eee";
      ctx.fillRect(0, 0, c.width, c.height);
    }
    let pdf,
      offset = 0;
    const font = await (
      await fetch(new URL("./DejaVuSans.ttf", import.meta.url), { signal })
    ).arrayBuffer();
    let binary = "";
    for (let i = 0; i < font.byteLength; i += 8192)
      binary += String.fromCharCode(...new Uint8Array(font.slice(i, i + 8192)));
    for (let { page, v, groups } of pages) {
      stage(5, page.pageNumber - 1, pages.length);
      const w = v.width,
        h = v.height,
        s = Math.min(2.4, 3000 / Math.max(w, h)),
        view = page.getViewport({ scale: s }),
        c = canvas(view.width, view.height),
        ctx = c.getContext("2d", { willReadFrequently: true });
      await page.render({ canvasContext: ctx, viewport: view }).promise;
      const preview = (dest) =>
        dest
          .getContext("2d")
          .drawImage(c, ((maxW - w) * k) / 2, offset * k, w * k, h * k);
      preview(original);
      const orientation = w > h ? "l" : "p";
      if (!pdf) {
        pdf = new jspdf.jsPDF({
          unit: "pt",
          format: [w, h],
          orientation,
          compress: true,
          putOnlyUsedFonts: true,
        });
        pdf.addFileToVFS("Forma.ttf", btoa(binary));
        pdf.addFont("Forma.ttf", "Local", "normal");
        pdf.setFont("Local");
      } else pdf.addPage([w, h], orientation);
      const layer = [];
      ctx.scale(s, s);
      for (const g of groups) {
        text.push(g.result || g.text);
        if (!g.result) {
          for (const r of g.rows)
            if (!r.rotated) layer.push({ ...r, f: r.size });
          continue;
        }
        const [background, foreground] = colors(ctx, g.rows[0], s);
        for (const r of g.rows) {
          ctx.fillStyle = background;
          ctx.fillRect(r.x - 0.5, r.y - r.size * 0.92, r.w + 1, r.size * 1.18);
        }
        let { lines, f, width, problem } = layout(ctx, g);
        if (problem) {
          compact++;
          const words = g.result.split(" ");
          lines = g.rows.map((r, i) =>
            words
              .slice(
                Math.floor((i * words.length) / g.rows.length),
                Math.floor(((i + 1) * words.length) / g.rows.length),
              )
              .join(" "),
          );
        }
        ctx.font = f + "px Arial,sans-serif";
        ctx.fillStyle = foreground;
        lines.forEach((line, i) => {
          const r = g.rows[i];
          if (!line) return;
          ctx.fillText(line, r.x, r.y, width);
          layer.push({
            text: line,
            x: r.x,
            y: r.y,
            f,
            w: Math.min(width, ctx.measureText(line).width),
          });
        });
      }
      preview(translated);
      offset += h + 8;
      pdf.addImage(c.toDataURL("image/jpeg", 0.94), "JPEG", 0, 0, w, h);
      for (const r of layer) {
        pdf.setFontSize(r.f);
        pdf.text(r.text, r.x, r.y, {
          renderingMode: "invisible",
          horizontalScale: Math.min(
            1.3,
            r.w / Math.max(1, pdf.getTextWidth(r.text)),
          ),
        });
      }
      for (const a of await page.getAnnotations())
        if (/^https?:\/\//i.test(a.url) && a.rect) {
          const [x, y, end, bottom] = v.convertToViewportRectangle(a.rect);
          pdf.link(
            Math.min(x, end),
            Math.min(y, bottom),
            Math.abs(end - x),
            Math.abs(bottom - y),
            { url: a.url },
          );
        }
      page.cleanup();
      c.width = c.height = 1;
    }
    stage(6);
    if (!pdf || pdf.getNumberOfPages() !== doc.numPages)
      throw Error("Ошибка сборки PDF.");
    stage(7);
    const encode = (c) => c.toDataURL("image/jpeg", 0.9).split(",")[1];
    const result = {
      original: encode(original),
      translated: encode(translated),
      pdf: pdf.output("datauristring").split(",")[1],
      title: file.name.replace(/\.pdf$/i, ""),
      text: text.join("\n"),
      total: jobs.length,
      skipped,
      compact,
      blank,
    };
    stage(8);
    return result;
  } catch (e) {
    if (e.name === "PasswordException")
      throw Error("PDF защищён паролем. Выберите доступную копию.");
    if (e.name === "InvalidPDFException")
      throw Error("Не удалось открыть PDF. Проверьте файл.");
    throw e;
  } finally {
    model?.destroy();
    await task?.destroy();
  }
}
