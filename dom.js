// Functions are serialized individually by Puppeteer. Keep helpers nested.
export function extract() {
  const groups = [],
    texts = [];
  let runs = [],
    skipped = 0,
    visited = 0;
  const flush = () => {
    if (!runs.length) return;
    const source = runs
      .map((x) => x.source)
      .join("")
      .replace(/\s+/gu, " ")
      .trim();
    if (/\p{L}/u.test(source)) {
      groups.push(runs);
      texts.push(source);
    }
    runs = [];
  };

  function collect(node) {
    if (!node.data) return;
    if (/^\s+$/u.test(node.data)) {
      if (runs.length) runs.push({ node, source: node.data });
      return;
    }
    const parent = node.parentElement;
    if (
      !parent ||
      !parent.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      }) ||
      !parseFloat(getComputedStyle(parent).fontSize)
    )
      return;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.right <= 0 || rect.bottom <= 0)
      return;
    // Keep literal addresses and identifiers separate, even in a sentence.
    const literal =
      /(?:https?:\/\/|www\.)[^\s<>]+|[\w.+%-]+@[\w.-]+\.[a-z]{2,}|(?:№\s*)?\d+(?:[-–/][\p{L}\d]+)+|№\s*\d+/giu;
    const matches = [...node.data.matchAll(literal)];
    let offset = 0;
    for (const match of matches) {
      if (match.index > offset) {
        const protectedNode = node.splitText(match.index - offset);
        runs.push({ node, source: node.data });
        node = protectedNode;
      }
      flush();
      offset = match.index + match[0].length;
      node = node.splitText(match[0].length);
    }
    if (node.data) runs.push({ node, source: node.data });
  }

  function walk(element, depth) {
    if (++visited > 50000 || depth > 200) throw new Error("DOM too large");
    if (element.matches("script,style,noscript,template,head")) return;
    const style = getComputedStyle(element);
    if (
      style.display === "none" ||
      style.opacity === "0" ||
      style.contentVisibility === "hidden"
    )
      return;
    if (
      element.matches(
        "pre,code,kbd,samp,textarea,math,[translate=no],.notranslate,[contenteditable=true],br,hr",
      )
    ) {
      flush();
      return;
    }
    if (element.matches("iframe,canvas,object,embed,svg,input,video")) {
      flush();
      if (
        element.getBoundingClientRect().width &&
        (element.matches("iframe,canvas,object,embed,video") ||
          element.querySelector("text") ||
          element.placeholder ||
          element.matches("input[type=submit],input[type=button]"))
      )
        skipped++;
      return;
    }
    const boundary =
      !["inline", "contents"].includes(style.display) ||
      element.matches("a,button,label,[role=button],[lang]");
    if (boundary) flush();
    if (element.shadowRoot) skipped++;
    for (const child of Array.from(element.childNodes)) {
      if (child.nodeType === 3) collect(child);
      else if (child.nodeType === 1) walk(child, depth + 1);
    }
    if (boundary) flush();
  }
  walk(document.body, 0);
  flush();
  Object.defineProperty(globalThis, "__formaTranslateRuns", {
    value: groups,
    configurable: true,
  });
  return { texts, skipped };
}

export function restore(strings, target) {
  const groups = globalThis.__formaTranslateRuns;
  delete globalThis.__formaTranslateRuns;
  if (!groups || strings.length !== groups.length)
    throw new Error("Document changed");
  const boxes = new Map(),
    parents = new Set();
  let unresolved = 0;
  for (const group of groups) {
    for (const { node } of group) {
      let el = node.parentElement;
      if (!el) continue;
      parents.add(el);
      for (
        ;
        el && el !== document.documentElement && !boxes.has(el);
        el = el.parentElement
      ) {
        boxes.set(el, [
          el.scrollWidth - el.clientWidth,
          el.scrollHeight - el.clientHeight,
        ]);
      }
    }
  }

  // Retain original inline elements. Split at word boundaries near their
  // relative source positions, using graphemes for scripts without spaces.
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  groups.forEach((group, i) => {
    const value = strings[i]?.trim();
    if (
      !value ||
      group.some((x) => !x.node.isConnected || x.source !== x.node.data)
    ) {
      unresolved++;
      return;
    }
    const source = group.map((x) => x.source).join("");
    if (source.replace(/\s+/gu, " ").trim() === value) return;
    const active = group.filter((x) => x.source.trim());
    const total = active.reduce((n, x) => n + x.source.trim().length, 0);
    const cuts = [0];
    if (active.length > 1) {
      if (/\s/u.test(value)) {
        for (const m of value.matchAll(/\s+/gu))
          cuts.push(m.index + m[0].length);
      } else if (
        /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(
          value,
        )
      ) {
        for (const m of segmenter.segment(value))
          if (m.index) cuts.push(m.index);
      }
    }
    cuts.push(value.length);
    let pos = 0,
      cumulative = 0;
    active.forEach(({ node, source: raw }, j) => {
      cumulative += raw.trim().length;
      const ideal = (value.length * cumulative) / total;
      const start = cuts[pos];
      if (j === active.length - 1) pos = cuts.length - 1;
      else {
        const enough = cuts.length > active.length;
        const max = enough ? cuts.length - active.length + j : cuts.length - 1;
        if (enough) pos++;
        while (
          pos < max &&
          Math.abs(cuts[pos + 1] - ideal) < Math.abs(cuts[pos] - ideal)
        )
          pos++;
      }
      const prefix = raw.match(/^\s*/u)[0],
        suffix = raw.match(/\s*$/u)[0];
      const part = value.slice(start, cuts[pos]);
      node.data =
        prefix + part.trim() + (suffix || (/\s$/u.test(part) ? " " : ""));
    });
  });
  if (target && /^[a-z]{2,3}$/i.test(target)) {
    document.documentElement.lang = target;
    document.documentElement.dir = /^(ar|he|fa|ur|ps|yi|sd)$/i.test(target)
      ? "rtl"
      : "ltr";
  }
  const set = (el, key, val) => el.style.setProperty(key, val, "important");
  for (const el of parents) {
    set(el, "overflow-wrap", "anywhere");
    if (getComputedStyle(el).webkitLineClamp !== "none")
      set(el, "-webkit-line-clamp", "unset");
  }
  const overflow = () => {
    const problems = [];
    for (const [el, [x, y]] of boxes) {
      if (!el.clientWidth || !el.clientHeight) continue;
      const wide = el.scrollWidth - el.clientWidth > Math.max(0, x) + 2;
      const tall = el.scrollHeight - el.clientHeight > Math.max(0, y) + 2;
      if (wide || tall) problems.push({ el, wide, tall });
    }
    return problems;
  };
  for (let pass = 0; pass < 3; pass++) {
    const problems = overflow();
    if (!problems.length) break;
    for (const { el, wide, tall } of problems) {
      if (wide) {
        set(el, "white-space", "normal");
        set(el, "overflow-wrap", "anywhere");
      }
      if (tall) {
        set(el, "height", "auto");
        set(el, "max-height", "none");
        set(el, "-webkit-line-clamp", "unset");
      }
      if (pass === 2 && parents.has(el)) {
        const size = parseFloat(getComputedStyle(el).fontSize);
        if (size > 12) set(el, "font-size", Math.max(12, size * 0.9) + "px");
      }
    }
  }
  return unresolved + overflow().length;
}
