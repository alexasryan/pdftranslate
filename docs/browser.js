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
  let frame, model;
  try {
    stage(1);
    let html;
    if (file) html = await file.text();
    else {
      try {
        const u = new URL(url);
        if (
          u.protocol !== "https:" ||
          /^(?:[\d.]+|.*\.(?:local|internal|lan))$/.test(u.hostname)
        )
          throw Error();
        const r = await fetch(url, {
          signal,
          credentials: "omit",
          referrerPolicy: "no-referrer",
          redirect: "error",
        });
        if (!r.ok || !r.headers.get("content-type")?.includes("text/html"))
          throw Error();
        html = await r.text();
      } catch {
        throw Error(
          "Сайт не разрешает чтение или недоступен. Сохраните страницу как HTML и выберите файл.",
        );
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
      if ("LanguageDetector" in window) {
        const detector = await LanguageDetector.create({ signal });
        source = (await detector.detect(sample))[0].detectedLanguage;
        detector.destroy();
      } else source = /[а-яё]/i.test(sample) ? "ru" : "en";
    }
    const options = { sourceLanguage: source, targetLanguage: target };
    if (source !== target) {
      if (
        !window.Translator ||
        (await Translator.availability(options)) === "unavailable"
      )
        throw Error(
          "Для этой пары нужен встроенный переводчик настольного Chrome. Выберите другую пару или откройте сайт в Chrome.",
        );
      model = await Translator.create({ ...options, signal });
    }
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
        const x = cache.get(s);
        if (
          !x ||
          (model && x === s) ||
          String(s.match(/\d+/g)) !== String(x.match(/\d+/g))
        )
          skipped++;
        else n.data = n.data.replace(s, () => x);
      } catch {
        skipped++;
      }
      stage(4, ++done, nodes.length);
    }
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
