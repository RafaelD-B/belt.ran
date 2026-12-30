// Edição do grid em SELECT com várias tabelas (JOIN): de qual tabela vem cada coluna do resultado
// e qual tabela pode receber o UPDATE. Puro/testável.
//
// A fonte preferida é o METADADO do driver (`describe_columns` no backend: Postgres via prepare,
// MySQL via COM_STMT_PREPARE, SQL Server via sp_describe_first_result_set), que sabe a tabela e a
// coluna físicas mesmo com alias e JOIN. Sem metadado (SQLite, ClickHouse, Doris), o fallback lê o
// SQL e só aceita o que é inequívoco: `alias.coluna [AS nome]` (ou `coluna`, com uma tabela só).
// O resto fica SÓ LEITURA — melhor uma coluna travada que um UPDATE na tabela errada.

import { maskNested } from "./sqltable";

export interface ColumnOrigin {
  schema: string | null;
  table: string;
  column: string;
}

export interface FromTable {
  schema?: string;
  table: string;
  /** Como o SELECT se refere à tabela: o alias, ou o próprio nome. */
  alias: string;
}

const IDENT = String.raw`(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[A-Za-z_$][\w$]*)`;
const unq = (s: string) => s.replace(/^["`[]|["`\]]$/g, "");
const RESERVED = /^(on|using|where|group|order|having|limit|offset|fetch|for|join|inner|left|right|full|cross|outer|natural|union|window|qualify|lateral|straight_join)$/i;

function stripComments(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Tabelas do FROM/JOIN de um SELECT, com alias. `null` = não é um SELECT que dê para ler
 *  com segurança (subconsulta no FROM, UNION, etc.). */
export function parseFromTables(sql: string): FromTable[] | null {
  const s = maskNested(stripComments(sql));
  if (!/^select\b/i.test(s) || /\bunion\b/i.test(s)) return null;
  const m = /\bfrom\s+(.+?)(?:\s+\b(?:where|group|order|having|limit|offset|fetch|for|window|qualify)\b|;|$)/i.exec(s);
  if (!m) return null;
  // Separa por vírgula e por JOIN; o que vem depois de ON/USING é condição, não tabela.
  const parts = m[1]
    .split(/,|\b(?:natural\s+)?(?:(?:inner|cross|(?:left|right|full)(?:\s+outer)?)\s+)?join\b|\bstraight_join\b/i)
    .map((p) => p.replace(/\s+\b(?:on|using)\b[\s\S]*$/i, "").trim())
    .filter(Boolean);
  const re = new RegExp(String.raw`^(${IDENT})(?:\.(${IDENT}))?(?:\.(${IDENT}))?(?:\s+(?:as\s+)?(${IDENT}))?$`, "i");
  const out: FromTable[] = [];
  for (const p of parts) {
    if (p.startsWith("(")) return null; // tabela derivada
    const x = re.exec(p);
    if (!x) return null;
    const names = [x[1], x[2], x[3]].filter(Boolean).map((n) => unq(n!));
    const table = names.pop()!;
    const schema = names.pop();
    const alias = x[4] && !RESERVED.test(x[4]) ? unq(x[4]) : table;
    out.push(schema ? { schema, table, alias } : { table, alias });
  }
  return out.length ? out : null;
}

/** Itens da lista do SELECT (nível de cima), sem DISTINCT/TOP. */
function selectItems(sql: string): string[] | null {
  const raw = stripComments(sql);
  const s = maskNested(raw);
  const m = /^select\s+(?:distinct\s+|all\s+)?(?:top\s+\(?\s*\d+\s*\)?\s+(?:percent\s+)?)?(.+?)\s+\bfrom\b/i.exec(s);
  if (!m) return null;
  // maskNested preserva as posições: corta o texto ORIGINAL (com parênteses) no mesmo trecho.
  const pos = m.index + m[0].indexOf(m[1]);
  const body = raw.slice(pos, pos + m[1].length);
  const items: string[] = [];
  let depth = 0;
  let cur = "";
  let str = false;
  for (const ch of body) {
    if (ch === "'") str = !str;
    if (!str && ch === "(") depth++;
    if (!str && ch === ")") depth--;
    if (!str && depth === 0 && ch === ",") {
      items.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) items.push(cur.trim());
  return items;
}

/**
 * Fallback sem metadado do driver: a origem de cada coluna do resultado pelo texto do SELECT.
 * Só resolve item de coluna simples; expressão, literal ou função = `null` (só leitura).
 * Retorna `null` quando não dá para alinhar itens e colunas (ex.: `*` com várias tabelas).
 */
export function originsFromSql(sql: string, resultColumns: string[]): (ColumnOrigin | null)[] | null {
  const tables = parseFromTables(sql);
  const items = selectItems(sql);
  if (!tables || !items) return null;
  const byAlias = new Map(tables.map((t) => [t.alias.toLowerCase(), t]));
  const single = tables.length === 1 ? tables[0] : null;
  const colRe = new RegExp(String.raw`^(?:(${IDENT})\.)?(${IDENT}|\*)(?:\s+(?:as\s+)?(${IDENT}))?$`, "i");
  const out: (ColumnOrigin | null)[] = [];
  for (const item of items) {
    const x = colRe.exec(item.trim());
    if (x && x[2] === "*") {
      // `*`/`t.*` só se alinha com UMA tabela no FROM: aí o resultado inteiro é dela.
      if (!single || items.length !== 1) return null;
      return resultColumns.map((c) => ({ schema: single.schema ?? null, table: single.table, column: c }));
    }
    if (!x) {
      out.push(null);
      continue;
    }
    const t = x[1] ? byAlias.get(unq(x[1]).toLowerCase()) : single;
    out.push(t ? { schema: t.schema ?? null, table: t.table, column: unq(x[2]) } : null);
  }
  return out.length === resultColumns.length ? out : null;
}

export interface TableGroup {
  schema: string | null;
  table: string;
  /** Por coluna do RESULTADO: o nome da coluna nesta tabela, ou `null` (não é desta tabela). */
  columns: (string | null)[];
}

const keyOf = (o: { schema: string | null; table: string }) => `${(o.schema ?? "").toLowerCase()}\u0000${o.table.toLowerCase()}`;

/** Agrupa as colunas do resultado por tabela de origem, na ordem em que aparecem. Coluna repetida
 *  (a mesma coluna física duas vezes) só vale na primeira aparição. */
export function groupByTable(origins: (ColumnOrigin | null)[]): TableGroup[] {
  const groups = new Map<string, TableGroup & { seen: Set<string> }>();
  origins.forEach((o, i) => {
    if (!o) return;
    const k = keyOf(o);
    if (!groups.has(k)) groups.set(k, { schema: o.schema, table: o.table, columns: origins.map(() => null), seen: new Set() });
    const g = groups.get(k)!;
    const c = o.column.toLowerCase();
    if (g.seen.has(c)) return;
    g.seen.add(c);
    g.columns[i] = o.column;
  });
  return [...groups.values()].map(({ schema, table, columns }) => ({ schema, table, columns }));
}

/** Colunas da PK que NÃO estão no resultado (comparação sem caixa). */
export function missingKey(columns: (string | null)[], pk: string[]): string[] {
  const have = new Set(columns.filter((c): c is string => !!c).map((c) => c.toLowerCase()));
  return pk.filter((k) => !have.has(k.toLowerCase()));
}

/** A tabela aparece mais de uma vez no FROM (self-join): o metadado não diz de qual alias veio
 *  cada coluna, então ela não pode ser alvo. Sem parse do FROM, não dá para afirmar. */
export function isSelfJoined(sql: string, t: { schema: string | null; table: string }): boolean {
  const tables = parseFromTables(sql);
  if (!tables) return false;
  return tables.filter((x) => x.table.toLowerCase() === t.table.toLowerCase() && (!x.schema || !t.schema || x.schema.toLowerCase() === t.schema.toLowerCase())).length > 1;
}
