// Auditor de LAYOUT para o QA (`npm run qa`) — cola no console ou roda via javascript_tool.
// Acha defeitos que o teste unitário não vê:
//   1. container COLAPSADO: altura ~0 mas com conteúdo (ex.: o seletor de política que sumia no modal);
//   2. rolagem horizontal na página;
//   3. texto CORTADO: overflow oculto, sem reticências, e o conteúdo não cabe;
//   4. controle fora da janela (botão/campo além da borda da viewport).
(() => {
  const issues = [];
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && cs.display !== "none" && cs.visibility !== "hidden" && +cs.opacity !== 0;
  };
  const name = (el) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 3).join(".") : ""}`;
  for (const el of document.body.querySelectorAll("*")) {
    if (!vis(el) || /^(SCRIPT|STYLE|svg|path|circle|rect|g)$/i.test(el.tagName)) continue;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    // 1) colapsado: sem altura, mas com filhos altos (o conteúdo existe e está espremido a nada)
    if (r.height < 2 && el.scrollHeight > 24 && el.children.length > 0 && cs.overflowY !== "visible") {
      issues.push({ kind: "colapsado", el: name(el), detail: `altura ${r.height.toFixed(1)}px, conteúdo ${el.scrollHeight}px` });
    }
    // 3) texto cortado sem reticências (só elementos com texto direto)
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim());
    if (hasText && (cs.overflowX === "hidden" || cs.overflowX === "clip") && cs.textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) {
      issues.push({ kind: "texto-cortado", el: name(el), detail: `"${el.textContent.trim().slice(0, 30)}" ${el.scrollWidth}px em ${el.clientWidth}px` });
    }
    // 4) controle fora da janela
    if (/^(BUTTON|INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && (r.right > innerWidth + 1 || r.bottom > innerHeight + 1 && cs.position === "fixed")) {
      issues.push({ kind: "fora-da-janela", el: name(el), detail: `direita ${Math.round(r.right)} / janela ${innerWidth}` });
    }
  }
  // 2) rolagem horizontal da página
  if (document.documentElement.scrollWidth > innerWidth + 1) {
    issues.push({ kind: "rolagem-horizontal", el: "html", detail: `${document.documentElement.scrollWidth}px em ${innerWidth}px` });
  }
  const seen = new Set();
  return issues.filter((i) => !seen.has(i.kind + i.el) && seen.add(i.kind + i.el)).slice(0, 25);
})();
