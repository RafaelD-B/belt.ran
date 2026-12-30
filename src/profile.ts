// Perfil de dados de uma coluna: gera o SQL (por engine) de estatísticas
// (total, não-nulos, distintos, min/max) e de top-N valores por frequência.
// Só para engines relacionais (as colunas vêm do explorer relacional).

import { qualifiedName } from "./catalog";
import type { DriverKind } from "./types";

function quoteCol(driver: DriverKind, col: string): string {
  if (driver === "sqlserver") return `[${col.replace(/]/g, "]]")}]`;
  if (driver === "postgres") return `"${col.replace(/"/g, '""')}"`;
  return `\`${col.replace(/`/g, "``")}\``;
}

export interface ProfileQueries {
  stats: string;
  top: string;
}

export function profileColumnQueries(
  driver: DriverKind,
  ns: string,
  table: string,
  column: string,
  topN = 12,
): ProfileQueries {
  const t = qualifiedName(driver, ns, table);
  const c = quoteCol(driver, column);
  const stats =
    `SELECT COUNT(*) AS total, COUNT(${c}) AS nao_nulos, ` +
    `COUNT(DISTINCT ${c}) AS distintos, MIN(${c}) AS minimo, MAX(${c}) AS maximo ` +
    `FROM ${t}`;
  const top =
    driver === "sqlserver"
      ? `SELECT TOP ${topN} ${c} AS value, COUNT(*) AS freq FROM ${t} ` +
        `GROUP BY ${c} ORDER BY COUNT(*) DESC`
      : `SELECT ${c} AS value, COUNT(*) AS freq FROM ${t} ` +
        `GROUP BY ${c} ORDER BY freq DESC LIMIT ${topN}`;
  return { stats, top };
}
