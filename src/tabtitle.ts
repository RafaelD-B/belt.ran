// Nome exibido da aba: «Consulta 9» não diz nada — com 30 abas abertas fica impossível achar a
// certa. Aba com nome AUTOMÁTICO mostra o objeto que ela consulta (a tabela aberta pela árvore, ou a
// primeira tabela do SQL: FROM/JOIN/UPDATE/INTO, ou a coleção do Mongo). Nome dado à mão é mantido.
// Puro/testável.

import type { QueryTab } from "./types";

/** «Consulta 12» / «Query 12» — o nome que o app dá sozinho a uma aba nova. */
export function isAutoTitle(title: string): boolean {
  return /^(Query|Consulta)\s+\d+$/i.test(title.trim());
}

const unquote = (s: string) => s.replace(/^[`"[]|[`"\]]$/g, "");

/** Objeto principal de um SQL (último segmento de `schema.tabela`), ou null. */
export function mainObjectOf(sql: string): string | null {
  // Ignora comentários para não pegar «from» de dentro de um `-- …`.
  const text = sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--.*$/gm, " ");
  const mongo = /\bdb\s*\.\s*([A-Za-z_$][\w$-]*)\s*\.\s*\w+\s*\(/.exec(text);
  if (mongo) return mongo[1];
  const ident = String.raw`(?:` + "`[^`]+`" + String.raw`|"[^"]+"|\[[^\]]+\]|[\w$#@]+)`;
  const re = new RegExp(String.raw`\b(?:from|join|update|into|table)\s+(${ident}(?:\s*\.\s*${ident})*)`, "i");
  const m = re.exec(text);
  if (!m) return null;
  const last = m[1].split(/\s*\.\s*/).pop() ?? "";
  const name = unquote(last.trim());
  // Palavra-chave no lugar do nome (`FROM (SELECT …)`, `INTO @var`): sem nome útil.
  if (!name || /^(select|values|lateral|unnest)$/i.test(name)) return null;
  return name;
}

type TitleTab = Pick<QueryTab, "kind" | "title" | "sql" | "source"> & { id?: string; docName?: string };

/**
 * Nome a mostrar na aba (o título salvo continua o mesmo — vira tooltip). Com `all` (as abas
 * abertas), nomes derivados repetidos ganham o número da aba — «clientes · 29», «clientes · 31» —
 * para quatro abas na mesma coleção não ficarem idênticas.
 */
export function tabDisplayTitle(tab: TitleTab, all?: readonly TitleTab[]): string {
  const base = baseTitle(tab);
  if (!all || base === tab.title) return base;
  const clash = all.some((o) => o !== tab && (o.id === undefined || o.id !== tab.id) && baseTitle(o) === base);
  if (!clash) return base;
  const n = /(\d+)$/.exec(tab.title)?.[1];
  return n ? `${base} · ${n}` : base;
}

function baseTitle(tab: TitleTab): string {
  if (tab.kind === "notebook") return tab.docName ?? tab.title;
  if (tab.kind !== "query" || !isAutoTitle(tab.title)) return tab.title;
  if (tab.source?.table && !tab.source.sql) return tab.source.table;
  return mainObjectOf(tab.sql ?? "") ?? tab.title;
}
