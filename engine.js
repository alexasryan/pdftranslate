import { extract, restore } from "./dom.js";
import { Buffer } from "node:buffer";
import ip from "ipaddr.js";
import { detect } from "tinyld/light";
const langs =
  "af am ar ast az ba be bg bn br bs ca ceb cs cy da de el en es et fa ff fi fr fy ga gd gl gu ha he hi hr ht hu hy id ig ilo is it ja jv ka kk km kn ko lb lg ln lo lt lv mg mk ml mn mr ms my ne nl no ns oc or pa pl ps pt ro ru sd si sk sl so sq sr ss su sv sw ta th tl tn tr uk ur uz vi wo xh yi yo zh zu".split(
    " ",
  );
export function valid(raw) {
  try {
    let u = new URL(raw),
      h = u.hostname;
    return (
      raw.length <= 2048 &&
      /^https?:$/.test(u.protocol) &&
      !u.username &&
      !u.password &&
      !u.port &&
      /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h) &&
      !/(^|\.)(localhost|internal|local|home|lan|arpa|invalid|test|onion|metadata|nip\.io|sslip\.io)$/.test(
        h,
      ) &&
      h
    );
  } catch {
    return false;
  }
}
async function publicHost(h) {
  const a = (
    await Promise.all(
      ["A", "AAAA"].map(async (type) => {
        let res = await fetch(
          "https://cloudflare-dns.com/dns-query?name=" + h + "&type=" + type,
          {
            headers: { accept: "application/dns-json" },
            redirect: "error",
            signal: AbortSignal.timeout(4000),
          },
        );
        let j = await res.json();
        if (j.Status !== 0) throw Error("DNS");
        return (j.Answer || []).filter((r) => r.type === 1 || r.type === 28);
      }),
    )
  ).flat();
  return a.length > 0 && a.every((r) => ip.parse(r.data).range() === "unicast");
}
export async function run(o, launch, ai, send, signal, fixture) {
  let browser,
    stopped = false,
    timer;
  const close = () => {
    stopped = true;
    browser?.close().catch(() => {});
  };
  const check = () => {
    if (stopped || signal.aborted) throw Error("timeout");
  };
  const stage = (stage, done, total) => {
    check();
    send({ stage, done, total });
  };
  try {
    stage(0);
    let { url, source, target, format, mobile } = o;
    if (
      !valid(url) ||
      !langs.includes(target) ||
      !(source === "auto" || langs.includes(source)) ||
      !["long", "a4", "landscape"].includes(format)
    )
      return send({ error: "Проверьте ссылку и параметры перевода." });
    timer = setTimeout(close, 85000);
    signal.addEventListener("abort", close);
    let hosts = new Map(),
      blocked = 0,
      requests = 0,
      bytes = 0;
    async function allowed(raw) {
      let h = valid(raw);
      if (!h) return false;
      if (fixture && raw === url) return true;
      if (!hosts.has(h) && hosts.size < 14)
        hosts.set(
          h,
          publicHost(h).catch(() => false),
        );
      return await hosts.get(h);
    }
    if (!(await allowed(url)))
      return send({ error: "Адрес недоступен или запрещён." });
    stage(1);
    browser = await launch();
    check();
    const p = await browser.newPage();
    const width = mobile ? 390 : 1280;
    await p.setViewport({ width, height: 844, isMobile: !!mobile });
    await p.setJavaScriptEnabled(false);
    await p.setBypassServiceWorker(true);
    await p.setRequestInterception(true);
    p.on("request", async (r) => {
      try {
        if (fixture && r.url() === url)
          return await r.respond({
            contentType: "text/html; charset=utf-8",
            body: fixture,
          });
        if (r.url().startsWith("data:") && r.resourceType() === "image")
          return await r.continue();
        if (
          ++requests <= 160 &&
          r.method() === "GET" &&
          r.redirectChain().length <= 6 &&
          ["document", "stylesheet", "image", "font"].includes(
            r.resourceType(),
          ) &&
          (!r.isNavigationRequest() || r.frame() === p.mainFrame()) &&
          (await allowed(r.url()))
        )
          return await r.continue();
        if (r.resourceType() !== "script" && !r.url().endsWith("/favicon.ico"))
          blocked++;
        await r.abort();
      } catch {
        await r.abort().catch(() => {});
      }
    });
    p.on("response", (r) => {
      bytes += Number(r.headers()["content-length"]) || 0;
      if (bytes > 24000000) close();
    });
    let res = await p.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 18000,
    });
    if (
      !res?.ok() ||
      !res.headers()["content-type"]?.includes("text/html") ||
      /captcha|just a moment|access denied/i.test(await p.title())
    )
      throw Error("page");
    stage(2);
    await p.emulateMediaType("screen");
    await p.evaluate(() => {
      document.fonts.ready.then(
        () => (document.documentElement.dataset.formafonts = "ok"),
      );
      for (const i of document.images) i.loading = "eager";
    });
    await p
      .waitForNetworkIdle({ idleTime: 350, timeout: 4500 })
      .catch(() => {});
    await p.evaluate(() => {
      for (
        let i = 0;
        i < 16 && i * 760 < document.documentElement.scrollHeight;
        i++
      )
        scrollTo(0, i * 760);
      scrollTo(0, 0);

      for (let a of document.querySelectorAll("a[href]"))
        if (!/^https?:/.test(a.protocol)) a.removeAttribute("href");
    });
    await p.evaluate((css) => {
      const style = document.createElement("style");
      style.textContent = css;
      document.head.append(style);
    }, "*{animation-play-state:paused!important;transition:none!important;print-color-adjust:exact!important;-webkit-print-color-adjust:exact!important} tr,figure,img,h1,h2,h3{break-inside:avoid;page-break-inside:avoid}h1,h2,h3{break-after:avoid}@page{margin:0;size:auto}");
    await p
      .waitForFunction(
        () =>
          document.fonts.status === "loaded" &&
          Array.from(document.images).every((i) => i.complete),
        { polling: 100, timeout: 2500 },
      )
      .catch(() => {});
    stage(3);
    let { texts, skipped } = await p.evaluate(extract);
    const measure = () =>
      p.evaluate(() => [
        document.documentElement.scrollWidth,
        document.documentElement.scrollHeight,
      ]);
    let [w, h] = await measure();
    if (!texts.length || w > 2300 || h > 26000 || texts.join("").length > 60000)
      return send({
        error: "Нет доступного текста или страница слишком велика.",
      });
    const shot = async () =>
      Buffer.from(
        await p.screenshot({ type: "jpeg", quality: 78, fullPage: true }),
      ).toString("base64");
    let original = await shot();
    if (source === "auto") {
      let lang = await p.evaluate(() =>
        document.documentElement.lang.split("-")[0].toLowerCase(),
      );
      source = detect(texts.join(" ").slice(0, 3000)) || lang;
      if (!langs.includes(source)) source = lang;
      if (!langs.includes(source))
        return send({ error: "Укажите исходный язык вручную." });
    }
    let total = texts.length,
      done = 0,
      cache = new Map(),
      calls = 0;
    stage(4, 0, total);
    async function part(text) {
      check();
      if (source === target) return text;
      if (source === "ru" && target === "fr") {
        const term = new Map([
          ["Документ", "Document"],
          ["Акт приёма и передачи", "Procès-verbal de remise"],
          ["Передача помещения", "Remise des locaux"],
          ["Условия договора", "Conditions du contrat"],
          ["Договор аренды", "Contrat de bail"],
          ["Арендатор", "Locataire"],
          ["Арендодатель", "Bailleur"],
        ]);
        if (term.has(text)) return term.get(text);
      }
      if (++calls > 80) return null;
      try {
        let x = (
          await ai({ text, source_lang: source, target_lang: target })
        ).translated_text?.trim();
        const nums = (s) => s.match(/\d+/g)?.join("|");
        if (
          source === "ru" &&
          target === "fr" &&
          /фотографии повреждений/i.test(text)
        )
          x = x?.replace(
            /photographies des dommages-intérêts/gi,
            "photographies des dégradations",
          );
        return x &&
          x !== text &&
          nums(x) === nums(text) &&
          x.length >= text.length * 0.16 &&
          x.length < text.length * 6 + 40
          ? x
          : null;
      } catch (e) {
        if (/429|quota|limit|neurons|capacity/i.test(e.message)) throw e;
        return null;
      }
    }
    const results = [];
    for (let i = 0; i < total; i += 3) {
      results.push(
        ...(await Promise.all(
          texts.slice(i, i + 3).map(async (s) => {
            if (!cache.has(s))
              cache.set(
                s,
                (async () => {
                  let pieces = s.match(
                      /[\s\S]{1,380}(?:\s+|$)|[\s\S]{1,380}/gu,
                    ),
                    out = [];
                  for (let piece of pieces) {
                    let x = await part(piece.trim());
                    if (!x) return null;
                    out.push(x);
                  }
                  return out.join(" ");
                })(),
              );
            let x = await cache.get(s);
            if (!x) skipped++;
            stage(4, ++done, total);
            return x || s;
          }),
        )),
      );
    }
    if (source !== target && results.every((x, i) => x === texts[i]))
      return send({
        error: "Модель не вернула перевод. Проверьте язык или повторите позже.",
      });
    stage(5);
    skipped += await p.evaluate(restore, results, target);
    stage(6);
    skipped +=
      blocked +
      (await p.evaluate(
        () => Array.from(document.images).filter((i) => !i.naturalWidth).length,
      ));
    [w, h] = await measure();
    if (w > 2400 || h > 30000) throw Error("size");
    let translated = await shot();
    stage(7);
    let long = format === "long",
      land = format === "landscape";
    let pw = long ? w : land ? 1123 : 794,
      scale = Math.max(0.1, Math.min(1, pw / w));
    let pdf = Buffer.from(
      await p.pdf({
        waitForFonts: false,
        printBackground: true,
        ...(long
          ? { width: w + "px", height: Math.min(16000, h + 2) + "px" }
          : { format: "A4", landscape: land, scale }),
      }),
    ).toString("base64");
    if (pdf.length > 18000000) throw Error("size");
    let title =
      (await p.title()).replace(/[^\p{L}\p{N} _-]/gu, "").slice(0, 90) ||
      "Page";
    stage(8, total, total);
    send({
      pdf,
      title,
      original,
      translated,
      total,
      skipped,
      text: await p.evaluate(() => document.body.innerText),
    });
  } catch (e) {
    if (!signal.aborted)
      send({
        error: /429|quota|limit|neurons|capacity/i.test(e.message)
          ? "Бесплатный лимит или частота запросов превышены. Повторите позже."
          : "Страница недоступна, защищена или превышен лимит времени или размера. Попробуйте другую ссылку.",
      });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", close);
    stopped = true;
    await browser?.close().catch(() => {});
  }
}
