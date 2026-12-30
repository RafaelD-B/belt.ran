// Realce de SQL leve (para os blocos de caderno): tokeniza em uma passada e
// devolve HTML com spans. Usado como camada por trás de um textarea transparente
// (técnica do "highlighted textarea"), então NÃO depende do Monaco.

const KEYWORDS =
  "SELECT|FROM|WHERE|GROUP|BY|ORDER|HAVING|LIMIT|OFFSET|JOIN|INNER|LEFT|RIGHT|FULL|OUTER|CROSS|ON|AS|AND|OR|NOT|IN|IS|NULL|LIKE|ILIKE|BETWEEN|EXISTS|UNION|ALL|DISTINCT|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|ALTER|DROP|TABLE|VIEW|INDEX|WITH|CASE|WHEN|THEN|ELSE|END|ASC|DESC|COUNT|SUM|AVG|MIN|MAX|COALESCE|CAST|USING|RETURNING|TRUNCATE|PRIMARY|KEY|FOREIGN|REFERENCES|DEFAULT|CONSTRAINT|TOP";

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const TOKEN = new RegExp(
  [
    "(--[^\\n]*|/\\*[\\s\\S]*?\\*/)", // 1: comentário
    "('(?:[^']|'')*'|\"(?:[^\"]|\"\")*\")", // 2: string / identificador entre aspas
    "(:[a-zA-Z_]\\w*)", // 3: parâmetro :nome
    "(\\b\\d+(?:\\.\\d+)?\\b)", // 4: número
    `(\\b(?:${KEYWORDS})\\b)`, // 5: palavra-chave
  ].join("|"),
  "gi",
);

/** HTML com realce de SQL (já escapado). */
export function highlightSql(sql: string): string {
  return esc(sql).replace(TOKEN, (m, cm, st, pm, num, kw) => {
    if (cm) return `<span class="hl-cm">${m}</span>`;
    if (st) return `<span class="hl-st">${m}</span>`;
    if (pm) return `<span class="hl-pm">${m}</span>`;
    if (num) return `<span class="hl-num">${m}</span>`;
    if (kw) return `<span class="hl-kw">${m}</span>`;
    return m;
  });
}
