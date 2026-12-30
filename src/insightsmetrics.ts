// Queries de coleta de métricas para o painel de Insights (contínuo). Separado do
// MONITOR (que é por-painel) porque aqui a métrica é UM número por amostra.
// Só os engines com fonte confiável de "query mais lenta em execução" (ms).

import type { DriverKind, ResultSet } from "./types";

/** SQL que devolve UMA coluna `slow_ms` = duração (ms) da query ativa mais lenta. */
export function slowMsSql(driver: DriverKind): string | null {
  switch (driver) {
    case "postgres":
      return `SELECT COALESCE(MAX(EXTRACT(EPOCH FROM (now() - query_start)) * 1000), 0)::bigint AS slow_ms
              FROM pg_stat_activity
              WHERE state = 'active' AND pid <> pg_backend_pid() AND backend_type = 'client backend'`;
    case "mysql":
      return `SELECT COALESCE(MAX(time), 0) * 1000 AS slow_ms
              FROM information_schema.processlist
              WHERE command NOT IN ('Sleep', 'Daemon') AND id <> CONNECTION_ID()`;
    case "sqlserver":
      return `SELECT COALESCE(MAX(total_elapsed_time), 0) AS slow_ms
              FROM sys.dm_exec_requests WHERE session_id > 50`;
    default:
      return null; // engine sem fonte confiável → a regra de query lenta fica dormente
  }
}

/** SQL que devolve UMA coluna `max_conn` = limite de conexões do servidor.
 *  Só onde é barato e confiável (PG/MySQL); senão null → connPct fica dormente. */
export function maxConnSql(driver: DriverKind): string | null {
  switch (driver) {
    case "postgres":
      return `SELECT current_setting('max_connections')::int AS max_conn`;
    case "mysql":
      return `SELECT @@max_connections AS max_conn`;
    default:
      return null;
  }
}

/** Nº de bloqueios a partir do result set da query de bloqueios do MONITOR.
 *  As queries devolvem uma linha-"info" (1 coluna `info`) quando não há bloqueios. */
export function blocksCount(rs: ResultSet | null): number {
  if (!rs || rs.rows.length === 0) return 0;
  const onlyInfo = rs.columns.length === 1 && /info/i.test(rs.columns[0]?.name ?? "");
  return onlyInfo ? 0 : rs.rows.length;
}

/** Extrai o nº de conexões do overview (linha cujo rótulo casa conexões/threads). */
export function connectionsFromOverview(rs: ResultSet | null): number | null {
  if (!rs) return null;
  for (const row of rs.rows) {
    const label = String(row[0] ?? "").toLowerCase();
    if (/conex|connection|thread|process|client/.test(label)) {
      const n = Number(String(row[1] ?? "").replace(/[^\d.-]/g, ""));
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}
