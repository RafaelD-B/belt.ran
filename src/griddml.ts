// DML gerado pela edição em linha do grid (UPDATE/DELETE/INSERT por linha) e a
// transação que envolve o "Aplicar". Puro/testável: o App só executa o script.

import type { CellChange, RowUpdate } from "./components/ResultsGrid";
import type { DriverKind } from "./types";
import { qualifiedName, quote, quoteIdent } from "./sqlident";

export interface DmlSource {
  namespace: string;
  table: string;
}

/** Um statement por linha editada/apagada/inserida, com identificadores
 *  delimitados no dialeto do engine (SQL Server usa [colchetes]). */
export function buildDml(
  driver: DriverKind,
  source: DmlSource,
  updates: RowUpdate[],
  deletes: CellChange[][],
  inserts: CellChange[][],
): string[] {
  const qid = (name: string) => quoteIdent(driver, name);
  const lit = (v: string | null) => (v === null ? "NULL" : quote(v));
  const table = qualifiedName(driver, source.namespace, source.table);
  const where = (pk: CellChange[]) =>
    pk
      .map((c) => (c.value === null ? `${qid(c.col)} IS NULL` : `${qid(c.col)} = ${lit(c.value)}`))
      .join(" AND ");

  const statements: string[] = [];
  for (const row of inserts) {
    if (row.length === 0) continue;
    const cols = row.map((c) => qid(c.col)).join(", ");
    const vals = row.map((c) => lit(c.value)).join(", ");
    statements.push(`INSERT INTO ${table} (${cols}) VALUES (${vals});`);
  }
  for (const u of updates) {
    const sets = u.set.map((c) => `${qid(c.col)} = ${lit(c.value)}`).join(", ");
    statements.push(
      driver === "clickhouse"
        ? // ClickHouse (24.x) não tem UPDATE padrão: é mutação; `mutations_sync = 2`
          // espera ela terminar, para o SELECT recarregado já ver o valor novo.
          `ALTER TABLE ${table} UPDATE ${sets} WHERE ${where(u.pk)} SETTINGS mutations_sync = 2;`
        : `UPDATE ${table} SET ${sets} WHERE ${where(u.pk)};`,
    );
  }
  for (const pk of deletes) {
    statements.push(`DELETE FROM ${table} WHERE ${where(pk)};`);
  }
  return statements;
}

/** Abre/fecha a transação do "Aplicar" no dialeto do engine. `START TRANSACTION`
 *  é só MySQL/Doris: o SQLite e o SQL Server o recusam como erro de sintaxe. */
export function transactionFor(driver: DriverKind): { begin: string; commit: string } {
  switch (driver) {
    case "mysql":
    case "doris":
      return { begin: "START TRANSACTION;", commit: "COMMIT;" };
    case "sqlserver":
      return { begin: "BEGIN TRANSACTION;", commit: "COMMIT TRANSACTION;" };
    default:
      return { begin: "BEGIN;", commit: "COMMIT;" };
  }
}

/** Script completo do "Aplicar": os statements dentro de uma transação. */
export function applyScript(driver: DriverKind, statements: string[]): string {
  const { begin, commit } = transactionFor(driver);
  return `${begin}\n${statements.join("\n")}\n${commit}`;
}

/** Engines sem transação nem multi-statement por requisição: o "Aplicar" roda
 *  um statement por vez, e não dá para desfazer. */
export function appliesOneByOne(driver: DriverKind): boolean {
  return driver === "clickhouse";
}

/** Quantas linhas da tabela casam com a chave de uma linha editada — sem chave
 *  única (ClickHouse), uma "linha" do grid pode corresponder a várias. */
export function matchCountQuery(driver: DriverKind, source: DmlSource, key: CellChange[]): string {
  const qid = (name: string) => quoteIdent(driver, name);
  const where = key
    .map((c) => (c.value === null ? `${qid(c.col)} IS NULL` : `${qid(c.col)} = ${quote(c.value)}`))
    .join(" AND ");
  return `SELECT count() FROM ${qualifiedName(driver, source.namespace, source.table)} WHERE ${where}`;
}
