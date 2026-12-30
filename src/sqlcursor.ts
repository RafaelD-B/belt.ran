// Palavras que INICIAM um novo comando (para separar statements sem ';').
const STMT_STARTERS = new Set([
  "select", "insert", "update", "delete", "with", "create", "alter", "drop",
  "truncate", "merge", "explain", "call", "grant", "revoke", "comment", "copy",
  "refresh", "vacuum", "analyze", "reindex", "begin", "start", "commit",
  "rollback", "savepoint", "declare",
]);
// Se o statement acumulado TERMINA com uma destas, a próxima linha é continuação
// (não é um novo comando) — cobre UNION/JOIN/subconsultas e cláusulas quebradas.
const CONTINUATIONS = new Set([
  "union", "all", "intersect", "except", "minus", "from", "where", "and", "or",
  "join", "inner", "left", "right", "full", "cross", "on", "using", "group",
  "order", "by", "having", "limit", "offset", "into", "as", "select", "values",
  "set", "when", "then", "else", "case", "in", "not", "like", "between", "returning",
]);

/**
 * Limites de cada statement no buffer. Além do `;`, quebra também quando uma
 * NOVA LINHA começa com uma palavra de comando (SELECT/INSERT/…) — assim rodar
 * "o statement sob o cursor" funciona mesmo sem ponto e vírgula entre eles.
 * Respeita strings, comentários e parênteses; e não quebra em CTE (`with …`),
 * em `UNION`/`JOIN` nem em linhas de continuação (from/where/vírgula/`(`).
 */
export function statementBounds(sql: string): Array<[number, number]> {
  const bounds: Array<[number, number]> = [];
  let start = 0;
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;
  let depth = 0;
  const push = (end: number) => {
    if (sql.slice(start, end).trim()) bounds.push([start, end]);
    start = end;
  };
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const nx = sql[i + 1];
    if (lineComment) {
      if (ch === "\n") lineComment = false;
      else continue;
    } else if (blockComment) {
      if (ch === "*" && nx === "/") {
        blockComment = false;
        i++;
      }
      continue;
    } else if (quote) {
      if (ch === quote) quote = null;
      continue;
    } else if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    } else if (ch === "-" && nx === "-") {
      lineComment = true;
      i++;
      continue;
    } else if (ch === "/" && nx === "*") {
      blockComment = true;
      i++;
      continue;
    } else if (ch === "(") {
      depth++;
      continue;
    } else if (ch === ")") {
      if (depth > 0) depth--;
      continue;
    }
    if (depth > 0) continue;
    if (ch === ";") {
      push(i); // fecha o statement ANTES do ';'
      start = i + 1; // o próximo começa depois do ';'
      continue;
    }
    if (ch === "\n") {
      // A próxima linha começa com uma palavra de comando?
      const m = sql.slice(i + 1).match(/^\s*([a-zA-Z_]+)/);
      if (!m) continue;
      if (!STMT_STARTERS.has(m[1].toLowerCase())) continue;
      const cur = sql.slice(start, i).trim();
      if (!cur) continue;
      const first = cur.toLowerCase().split(/\s+/, 1)[0];
      if (first === "with") continue; // CTE: o SELECT final é do próprio WITH
      if (cur.endsWith(",") || cur.endsWith("(")) continue; // continuação óbvia
      const lastTok = (cur.match(/([a-zA-Z_]+)\s*$/)?.[1] ?? "").toLowerCase();
      if (CONTINUATIONS.has(lastTok)) continue; // UNION/JOIN/from/where/…
      push(i + 1);
    }
  }
  push(sql.length);
  return bounds;
}

/** Encontra o statement que contém o offset do cursor (ver statementBounds). */
export function statementAtOffset(sql: string, offset: number): string | null {
  const bounds = statementBounds(sql);
  if (bounds.length === 0) return null;
  for (const [a, b] of bounds) {
    if (offset >= a && offset <= b) return sql.slice(a, b).trim();
  }
  // cursor após o último limite: cai no statement não-vazio mais próximo antes
  for (let i = bounds.length - 1; i >= 0; i--) {
    const [a, b] = bounds[i];
    if (a <= offset) return sql.slice(a, b).trim();
  }
  return null;
}

/**
 * MySQL/Doris: `--` só inicia comentário se seguido de espaço/controle; um
 * comentário colado (`--nota`) vira erro de sintaxe. Inserimos um espaço APENAS
 * quando o `--` abre a linha (após a indentação) — caso inequívoco de comentário.
 * Nunca mexe no meio de expressões, então `SELECT 5--3` (= 5-(-3)) fica intacto.
 */
export function spaceMysqlLineComments(sql: string): string {
  return sql.replace(/^([ \t]*)--(?=\S)/gm, "$1-- ");
}

export interface BindVar {
  name: string;
}

/** Detecta parâmetros :nome (ignora o cast :: do Postgres). */
export function findBindVars(sql: string): string[] {
  const found = new Set<string>();
  const re = /(^|[^:]):([a-zA-Z_]\w*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql))) found.add(m[2]);
  return [...found];
}

/** Substitui :nome pelos valores (como literais SQL já escapados). */
/**
 * Substitui os bind vars `:nome` pelos valores. `quote` controla o engine:
 * - `true` (SQL): vira literal SQL — `'valor'` (aspas escapadas) ou `NULL` se vazio.
 * - `false` (engines de comando: Redis/Kafka/Mongo/…): valor CRU, sem aspas SQL, para
 *   `GET user:id` com id=42 virar `GET user:42` (e não `user:'42'`). Isso é o que faz
 *   um mesmo `:id` funcionar num bloco Postgres e num bloco Redis do mesmo caderno.
 */
export function applyBindVars(sql: string, values: Record<string, string>, quote = true): string {
  return sql.replace(/(^|[^:]):([a-zA-Z_]\w*)/g, (whole, pre: string, name: string) => {
    if (!(name in values)) return whole;
    const v = values[name];
    if (!quote) return `${pre}${v}`;
    const lit = v === "" ? "NULL" : `'${v.replace(/'/g, "''")}'`;
    return `${pre}${lit}`;
  });
}
