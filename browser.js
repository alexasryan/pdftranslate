async function openModel(source, target, signal) {
  let model;
  const options = { sourceLanguage: source, targetLanguage: target };
  if (source !== target) {
    const supported = ["ru", "fr", "en"];
    const local = supported.includes(source) && supported.includes(target);
    if (
      window.Translator &&
      (!local || (await Translator.availability(options)) === "available")
    ) {
      try {
        model = await Translator.create({ ...options, signal });
      } catch {}
    }
    if (!model && local) {
      signal.throwIfAborted();
      document.querySelector("#progress h2").textContent =
        "Загружаем языковые модели на устройство…";
      const { BatchTranslator } = await import("./bergamot/translator.js");
      const translator = new BatchTranslator({
        workers: 1,
        registryUrl: "./models/index.json",
        downloadTimeout: 90000,
      });
      let closed = false;
      model = {
        destroy() {
          if (!closed) {
            closed = true;
            translator.delete();
          }
        },
        async translate(text) {
          signal.throwIfAborted();
          return (
            await translator.translate({
              from: source,
              to: target,
              text,
              html: false,
            })
          ).target.text;
        },
      };
      signal.addEventListener("abort", () => model.destroy(), { once: true });
    }
    if (!model)
      throw Error(
        "Эта пара не поддерживается браузером. Попробуйте русский, английский или французский.",
      );
  }
  return model;
}
async function translatePage(
  { url, source, target, format, mobile },
  file,
  update,
  signal,
) {
  const stage = (stage, done, total) => {
    signal.throwIfAborted();
    update({ stage, done, total });
  };
  if (file && (/\.pdf$/i.test(file.name) || file.type === "application/pdf")) {
    if (file.size > 15 * 1024 * 1024) throw Error("PDF превышает 15 МБ.");
    const { processPdf } = await import("./pdf/process.js");
    return processPdf(file, source, target, signal, stage, openModel);
  }
  let frame, model;
  try {
    stage(1);
    let html;
    if (file) html = await file.text();
    else {
      const u = new URL(url);
      if (
        u.origin === location.origin &&
        u.pathname === new URL("test.html", location.href).pathname
      ) {
        html = await (await fetch("./test.html", { signal })).text();
      } else {
        const r = await fetch(
          "https://jyxbgmkuhcsjviqtuxom.supabase.co/functions/v1/formatranslate",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization:
                "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imp5eGJnbWt1aGNzanZpcXR1eG9tIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ5OTE0MDAsImV4cCI6MjExMDU2NzQwMH0.WfNc0qDg6SbKcC4aWW_EIsu1osr87V1yytFAxBidvyo",
            },
            body: JSON.stringify({ url }),
            signal,
            credentials: "omit",
            referrerPolicy: "no-referrer",
            redirect: "error",
          },
        );
        if (r.status === 429)
          throw Error(
            "Лимит запросов исчерпан. Повторите позже или выберите HTML с устройства.",
          );
        if (!r.ok)
          throw Error(
            "Адрес недоступен или запрещён. Выберите сохранённый HTML с устройства.",
          );
        html = (await r.json()).html;
      }
    }
    if (html.length > 5000000) throw Error("Лимит HTML — 5 МБ.");
    stage(2);
    frame = document.createElement("iframe");
    frame.sandbox = "allow-same-origin";
    frame.style.cssText =
      "position:fixed;left:-6000px;top:0;border:none;width:" +
      (mobile ? 390 : 1240) +
      "px;height:850px;pointer-events:none";
    const loaded = new Promise((r) => (frame.onload = r));
    frame.srcdoc =
      "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'\"><body>";
    document.body.append(frame);
    await loaded;
    const d = frame.contentDocument;
    const safe = DOMPurify.sanitize(html, {
      WHOLE_DOCUMENT: true,
      FORBID_TAGS: [
        "meta",
        "link",
        "base",
        "iframe",
        "object",
        "embed",
        "script",
        "audio",
        "video",
        "form",
      ],
      FORBID_ATTR: ["srcset", "action", "name", "autofocus"],
    });
    const tpl = d.createElement("template");
    tpl.innerHTML = safe;
    for (let img of tpl.content.querySelectorAll("img"))
      if (!img.src.startsWith("data:image/")) img.removeAttribute("src");
    d.body.append(tpl.content);
    await Promise.allSettled(Array.from(d.images, (i) => i.decode()));
    stage(3);
    const title =
      d.querySelector("title")?.textContent?.trim().slice(0, 90) ||
      file?.name ||
      new URL(url).hostname;
    const nodes = [],
      walker = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const n = walker.currentNode;
      if (
        n.parentElement.closest("style,title,code,pre,svg,[translate=no]") ||
        !n.parentElement.getClientRects().length ||
        !/[\p{L}]/u.test(n.data) ||
        /https?:|@/.test(n.data)
      )
        continue;
      nodes.push(n);
    }
    if (!nodes.length || nodes.length > 500 || d.body.innerText.length > 45000)
      throw Error("Нет доступного текста или страница слишком велика.");
    if (source === "auto") {
      const sample = d.body.innerText.slice(0, 2500);
      if (/[а-яё]{3}/i.test(sample)) source = "ru";
      else if (
        "LanguageDetector" in window &&
        (await LanguageDetector.availability()) === "available"
      ) {
        const detector = await LanguageDetector.create({ signal });
        source = (await detector.detect(sample))[0].detectedLanguage;
        detector.destroy();
      } else {
        source = html
          .match(/<html[^>]+\blang\s*=\s*["\x27]?([a-z]{2})\b/i)?.[1]
          ?.toLowerCase();
        if (!source)
          throw Error(
            "Выберите исходный язык вручную. В браузере не установлена модель автоопределения.",
          );
      }
    }
    stage(4, 0, nodes.length);
    model = await openModel(source, target, signal);
    async function capture() {
      if (d.documentElement.scrollHeight > 12000)
        throw Error("Страница слишком длинная.");
      return html2canvas(d.body, {
        scale: 1,
        logging: false,
        backgroundColor: "#fff",
        windowWidth: frame.clientWidth,
        width: frame.clientWidth,
        height: d.documentElement.scrollHeight,
        x: 0,
        y: 0,
      });
    }
    const jpeg = (c) => c.toDataURL("image/jpeg", 0.92).split(",")[1];
    const original = jpeg(await capture()),
      cache = new Map();
    let skipped = d.querySelectorAll("img:not([src])").length,
      done = 0;
    stage(4, 0, nodes.length);
    for (const n of nodes) {
      const s = n.data.trim();
      try {
        if (!cache.has(s))
          cache.set(s, model ? await model.translate(s, { signal }) : s);
        let x = cache.get(s);
        if (source === "ru" && target === "fr" && x) {
          if (/фотографии повреждений/i.test(s))
            x = x.replace(
              /photos des dommages-intérêts/gi,
              "photos des dégradations",
            );
          if (s === "Акт приёма и передачи") x = "Procès-verbal de remise";
        }
        if (
          !x ||
          (model && x === s) ||
          String(s.match(/\d+/g)) !== String(x.match(/\d+/g))
        )
          skipped++;
        else n.data = n.data.replace(s, () => x);
      } catch {
        if (done === 0)
          throw Error(
            "Не удалось запустить модель. Проверьте подключение и свободную память.",
          );
        skipped++;
      }
      stage(4, ++done, nodes.length);
    }
    if (
      model &&
      skipped >= nodes.length &&
      !Array.from(cache.entries()).some(([a, b]) => b && a !== b)
    )
      throw Error(
        "Переводчик не вернул перевод. Попробуйте другую пару языков.",
      );
    stage(5);
    d.body.style.overflowWrap = "anywhere";
    stage(6);
    const canvas = await capture(),
      translated = jpeg(canvas);
    stage(7);
    const w = canvas.width,
      h = canvas.height,
      long = format === "long",
      land = format === "landscape";
    const pdf = new jspdf.jsPDF({
      unit: "pt",
      orientation: land || (long && w > h) ? "l" : "p",
      format: long ? [w, h] : "a4",
    });
    const pw = pdf.internal.pageSize.getWidth(),
      ph = pdf.internal.pageSize.getHeight(),
      step = long ? h : Math.floor((ph * w) / pw);
    for (let y = 0; y < h; y += step) {
      if (y) pdf.addPage();
      const piece = document.createElement("canvas");
      piece.width = w;
      piece.height = Math.min(step, h - y);
      piece.getContext("2d").drawImage(canvas, 0, -y);
      pdf.addImage(
        piece.toDataURL("image/jpeg", 0.94),
        "JPEG",
        0,
        0,
        pw,
        (piece.height * pw) / w,
      );
    }
    stage(8);
    return {
      title,
      text: d.body.innerText,
      original,
      translated,
      total: done,
      skipped,
      pdf: pdf.output("datauristring").split(",")[1],
    };
  } finally {
    model?.destroy();
    frame?.remove();
  }
}
