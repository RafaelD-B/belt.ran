// Scripts do MongoDB no editor: separa os comandos no estilo do mongosh.
//
// Diferente do SQL (sqlcursor.ts), no Mongo um comando termina no `;` OU na quebra de linha
// fora de parênteses/chaves/colchetes — `db.a.find({\n x: 1\n})` é UM comando, e sete linhas
// `db.x.insertOne(…)` seguidas são SETE. Linha que começa com `.` continua a anterior
// (encadeamento). `use <db>` vale para os comandos seguintes, como no shell.
//
// Espelho do lado Rust: `split_script` em `src-tauri/src/engine/mongodb.rs`.

export interface MongoStatement {
  text: string;
  /** Offsets [início, fim) no texto original. */
  start: number;
  end: number;
  /** Linha (1-based) onde o comando começa. */
  line: number;
}

/** Comandos do script, na ordem (comentários `//` e `/* *\/` respeitados, vazios descartados). */
export function mongoStatements(text: string): MongoStatement[] {
  const out: MongoStatement[] = [];
  let start = 0;
  let depth = 0;
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;

  const push = (end: number) => {
    const raw = text.slice(start, end);
    const body = raw.trim();
    if (body && !isOnlyComments(body)) {
      const lead = raw.length - raw.trimStart().length;
      const s = start + lead;
      out.push({ text: body, start: s, end: s + body.length, line: lineOf(text, s) });
    }
    start = end;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const nx = text[i + 1];
    if (lineComment) {
      if (ch !== "\n") continue;
      lineComment = false;
    } else if (blockComment) {
      if (ch === "*" && nx === "/") {
        blockComment = false;
        i++;
      }
      continue;
    } else if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    } else if (ch === "/" && nx === "/") {
      lineComment = true;
      i++;
      continue;
    } else if (ch === "/" && nx === "*") {
      blockComment = true;
      i++;
      continue;
    } else if (ch === "(" || ch === "{" || ch === "[") {
      depth++;
      continue;
    } else if (ch === ")" || ch === "}" || ch === "]") {
      if (depth > 0) depth--;
      continue;
    }
    if (depth > 0) continue;
    if (ch === ";") {
      push(i);
      start = i + 1;
      continue;
    }
    if (ch === "\n") {
      // Encadeamento na linha seguinte (`.toArray()`, `.pretty()`): continua o comando.
      if (/^\s*\./.test(text.slice(i + 1))) continue;
      // Linha que termina em vírgula ou operador ainda não acabou.
      if (/[,.:]\s*$/.test(text.slice(start, i))) continue;
      push(i);
      start = i + 1;
    }
  }
  push(text.length);
  return out;
}

/** `use <db>` (com ou sem `;`) → nome do banco; senão null. */
export function useTarget(statement: string): string | null {
  const m = /^use\s+([^\s;]+)\s*;?$/i.exec(statement.trim());
  return m ? m[1] : null;
}

/**
 * O comando sob o cursor (F5), já com o `use <db>` que vale ali — o último `use` antes dele no
 * script, como no mongosh. Null se o texto não tem comando.
 */
export function mongoStatementAt(text: string, offset: number): string | null {
  const all = mongoStatements(text);
  if (all.length === 0) return null;
  let idx = all.findIndex((s) => offset >= s.start && offset <= s.end);
  if (idx < 0) {
    // Cursor numa linha vazia/após o fim: o comando anterior mais próximo (ou o primeiro).
    idx = 0;
    for (let i = 0; i < all.length; i++) if (all[i].start <= offset) idx = i;
  }
  const stmt = all[idx];
  if (useTarget(stmt.text)) return stmt.text;
  let db: string | null = null;
  for (let i = 0; i < idx; i++) db = useTarget(all[i].text) ?? db;
  return db ? `use ${db}; ${stmt.text}` : stmt.text;
}

function isOnlyComments(s: string): boolean {
  return s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").trim() === "";
}

function lineOf(text: string, offset: number): number {
  let n = 1;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}
