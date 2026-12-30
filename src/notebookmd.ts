// Renderizador de Markdown leve para os blocos de texto dos cadernos.
// Segurança: o HTML é escapado ANTES de qualquer formatação e a URL de um link é
// restrita a http(s) e tem as aspas codificadas — sem isso, uma URL com `"` quebra
// o atributo `href` e injeta um handler de evento (XSS). Ver F-01 no relatório.

function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** HTML seguro a partir de um subconjunto de Markdown (títulos, listas, inline). */
export function renderMarkdown(src: string): string {
  const esc = escHtml(src);
  const lines = esc.split("\n");
  const out: string[] = [];
  let inList = false;
  const inline = (s: string) =>
    s
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>")
      // Link: só http(s); a URL tem `"` codificado para não escapar do atributo.
      .replace(
        /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
        (_m, text: string, url: string) =>
          `<a href="${url.replace(/"/g, "%22")}" target="_blank" rel="noreferrer">${text}</a>`,
      )
      .replace(/(^|\s)@([\w.]+)/g, '$1<span class="nb-mention">@$2</span>');
  for (const line of lines) {
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (h) {
      if (inList) { out.push("</ul>"); inList = false; }
      out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
    } else if (li) {
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push(`<li>${inline(li[1])}</li>`);
    } else if (line.trim() === "") {
      if (inList) { out.push("</ul>"); inList = false; }
    } else {
      if (inList) { out.push("</ul>"); inList = false; }
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  if (inList) out.push("</ul>");
  return out.join("\n");
}
