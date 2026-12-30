import { t } from "./i18n";

/** Detecta statements perigosos num script para confirmar antes de executar. */

function stripComments(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");
}

/** Divide em statements por ';' fora de aspas (heurística leve). */
function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (const ch of sql) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      cur += ch;
    } else if (ch === ";") {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur);
  return out;
}

const WRITE_KEYWORDS = new Set([
  "insert", "update", "delete", "truncate", "drop", "alter", "create",
  "grant", "revoke", "replace", "merge", "call", "comment", "vacuum",
  "reindex", "cluster", "copy", "rename",
]);

/** Troca literais '…' por '' — texto dentro de string não é comando. Aspas
 *  duplas/crases ficam: são identificadores ("tabela") no Postgres/MySQL. */
function stripStringLiterals(sql: string): string {
  return sql.replace(/'(?:[^'\\]|\\.|'')*'/g, "''");
}

const IDENT = String.raw`[\w."\`\[\]#]+`;

/** Escrita em QUALQUER ponto do statement (não só no 1º token): pega
 *  `WITH d AS (DELETE …) SELECT`, `SELECT … INTO tabela`, `INTO OUTFILE`, EXEC.
 *  Padrões específicos para não confundir funções (`replace()`, `truncate()`). */
const WRITE_ANYWHERE: RegExp[] = [
  /\binsert\s+(ignore\s+)?(into|overwrite)\b/,
  new RegExp(String.raw`\bupdate\s+${IDENT}(\s+(as\s+)?\w+)?\s+set\b`),
  /\bdelete\s+from\b/,
  new RegExp(String.raw`\bdelete\s+${IDENT}\s+from\b`),
  /\bmerge\s+into\b/,
  new RegExp(String.raw`\bmerge\s+${IDENT}(\s+(as\s+)?\w+)?\s+using\b`),
  /\btruncate\s+table\b/,
  /\b(drop|alter|create)\s+(or\s+replace\s+)?((temp|temporary|unlogged|global|local)\s+)?(table|view|index|unique|schema|database|function|procedure|trigger|sequence|type|role|user|materialized|extension|domain|policy|rule|event|login)\b/,
  /\binto\s+(outfile|dumpfile)\b/,
  new RegExp(String.raw`\bselect\b[\s\S]*?\binto\s+((temp|temporary|unlogged)\s+)?(?!@)${IDENT}[\s\S]*\bfrom\b`),
  /\bexec(ute)?\s+[\w\[@]/,
];

/** Tentativas de DESLIGAR o somente-leitura imposto pelo banco na sessão
 *  (engine/isolation.rs): sem isto, `SET … READ WRITE` desfaria a proteção. */
const READ_ONLY_ESCAPE: RegExp[] = [
  /\bread\s+write\b/,
  /\b(default_)?transaction_read_only\b/,
  /\btx_read_only\b/,
  /\bquery_only\b/,
  /\breadonly\s*=/,
];

/** True se o script contém QUALQUER statement de escrita/DDL (ou que desligue
 *  o somente-leitura). Usado pelo modo somente-leitura e pela confirmação de
 *  produção. Espelho: agent/guard.rs::is_write_sql (vetores compartilhados). */
export function isWriteSql(sql: string): boolean {
  for (const raw of splitStatements(stripComments(sql))) {
    const stmt = stripStringLiterals(raw).trim().toLowerCase();
    const first = stmt.split(/\s+/)[0];
    if (WRITE_KEYWORDS.has(first) || first === "reset" || first === "discard") return true;
    if (WRITE_ANYWHERE.some((re) => re.test(stmt))) return true;
    if (READ_ONLY_ESCAPE.some((re) => re.test(stmt))) return true;
  }
  return false;
}

/** Retorna avisos legíveis (idioma da UI) para statements de escrita sem cláusula de escopo. */
export function dangerousStatements(sql: string): string[] {
  const warnings: string[] = [];
  for (const raw of splitStatements(stripComments(sql))) {
    const s = raw.trim();
    if (!s) continue;
    const lower = s.toLowerCase();
    const hasWhere = /\bwhere\b/.test(lower);
    const first = lower.split(/\s+/)[0];
    if (first === "update" && !hasWhere) {
      warnings.push(t("guard.dml.updateNoWhere", { sql: s.slice(0, 80) }));
    } else if (first === "delete" && !hasWhere) {
      warnings.push(t("guard.dml.deleteNoWhere", { sql: s.slice(0, 80) }));
    } else if (first === "truncate") {
      warnings.push(t("guard.dml.truncate", { sql: s.slice(0, 80) }));
    } else if (first === "drop") {
      warnings.push(t("guard.dml.drop", { sql: s.slice(0, 80) }));
    }
  }
  return warnings;
}
