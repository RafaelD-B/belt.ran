// DSL de dados "estilo shell", uniforme entre engines. A mesma gramática de
// alto nível compila para o SQL nativo (engines relacionais) ou para o find()
// do mongosh (MongoDB):
//
//   find <tabela> [where <cond> [and <cond>…]] [order by <col> [asc|desc]] [limit N]
//   count <tabela> [where <cond>…]
//
// Conveniência de shell: valores sem aspas viram string ("pago" ≡ pago); número,
// true/false/null são reconhecidos; `in (a, b)` vira lista; `like x` casa
// substring. É opt-in: só dispara quando a 1ª palavra é `find`/`count`; qualquer
// outra coisa passa direto (SQL/mongosh normais seguem intactos).

import type { DriverKind } from "./types";
import { t } from "./i18n";

type Val =
  | { kind: "str"; v: string }
  | { kind: "num"; v: string }
  | { kind: "bool"; v: boolean }
  | { kind: "null" }
  | { kind: "list"; items: Val[] };

interface Cond {
  col: string;
  op: string; // = != > < >= <= like in
  val: Val;
}

interface Parsed {
  verb: "find" | "count";
  table: string;
  conds: Cond[];
  order?: { col: string; desc: boolean };
  limit?: number;
}

const OP_RE = /^(<>|!=|>=|<=|=|>|<|like|in)$/i;

/** Reconhece o tipo do valor (número/booleano/null/string/lista). */
function parseValue(raw: string): Val {
  const t = raw.trim();
  if (t.startsWith("(") && t.endsWith(")")) {
    const inner = t.slice(1, -1);
    const items = splitTopLevel(inner, ",").map((s) => parseValue(s));
    return { kind: "list", items };
  }
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
    return { kind: "str", v: t.slice(1, -1) };
  }
  if (/^-?\d+(\.\d+)?$/.test(t)) return { kind: "num", v: t };
  if (/^true$/i.test(t)) return { kind: "bool", v: true };
  if (/^false$/i.test(t)) return { kind: "bool", v: false };
  if (/^null$/i.test(t)) return { kind: "null" };
  return { kind: "str", v: t }; // bareword → string
}

/** Split respeitando parênteses e aspas (para listas `in (…)`). */
function splitTopLevel(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (const ch of s) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === sep && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** Quebra a cláusula where em condições por " and " (só AND na v1). */
function splitAnd(where: string): string[] {
  // divide por " and " fora de aspas/parênteses
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  const low = where.toLowerCase();
  for (let i = 0; i < where.length; i++) {
    const ch = where[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth === 0 && low.startsWith(" and ", i)) {
      parts.push(cur);
      cur = "";
      i += 4; // pula " and " (o loop soma +1)
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function parseCond(raw: string): Cond {
  const toks = raw.trim();
  // acha o operador (primeira ocorrência fora de aspas)
  const m = toks.match(/^(\S+)\s*(<>|!=|>=|<=|=|>|<|\blike\b|\bin\b)\s*([\s\S]+)$/i);
  if (!m) throw new Error(t("dsl.badCondition", { raw }));
  const op = m[2].toLowerCase();
  if (!OP_RE.test(op)) throw new Error(t("dsl.badOperator", { op }));
  return { col: m[1], op, val: parseValue(m[3]) };
}

/** Interpreta a entrada; null = não é DSL (passa direto). */
export function parseDsl(input: string): Parsed | null {
  const m = input.trim().match(/^(find|count)\s+(\S+)\s*([\s\S]*)$/i);
  if (!m) return null;
  const verb = m[1].toLowerCase() as "find" | "count";
  const table = m[2].replace(/[;]+$/, "");
  const rest = m[3].replace(/[;]+\s*$/, "").trim();

  const parts = rest.match(
    /^(?:where\s+(?<where>[\s\S]+?))?\s*(?:order\s+by\s+(?<order>[\s\S]+?))?\s*(?:limit\s+(?<limit>\d+))?\s*$/i,
  );
  const conds = parts?.groups?.where ? splitAnd(parts.groups.where).map(parseCond) : [];
  let order: Parsed["order"];
  if (parts?.groups?.order) {
    const o = parts.groups.order.trim().split(/\s+/);
    order = { col: o[0], desc: /^desc$/i.test(o[1] ?? "") };
  }
  const limit = parts?.groups?.limit ? Number(parts.groups.limit) : undefined;
  return { verb, table, conds, order, limit };
}

/* ----------------------------- SQL ----------------------------------- */

function sqlLiteral(v: Val): string {
  switch (v.kind) {
    case "str":
      return `'${v.v.replace(/'/g, "''")}'`;
    case "num":
      return v.v;
    case "bool":
      return v.v ? "true" : "false";
    case "null":
      return "NULL";
    case "list":
      return `(${v.items.map(sqlLiteral).join(", ")})`;
  }
}

function sqlCond(c: Cond): string {
  if (c.op === "in") return `${c.col} IN ${sqlLiteral(c.val)}`;
  if (c.op === "like") {
    const raw = c.val.kind === "str" ? c.val.v : (c.val as { v: string }).v;
    const pat = raw.includes("%") ? raw : `%${raw}%`;
    return `${c.col} LIKE '${pat.replace(/'/g, "''")}'`;
  }
  const op = c.op === "!=" ? "<>" : c.op;
  return `${c.col} ${op} ${sqlLiteral(c.val)}`;
}

function toSql(p: Parsed, driver: DriverKind): string {
  const where = p.conds.length ? ` WHERE ${p.conds.map(sqlCond).join(" AND ")}` : "";
  if (p.verb === "count") return `SELECT COUNT(*) AS total FROM ${p.table}${where};`;

  const orderBy = p.order ? ` ORDER BY ${p.order.col}${p.order.desc ? " DESC" : ""}` : "";
  // SQL Server usa TOP em vez de LIMIT.
  if (driver === "sqlserver") {
    const top = p.limit != null ? `TOP ${p.limit} ` : "";
    return `SELECT ${top}* FROM ${p.table}${where}${orderBy};`;
  }
  const limit = p.limit != null ? ` LIMIT ${p.limit}` : "";
  return `SELECT * FROM ${p.table}${where}${orderBy}${limit};`;
}

/* ---------------------------- MongoDB -------------------------------- */

function mongoValue(v: Val): unknown {
  switch (v.kind) {
    case "str":
      return v.v;
    case "num":
      return v.v.includes(".") ? parseFloat(v.v) : parseInt(v.v, 10);
    case "bool":
      return v.v;
    case "null":
      return null;
    case "list":
      return v.items.map(mongoValue);
  }
}

function mongoFilter(conds: Cond[]): Record<string, unknown> {
  const f: Record<string, unknown> = {};
  for (const c of conds) {
    if (c.op === "=") f[c.col] = mongoValue(c.val);
    else if (c.op === "!=" || c.op === "<>") f[c.col] = { $ne: mongoValue(c.val) };
    else if (c.op === ">") f[c.col] = { $gt: mongoValue(c.val) };
    else if (c.op === "<") f[c.col] = { $lt: mongoValue(c.val) };
    else if (c.op === ">=") f[c.col] = { $gte: mongoValue(c.val) };
    else if (c.op === "<=") f[c.col] = { $lte: mongoValue(c.val) };
    else if (c.op === "in") f[c.col] = { $in: mongoValue(c.val) };
    else if (c.op === "like") {
      const raw = c.val.kind === "str" ? c.val.v : String(mongoValue(c.val));
      f[c.col] = { $regex: raw, $options: "i" };
    }
  }
  return f;
}

function toMongo(p: Parsed): string {
  const filter = JSON.stringify(mongoFilter(p.conds));
  if (p.verb === "count") return `db.${p.table}.countDocuments(${filter})`;
  const sort = p.order ? `.sort(${JSON.stringify({ [p.order.col]: p.order.desc ? -1 : 1 })})` : "";
  const limit = p.limit != null ? `.limit(${p.limit})` : "";
  return `db.${p.table}.find(${filter})${sort}${limit}`;
}

/**
 * Traduz a DSL para a query nativa do driver; `null` se a entrada não é DSL
 * (passa direto) ou o driver não suporta (ex.: Kafka tem sua própria linguagem).
 */
export function translateDsl(input: string, driver: DriverKind): string | null {
  const parsed = parseDsl(input);
  if (!parsed) return null;
  if (driver === "kafka" || driver === "mcp" || driver === "redis" || driver === "dynamodb")
    return null; // têm DSL própria (Dynamo usa PartiQL)
  if (driver === "mongodb") return toMongo(parsed);
  return toSql(parsed, driver);
}
