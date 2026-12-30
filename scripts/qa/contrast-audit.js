// Auditor de contraste (WCAG) para colar no console do QA (`npm run qa`) ou rodar via javascript_tool.
// Para cada elemento com texto visível: cor do texto vs. fundo EFETIVO (compõe os fundos translúcidos
// dos ancestrais sobre o primeiro opaco). Devolve os piores casos (< 4.5:1; texto grande < 3:1).
(() => {
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 };
  };
  const over = (top, bottom) => {
    const a = top.a + bottom.a * (1 - top.a);
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
    const f = (t, b) => (t * top.a + b * bottom.a * (1 - top.a)) / a;
    return { r: f(top.r, bottom.r), g: f(top.g, bottom.g), b: f(top.b, bottom.b), a };
  };
  const bgOf = (el) => {
    const stack = [];
    for (let e = el; e; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c && c.a > 0) stack.push(c);
      if (c && c.a === 1) break;
    }
    let acc = { r: 255, g: 255, b: 255, a: 1 };
    const root = parse(getComputedStyle(document.documentElement).backgroundColor);
    if (root && root.a > 0) acc = root;
    for (const c of stack.reverse()) acc = over(c, acc);
    return acc;
  };
  const L = (c) => {
    const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => {
    const [hi, lo] = [L(a), L(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const out = new Map();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.nodeValue.trim();
    const el = n.parentElement;
    if (!text || !el || /^(SCRIPT|STYLE|OPTION)$/.test(el.tagName)) continue;
    // Controles desabilitados são isentos no WCAG.
    if (el.closest("button:disabled, input:disabled, select:disabled, textarea:disabled, [aria-disabled=true]")) continue;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (r.width < 2 || r.height < 2 || cs.visibility === "hidden" || cs.display === "none" || +cs.opacity === 0) continue;
    let fg = parse(cs.color);
    if (!fg) continue;
    // Fundo em gradiente/imagem (ex.: botão primário): não dá para medir só pela cor → ignora.
    let grad = false;
    for (let e = el; e; e = e.parentElement) {
      const cs2 = getComputedStyle(e);
      if (cs2.backgroundImage !== "none") { grad = true; break; }
      const c2 = parse(cs2.backgroundColor);
      if (c2 && c2.a === 1) break;
    }
    if (grad) continue;
    const bg = bgOf(el);
    fg = over({ ...fg, a: fg.a * (+cs.opacity || 1) }, bg);
    const size = parseFloat(cs.fontSize), bold = +cs.fontWeight >= 700;
    const large = size >= 24 || (size >= 18.66 && bold);
    const ratioV = ratio(fg, bg);
    const need = large ? 3 : 4.5;
    if (ratioV < need) {
      const key = `${el.tagName.toLowerCase()}.${(el.className && el.className.baseVal === undefined ? el.className : "").toString().trim().split(/\s+/).join(".")}`;
      const prev = out.get(key);
      if (!prev || ratioV < prev.ratio) out.set(key, { sel: key, ratio: +ratioV.toFixed(2), need, sample: text.slice(0, 30), fg: `rgb(${fg.r | 0},${fg.g | 0},${fg.b | 0})`, bg: `rgb(${bg.r | 0},${bg.g | 0},${bg.b | 0})` });
    }
  }
  return [...out.values()].sort((a, b) => a.ratio - b.ratio).slice(0, 25);
})();
