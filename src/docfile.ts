// Doc ↔ arquivo Markdown (git-friendly). Blocos de texto viram markdown puro;
// SQL vira cerca ```sql; gráfico vira ```chart com uma linha de config. Assim
// os cadernos podem viver numa pasta versionada por git (diff/PR de graça).

export interface FileCell {
  kind: "md" | "sql" | "chart";
  text: string;
  chart?: { label: number; value: number; type: "bar" | "line" | "pie" };
  /** Notebook cross-engine: conexão própria do bloco, anotada na cerca como
   *  `conn=<conexão>` (ex.: ```sql conn=redis-cache). Ausente = herda a do doc. */
  profileId?: string;
}

/** `conn=<valor>`: entre aspas quando o valor tem espaço ou aspas (nomes de
 *  conexão como «Demo (local)»), com `\"` escapando as aspas internas. */
export function connToken(value: string): string {
  return /^[^\s"]+$/.test(value) ? `conn=${value}` : `conn="${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Lê o `conn=` de uma info de cerca/cabeçalho (com ou sem aspas). */
export function parseConnToken(info: string): string | undefined {
  const m = info.match(/\bconn=(?:"((?:[^"\\]|\\.)*)"|(\S+))/);
  if (!m) return undefined;
  return m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2];
}

/** Info string da cerca: linguagem + `conn=<conexão>` do bloco, quando houver. */
function fenceInfo(lang: string, c: FileCell): string {
  return c.profileId ? `${lang} ${connToken(c.profileId)}` : lang;
}

/** Serializa os blocos num Markdown. */
export function docToMarkdown(cells: FileCell[]): string {
  return cells
    .map((c) => {
      if (c.kind === "sql") return "```" + fenceInfo("sql", c) + "\n" + c.text.trimEnd() + "\n```";
      if (c.kind === "chart") {
        const cfg = c.chart
          ? `-- chart: label=${c.chart.label} value=${c.chart.value} type=${c.chart.type}\n`
          : "";
        return "```" + fenceInfo("chart", c) + "\n" + cfg + c.text.trimEnd() + "\n```";
      }
      return c.text.trimEnd();
    })
    .join("\n\n")
    .trimEnd() + "\n";
}

function parseChartConfig(line: string): FileCell["chart"] | undefined {
  const m = line.match(/^--\s*chart:\s*label=(\d+)\s+value=(\d+)\s+type=(bar|line|pie)/);
  if (!m) return undefined;
  return { label: Number(m[1]), value: Number(m[2]), type: m[3] as "bar" | "line" | "pie" };
}

/** Reconstrói os blocos a partir do Markdown (cercas ```sql / ```chart). */
export function markdownToCells(md: string): FileCell[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const cells: FileCell[] = [];
  let mdBuf: string[] = [];
  const flushMd = () => {
    const text = mdBuf.join("\n").trim();
    if (text) cells.push({ kind: "md", text });
    mdBuf = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const fence = lines[i].match(/^```(\w+)?\s*(.*)$/);
    if (fence) {
      flushMd();
      const lang = (fence[1] ?? "").toLowerCase();
      const info = fence[2] ?? "";
      // Conexão própria do bloco anotada como `conn=<profileId>` na info da cerca.
      const conn = parseConnToken(info);
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      if (lang === "sql") {
        cells.push({ kind: "sql", text: body.join("\n").trim(), profileId: conn });
      } else if (lang === "chart") {
        let chart: FileCell["chart"];
        if (body[0]) {
          const c = parseChartConfig(body[0]);
          if (c) {
            chart = c;
            body.shift();
          }
        }
        cells.push({ kind: "chart", text: body.join("\n").trim(), chart, profileId: conn });
      } else {
        // linguagem desconhecida → preserva como bloco de código no markdown
        mdBuf.push("```" + (info ? `${lang} ${info}` : lang), ...body, "```");
        flushMd();
      }
      continue;
    }
    mdBuf.push(lines[i]);
  }
  flushMd();
  return cells;
}
