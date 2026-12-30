// Citação de literais e identificadores SQL por engine.
// Segurança (F-03): identificadores vindos do catálogo do banco são envolvidos em
// delimitadores; sem dobrar o delimitador embutido, um objeto com nome malicioso
// (ex.: `a"b`) quebraria a query gerada. Literais usam aspas simples dobradas.

import type { DriverKind } from "./types";

/** Literal string SQL (aspas simples, dobrando as internas). */
export function quote(literal: string): string {
  return `'${literal.replace(/'/g, "''")}'`;
}

/** Dobra o caractere delimitador dentro do identificador. */
function esc(id: string, delim: string): string {
  return id.split(delim).join(delim + delim);
}

/** Um identificador (coluna, schema…) delimitado e escapado, por engine SQL. */
export function quoteIdent(driver: DriverKind, id: string): string {
  if (driver === "sqlserver") return `[${esc(id, "]")}]`;
  const q = driver === "postgres" ? '"' : "`";
  return `${q}${esc(id, q)}${q}`;
}

/** Nome qualificado (schema.objeto) já delimitado e escapado, por engine. */
export function qualifiedName(driver: DriverKind, namespace: string, name: string): string {
  if (driver === "kafka") return name; // tópico
  if (driver === "redis") return name; // chave
  if (driver === "dynamodb") return name; // tabela
  if (driver === "mongodb") return name; // coleção (o "db" vem do contexto da aba)
  if (driver === "sqlserver") return `[${esc(namespace, "]")}].[${esc(name, "]")}]`;
  const q = driver === "postgres" ? '"' : "`";
  return `${q}${esc(namespace, q)}${q}.${q}${esc(name, q)}${q}`;
}
