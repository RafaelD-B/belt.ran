/**
 * Detecta, num script SQL, os comandos que mudam o catálogo de objetos
 * (CREATE/DROP/ALTER/RENAME de tabela, view, schema ou banco). Alimenta o
 * autocomplete: o objeto novo aparece na hora (otimista) e o catálogo é
 * recarregado em segundo plano — sem esperar reconectar.
 */

export interface SchemaChange {
  op: "create" | "drop" | "alter";
  kind: "table" | "view" | "schema";
  /** Schema/banco quando o nome vem qualificado (`schema.tabela`). */
  ns?: string;
  /** Nome do objeto (do schema, quando `kind` é "schema"). */
  name: string;
}

/** Remove comentários e troca literais '…' por '' (texto não é comando). */
function clean(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/'(?:[^'\\]|\\.|'')*'/g, "''");
}

/** Divide em statements por `;` fora de aspas/identificadores delimitados. */
function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (const ch of sql) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "`") {
      quote = ch;
      cur += ch;
    } else if (ch === "[") {
      quote = "]";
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

/** Um identificador possivelmente qualificado: `a.b`, `"a"."b"`, `[a].[b]`, `` `a`.`b` ``. */
const IDENT = String.raw`(?:"[^"]+"|\`[^\`]+\`|\[[^\]]+\]|[\w$#@]+)(?:\s*\.\s*(?:"[^"]+"|\`[^\`]+\`|\[[^\]]+\]|[\w$#@]+))*`;

/** Quebra `a.b.c` em partes, tirando as aspas de cada uma. */
function identParts(raw: string): string[] {
  const parts: string[] = [];
  const re = /"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([\w$#@]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) parts.push(m[1] ?? m[2] ?? m[3] ?? m[4]);
  return parts;
}

/** Objeto qualificado → ns (penúltima parte: `db.schema.tab` vira `schema`) + nome. */
function nameOf(raw: string): { ns?: string; name: string } | null {
  const parts = identParts(raw);
  if (parts.length === 0) return null;
  const name = parts[parts.length - 1];
  // Temporárias são da sessão (#tmp no SQL Server): não entram no catálogo.
  if (name.startsWith("#")) return null;
  return parts.length > 1 ? { ns: parts[parts.length - 2], name } : { name };
}

const CREATE_RE = new RegExp(
  String.raw`^create\s+(?:or\s+(?:replace|alter)\s+)?` +
    String.raw`((?:(?:global|local|unlogged|temp|temporary|materialized|external|transient)\s+)*)` +
    String.raw`(table|view|schema|database)\s+(?:if\s+not\s+exists\s+)?(${IDENT})`,
  "i",
);
const DROP_RE = new RegExp(
  String.raw`^drop\s+((?:(?:temp|temporary|materialized|external)\s+)*)` +
    String.raw`(table|view|schema|database)\s+(?:if\s+exists\s+)?(${IDENT}(?:\s*,\s*${IDENT})*)`,
  "i",
);
const ALTER_RE = new RegExp(
  String.raw`^alter\s+(?:materialized\s+)?(table|view)\s+(?:if\s+exists\s+)?(?:only\s+)?(${IDENT})`,
  "i",
);
const RENAME_RE = new RegExp(String.raw`^rename\s+table\s+(${IDENT})\s+to\s+(${IDENT})`, "i");

const isTemp = (mods: string) => /\b(temp|temporary)\b/i.test(mods);

export function schemaChanges(sql: string): SchemaChange[] {
  const out: SchemaChange[] = [];
  for (const raw of splitStatements(clean(sql))) {
    const stmt = raw.trim();
    if (!stmt) continue;

    let m = CREATE_RE.exec(stmt);
    if (m) {
      if (isTemp(m[1])) continue;
      const kind = m[2].toLowerCase();
      const n = nameOf(m[3]);
      if (!n) continue;
      if (kind === "schema" || kind === "database") out.push({ op: "create", kind: "schema", name: n.name });
      else out.push({ op: "create", kind: kind as "table" | "view", ...n });
      continue;
    }

    m = DROP_RE.exec(stmt);
    if (m) {
      if (isTemp(m[1])) continue;
      const kind = m[2].toLowerCase();
      // DROP TABLE a, b, c — cada nome é uma mudança.
      for (const part of m[3].match(new RegExp(IDENT, "g")) ?? []) {
        const n = nameOf(part);
        if (!n) continue;
        if (kind === "schema" || kind === "database") out.push({ op: "drop", kind: "schema", name: n.name });
        else out.push({ op: "drop", kind: kind as "table" | "view", ...n });
      }
      continue;
    }

    m = ALTER_RE.exec(stmt);
    if (m) {
      const n = nameOf(m[2]);
      if (n) out.push({ op: "alter", kind: m[1].toLowerCase() as "table" | "view", ...n });
      continue;
    }

    m = RENAME_RE.exec(stmt);
    if (m) {
      const from = nameOf(m[1]);
      const to = nameOf(m[2]);
      if (from) out.push({ op: "drop", kind: "table", ...from });
      if (to) out.push({ op: "create", kind: "table", ...to });
    }
  }
  return out;
}
