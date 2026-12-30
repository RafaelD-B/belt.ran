import type { DriverKind } from "./types";
import { t } from "./i18n";
import type { MessageKey, PluralBase } from "./i18n";

export type MonitorPanelId = "overview" | "sessions" | "blocks" | "tables" | "top" | "insights" | "topologia";

/** Painéis padrão (SGBDs SQL): Visão geral · Sessões · Bloqueios · Tabelas · Top. */
export const DEFAULT_PANELS: Array<{ id: MonitorPanelId; label: MessageKey }> = [
  { id: "overview", label: "monitor.panel.overview" },
  { id: "sessions", label: "monitor.panel.sessions" },
  { id: "blocks", label: "monitor.panel.blocks" },
  { id: "tables", label: "monitor.panel.tables" },
  { id: "top", label: "monitor.panel.top" },
];

/** Queries do monitor de atividade — cada SGBD com suas views nativas. */
export interface MonitorSpec {
  /** KPIs do servidor (metrica, valor) para a Visão geral. */
  overview: string;
  sessions: string;
  /** Cadeias de bloqueio (quem espera por quem). */
  blocks: string;
  /** Tamanho de tabelas e índices, maiores primeiro. */
  tables: string;
  /** Consultas mais custosas acumuladas pelo servidor. */
  topQueries: string;
  /** Dica exibida quando topQueries falha (extensão/config ausente). */
  topQueriesHint?: MessageKey;
  /** Encerra a sessão inteira. */
  killSession: (id: string) => string;
  /** Cancela só a query em execução, preservando a sessão. */
  cancelQuery: (id: string) => string;
  /** Painéis exibidos + rótulos (default = DEFAULT_PANELS, dos SGBDs SQL). */
  panels?: Array<{ id: MonitorPanelId; label: MessageKey }>;
  /** Se o painel de sessões oferece matar/cancelar (só SQL). Default true. */
  actions?: boolean;
  /** Contador do sparkline, com plural (default monitor.spark.active). */
  sparkLabel?: PluralBase;
}

const postgres: MonitorSpec = {
  overview: `
    SELECT 'Connections' AS metric, count(*)::text AS value FROM pg_stat_activity WHERE backend_type = 'client backend'
    UNION ALL SELECT 'Active', count(*)::text FROM pg_stat_activity WHERE state = 'active'
    UNION ALL SELECT 'Cache hit', coalesce(round(sum(blks_hit) * 100 / nullif(sum(blks_hit + blks_read), 0))::text, '—') || '%' FROM pg_stat_database
    UNION ALL SELECT 'Database size', pg_size_pretty(pg_database_size(current_database()))
    UNION ALL SELECT 'Commits', to_char(coalesce(sum(xact_commit), 0), 'FM999G999G999') FROM pg_stat_database WHERE datname = current_database()
    UNION ALL SELECT 'Rollbacks', to_char(coalesce(sum(xact_rollback), 0), 'FM999G999G999') FROM pg_stat_database WHERE datname = current_database()
    UNION ALL SELECT 'Uptime', date_trunc('second', now() - pg_postmaster_start_time())::text
    UNION ALL SELECT 'Version', substring(version() from 'PostgreSQL [0-9.]+')`,
  sessions: `
    SELECT pid,
           usename AS user_name,
           datname AS db,
           coalesce(state, '') AS state,
           coalesce(wait_event_type || ': ' || wait_event, '') AS wait,
           coalesce(to_char(now() - query_start, 'HH24:MI:SS'), '') AS duration,
           left(coalesce(query, ''), 300) AS query
    FROM pg_catalog.pg_stat_activity
    WHERE pid <> pg_backend_pid() AND backend_type = 'client backend'
    ORDER BY query_start ASC NULLS LAST`,
  blocks: `
    SELECT blocked.pid AS blocked_pid,
           blocked.usename AS blocked_user,
           left(blocked.query, 150) AS blocked_query,
           blocking.pid AS blocking_pid,
           blocking.usename AS blocking_user,
           left(blocking.query, 150) AS blocking_query,
           coalesce(to_char(now() - blocked.query_start, 'HH24:MI:SS'), '') AS wait
    FROM pg_catalog.pg_stat_activity blocked
    JOIN LATERAL unnest(pg_blocking_pids(blocked.pid)) AS b(pid) ON true
    JOIN pg_catalog.pg_stat_activity blocking ON blocking.pid = b.pid
    ORDER BY blocked.query_start`,
  tables: `
    SELECT n.nspname || '.' || c.relname AS table_name,
           pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size,
           pg_size_pretty(pg_relation_size(c.oid)) AS data,
           pg_size_pretty(pg_indexes_size(c.oid)) AS index_size,
           coalesce(s.n_live_tup, 0) AS est_rows
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_stat_user_tables s ON s.relid = c.oid
    WHERE c.relkind IN ('r','m')
      AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
    ORDER BY pg_total_relation_size(c.oid) DESC
    LIMIT 30`,
  topQueries: `
    SELECT calls AS calls,
           round(total_exec_time::numeric, 1) AS total_time_ms,
           round(mean_exec_time::numeric, 2) AS avg_time_ms,
           rows AS row_count,
           left(query, 200) AS query
    FROM pg_stat_statements
    ORDER BY total_exec_time DESC
    LIMIT 30`,
  topQueriesHint:
    "monitor.hint.pg",
  killSession: (id) => `SELECT pg_terminate_backend(${Number(id)})`,
  cancelQuery: (id) => `SELECT pg_cancel_backend(${Number(id)})`,
};

// MySQL: CONVERT(… USING utf8mb4) em todo valor — o UNION mistura colunas do
// information_schema e do performance_schema (collations diferentes) e, com a
// conexão em utf8mb4_general_ci, falhava com "Illegal mix of collations".
const mysql: MonitorSpec = {
  overview: `
    SELECT 'Connections' AS metric, CONVERT(count(*) USING utf8mb4) AS value FROM information_schema.processlist
    UNION ALL SELECT 'Threads connected', CONVERT(variable_value USING utf8mb4) FROM performance_schema.global_status WHERE variable_name = 'Threads_connected'
    UNION ALL SELECT 'Threads running', CONVERT(variable_value USING utf8mb4) FROM performance_schema.global_status WHERE variable_name = 'Threads_running'
    UNION ALL SELECT 'Uptime', CONVERT(SEC_TO_TIME(variable_value) USING utf8mb4) FROM performance_schema.global_status WHERE variable_name = 'Uptime'
    UNION ALL SELECT 'Queries', CONVERT(FORMAT(variable_value, 0) USING utf8mb4) FROM performance_schema.global_status WHERE variable_name = 'Queries'
    UNION ALL SELECT 'Slow queries', CONVERT(variable_value USING utf8mb4) FROM performance_schema.global_status WHERE variable_name = 'Slow_queries'
    UNION ALL SELECT 'Databases', CONVERT(count(*) USING utf8mb4) FROM information_schema.schemata
    UNION ALL SELECT 'Version', CONVERT(version() USING utf8mb4)`,
  sessions: `
    SELECT id,
           user AS user_name,
           coalesce(db, '') AS db,
           command AS command,
           coalesce(state, '') AS state,
           time AS seconds,
           LEFT(coalesce(info, ''), 300) AS query
    FROM information_schema.processlist
    WHERE id <> CONNECTION_ID()
    ORDER BY time DESC`,
  blocks: `
    SELECT waiting_pid AS blocked_pid,
           LEFT(coalesce(waiting_query, ''), 150) AS blocked_query,
           blocking_pid AS blocking_pid,
           LEFT(coalesce(blocking_query, ''), 150) AS blocking_query,
           wait_age AS wait
    FROM sys.innodb_lock_waits`,
  tables: `
    SELECT CONCAT(table_schema, '.', table_name) AS table_name,
           CONCAT(ROUND((data_length + index_length) / 1024 / 1024, 1), ' MB') AS total_size,
           CONCAT(ROUND(data_length / 1024 / 1024, 1), ' MB') AS data,
           CONCAT(ROUND(index_length / 1024 / 1024, 1), ' MB') AS index_size,
           table_rows AS est_rows
    FROM information_schema.tables
    WHERE table_type = 'BASE TABLE'
      AND table_schema NOT IN ('mysql','sys','performance_schema','information_schema')
    ORDER BY (data_length + index_length) DESC
    LIMIT 30`,
  topQueries: `
    SELECT count_star AS calls,
           ROUND(sum_timer_wait / 1e9, 1) AS total_time_ms,
           ROUND(avg_timer_wait / 1e9, 2) AS avg_time_ms,
           sum_rows_sent AS row_count,
           LEFT(digest_text, 200) AS query
    FROM performance_schema.events_statements_summary_by_digest
    WHERE schema_name IS NOT NULL
    ORDER BY sum_timer_wait DESC
    LIMIT 30`,
  topQueriesHint:
    "monitor.hint.mysql",
  killSession: (id) => `KILL ${Number(id)}`,
  cancelQuery: (id) => `KILL QUERY ${Number(id)}`,
};

// SQLite é embarcado: sem sessões/locks de servidor. Tabelas via sqlite_master.
const sqlite: MonitorSpec = {
  overview: `
    SELECT 'Tables' AS metric, CAST(count(*) AS TEXT) AS value FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    UNION ALL SELECT 'Indexes', CAST(count(*) AS TEXT) FROM sqlite_master WHERE type = 'index'
    UNION ALL SELECT 'Views', CAST(count(*) AS TEXT) FROM sqlite_master WHERE type = 'view'
    UNION ALL SELECT 'SQLite version', sqlite_version()`,
  sessions: `SELECT 'Embedded SQLite — no server sessions' AS info`,
  blocks: `SELECT 'No locks' AS info`,
  tables: `SELECT name AS table_name, type AS type FROM sqlite_master
           WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name`,
  topQueries: `SELECT 'Not available in SQLite' AS info`,
  topQueriesHint: "monitor.hint.sqlite",
  killSession: () => `SELECT 1`,
  cancelQuery: () => `SELECT 1`,
};

// SQL Server: monitor via DMVs (sys.dm_exec_*). O painel de sessões usa a 1ª
// coluna como id (session_id/SPID) para as ações. Não há "cancelar só a query"
// no T-SQL — o único mecanismo é KILL <spid>, então cancelar == encerrar aqui.
const sqlserver: MonitorSpec = {
  overview: `
    SELECT 'Connections' AS metric, CAST(count(*) AS varchar(20)) AS value FROM sys.dm_exec_sessions WHERE is_user_process = 1
    UNION ALL SELECT 'Active requests', CAST(count(*) AS varchar(20)) FROM sys.dm_exec_requests WHERE session_id > 50
    UNION ALL SELECT 'Database size', CAST(CAST(SUM(size) * 8.0 / 1024 AS decimal(12,1)) AS varchar(20)) + ' MB' FROM sys.database_files WHERE type = 0
    UNION ALL SELECT 'Log', CAST(CAST(SUM(size) * 8.0 / 1024 AS decimal(12,1)) AS varchar(20)) + ' MB' FROM sys.database_files WHERE type = 1
    UNION ALL SELECT 'Uptime', CAST(DATEDIFF(HOUR, sqlserver_start_time, GETDATE()) AS varchar(20)) + ' h' FROM sys.dm_os_sys_info
    UNION ALL SELECT 'Edition', CAST(SERVERPROPERTY('Edition') AS varchar(80))
    UNION ALL SELECT 'Version', CAST(SERVERPROPERTY('ProductVersion') AS varchar(50))`,
  sessions: `
    SELECT s.session_id,
           s.login_name AS user_name,
           DB_NAME(s.database_id) AS db,
           s.status AS state,
           COALESCE(r.wait_type, '') AS wait,
           COALESCE(CONVERT(varchar(8), DATEADD(ms, r.total_elapsed_time % 86400000, 0), 108), '') AS duration,
           COALESCE(SUBSTRING(t.text, 1, 300), '') AS query
    FROM sys.dm_exec_sessions s
    LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
    OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
    WHERE s.is_user_process = 1 AND s.session_id <> @@SPID
    ORDER BY r.total_elapsed_time DESC`,
  blocks: `
    SELECT r.session_id AS blocked_spid,
           s.login_name AS blocked_user,
           COALESCE(SUBSTRING(bt.text, 1, 150), '') AS blocked_query,
           r.blocking_session_id AS blocking_spid,
           COALESCE(bs.login_name, '') AS blocking_user,
           COALESCE(SUBSTRING(blt.text, 1, 150), '') AS blocking_query,
           r.wait_type AS wait_type,
           CONVERT(varchar(8), DATEADD(ms, r.wait_time % 86400000, 0), 108) AS wait
    FROM sys.dm_exec_requests r
    JOIN sys.dm_exec_sessions s ON s.session_id = r.session_id
    OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) bt
    LEFT JOIN sys.dm_exec_sessions bs ON bs.session_id = r.blocking_session_id
    OUTER APPLY (
      SELECT txt.text
      FROM sys.dm_exec_connections c
      CROSS APPLY sys.dm_exec_sql_text(c.most_recent_sql_handle) txt
      WHERE c.session_id = r.blocking_session_id
    ) blt
    WHERE r.blocking_session_id <> 0
    ORDER BY r.wait_time DESC`,
  tables: `
    SELECT TOP 30 s.name + '.' + t.name AS table_name,
           CAST(CAST(SUM(a.total_pages) * 8.0 / 1024 AS decimal(12,1)) AS varchar(20)) + ' MB' AS total_size,
           CAST(CAST(SUM(a.used_pages) * 8.0 / 1024 AS decimal(12,1)) AS varchar(20)) + ' MB' AS used,
           CAST(SUM(CASE WHEN i.index_id < 2 THEN p.rows ELSE 0 END) AS varchar(20)) AS row_count
    FROM sys.tables t
    JOIN sys.schemas s ON s.schema_id = t.schema_id
    JOIN sys.indexes i ON i.object_id = t.object_id
    JOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id = i.index_id
    JOIN sys.allocation_units a ON a.container_id = p.partition_id
    GROUP BY s.name, t.name
    ORDER BY SUM(a.total_pages) DESC`,
  topQueries: `
    SELECT TOP 30 qs.execution_count AS calls,
           CAST(qs.total_worker_time / 1000.0 AS decimal(14,1)) AS cpu_total_ms,
           CAST(qs.total_elapsed_time / 1000.0 / NULLIF(qs.execution_count, 0) AS decimal(14,2)) AS avg_time_ms,
           qs.total_rows AS row_count,
           SUBSTRING(t.text,
             (qs.statement_start_offset / 2) + 1,
             ((CASE qs.statement_end_offset WHEN -1 THEN DATALENGTH(t.text) ELSE qs.statement_end_offset END
               - qs.statement_start_offset) / 2) + 1) AS query
    FROM sys.dm_exec_query_stats qs
    CROSS APPLY sys.dm_exec_sql_text(qs.sql_handle) t
    ORDER BY qs.total_worker_time DESC`,
  topQueriesHint:
    "monitor.hint.mssql",
  killSession: (id: string) => `KILL ${Number(id) || 0}`,
  cancelQuery: (id: string) => `KILL ${Number(id) || 0}`,
};

// ClickHouse (v1): monitor via system.* — visão básica.
const clickhouse: MonitorSpec = {
  overview: `SELECT 'Version' AS metric, version() AS value
             UNION ALL SELECT 'Databases', toString(count()) FROM system.databases
             UNION ALL SELECT 'Tables', toString(count()) FROM system.tables`,
  sessions: `SELECT query_id, user, elapsed, formatReadableSize(memory_usage) AS memory, query
             FROM system.processes ORDER BY elapsed DESC`,
  blocks: `SELECT 'ClickHouse has no OLTP-style row locks' AS info`,
  tables: `SELECT database || '.' || name AS table_name, engine AS type
           FROM system.tables WHERE database NOT IN ('system','INFORMATION_SCHEMA') ORDER BY 1`,
  topQueries: `SELECT normalized_query_hash, count() AS calls,
                      sum(query_duration_ms) AS total_ms, any(query) AS example
               FROM system.query_log WHERE type = 'QueryFinish'
               GROUP BY normalized_query_hash ORDER BY total_ms DESC LIMIT 20`,
  topQueriesHint: "monitor.hint.ch",
  killSession: (id: string) => `KILL QUERY WHERE query_id = '${id.replace(/'/g, "")}'`,
  cancelQuery: (id: string) => `KILL QUERY WHERE query_id = '${id.replace(/'/g, "")}'`,
};

// Apache Doris (v1): protocolo MySQL, mas SEM performance_schema/sys/InnoDB —
// e o processlist não é uma tabela consultável (só `SHOW PROCESSLIST`, cuja 1ª
// coluna não é o id). Então overview/tabelas saem do information_schema; sessões
// ficam para uma próxima versão (use `SHOW PROCESSLIST` numa aba de query).
const doris: MonitorSpec = {
  overview: `SELECT 'Databases' AS metric, CAST(count(*) AS CHAR) AS value FROM information_schema.schemata
             UNION ALL SELECT 'Tables', CAST(count(*) AS CHAR) FROM information_schema.tables WHERE table_type = 'BASE TABLE'
             UNION ALL SELECT 'Version', version()`,
  sessions: `SELECT 'Sessions: run SHOW PROCESSLIST in a query tab' AS info`,
  blocks: `SELECT 'Doris is OLAP: no row-lock view' AS info`,
  tables: `SELECT CONCAT(table_schema, '.', table_name) AS table_name, table_rows AS est_rows
           FROM information_schema.tables
           WHERE table_type = 'BASE TABLE'
             AND table_schema NOT IN ('information_schema', '__internal_schema', 'mysql')
           ORDER BY table_rows DESC
           LIMIT 30`,
  topQueries: `SELECT 'No accumulated query statistics in this version' AS info`,
  topQueriesHint: "monitor.hint.doris",
  killSession: (id: string) => `KILL ${Number(id) || 0}`,
  cancelQuery: (id: string) => `KILL QUERY ${Number(id) || 0}`,
};

// MongoDB: monitor via comandos que o driver interpreta e devolve já no
// formato do painel. Bloqueios/Top não se aplicam (nota honesta).
const mongodb: MonitorSpec = {
  overview: `db.serverStatus()`,
  sessions: `db.currentOp()`,
  blocks: `db.monitorNote()`,
  tables: `db.collStats()`,
  topQueries: `db.monitorNote()`,
  topQueriesHint: "monitor.hint.mongo",
  killSession: (id: string) => `db.killOp(${Number(id) || 0})`,
  cancelQuery: (id: string) => `db.killOp(${Number(id) || 0})`,
};

// Kafka: monitor de brokers real via a DSL (cluster/brokers/lag), que por baixo
// fala o admin protocol (Metadata) + decodifica __consumer_offsets.
const kafka: MonitorSpec = {
  overview: `cluster`, // KPIs: brokers, tópicos, partições, sub-replicadas, lag total
  sessions: `lag`, // resumo de lag por consumer group
  tables: `brokers`, // brokers do cluster (controller marcado)
  blocks: ``, // n/a
  topQueries: ``, // n/a
  killSession: () => ``,
  cancelQuery: () => ``,
  panels: [
    { id: "overview", label: "monitor.panel.overview" },
    { id: "tables", label: "monitor.panel.brokers" },
    { id: "sessions", label: "monitor.panel.groupsLag" },
  ],
  actions: false,
  sparkLabel: "monitor.spark.groups",
};

// MCP: o "monitor" é um mini-inspector — servidor (info) + Tools + Resources.
const mcp: MonitorSpec = {
  overview: `info`,
  sessions: `tools`,
  tables: `resources`,
  blocks: ``,
  topQueries: ``,
  killSession: () => ``,
  cancelQuery: () => ``,
  panels: [
    { id: "overview", label: "monitor.panel.server" },
    { id: "sessions", label: "monitor.panel.tools" },
    { id: "tables", label: "monitor.panel.resources" },
  ],
  actions: false,
};

// Redis: monitor via INFO/CLIENT LIST. Sessões = clientes conectados; sem
// bloqueios de linha (é single-thread). "Tabelas" mostra as chaves (SCAN).
const redis: MonitorSpec = {
  overview: `INFO server`,
  sessions: `CLIENT LIST`,
  tables: `keys *`,
  blocks: ``,
  topQueries: ``,
  killSession: (id: string) => `CLIENT KILL ID ${Number(id) || 0}`,
  cancelQuery: () => ``,
  panels: [
    { id: "overview", label: "monitor.panel.server" },
    { id: "sessions", label: "monitor.panel.clients" },
    { id: "tables", label: "monitor.panel.keys" },
  ],
  actions: false,
  sparkLabel: "monitor.spark.clients",
};

// DynamoDB: serviço gerenciado — sem sessões/locks. Overview + lista de tabelas.
const dynamodb: MonitorSpec = {
  overview: `tables`,
  sessions: ``,
  tables: `tables`,
  blocks: ``,
  topQueries: ``,
  killSession: () => ``,
  cancelQuery: () => ``,
  panels: [{ id: "tables", label: "monitor.panel.tables" }],
  actions: false,
};

export const MONITOR: Record<DriverKind, MonitorSpec> = {
  postgres,
  mysql,
  sqlite,
  sqlserver,
  clickhouse,
  doris,
  mongodb,
  mcp,
  kafka,
  redis,
  dynamodb,
};

/* ------------------------------ i18n na tela ------------------------------ */

// As queries emitem rótulos e nomes de coluna em INGLÊS (fixos, independentes
// do idioma); a tela traduz os conhecidos. Texto desconhecido passa como veio.

/** Rótulos de métrica e linhas-"info" emitidos pelas queries acima. */
const MONITOR_TEXT: Record<string, MessageKey> = {
  "Connections": "monitor.text.connections",
  "Active": "monitor.text.active",
  "Database size": "monitor.text.databaseSize",
  "Version": "monitor.text.version",
  "SQLite version": "monitor.text.sqliteVersion",
  "Threads connected": "monitor.text.threadsConnected",
  "Threads running": "monitor.text.threadsRunning",
  "Tables": "monitor.text.tables",
  "Indexes": "monitor.text.indexes",
  "Active requests": "monitor.text.activeRequests",
  "Edition": "monitor.text.edition",
  "Databases": "monitor.text.databases",
  "Embedded SQLite — no server sessions": "monitor.text.sqliteNoSessions",
  "No locks": "monitor.text.noLocks",
  "Not available in SQLite": "monitor.text.sqliteNoTop",
  "ClickHouse has no OLTP-style row locks": "monitor.text.chNoLocks",
  "Sessions: run SHOW PROCESSLIST in a query tab": "monitor.text.dorisSessions",
  "Doris is OLAP: no row-lock view": "monitor.text.dorisNoLocks",
  "No accumulated query statistics in this version": "monitor.text.dorisNoTop",
  // emitidos pelos drivers de comando (Rust): Mongo serverStatus, Kafka cluster
  "Resident memory": "monitor.text.residentMemory",
  "Network in / out": "monitor.text.networkInOut",
  "Topics": "monitor.text.topics",
  "Partitions": "monitor.text.partitions",
  "Under-replicated": "monitor.text.underReplicated",
  "Total lag": "monitor.text.totalLag",
  "Not applicable to MongoDB: no (OLTP) row locks, and no accumulated query statistics without the profiler.":
    "monitor.text.mongoNote",
};

/** Traduz um rótulo de métrica/linha-info emitido pelas queries do monitor. */
export function monitorText(s: string): string {
  const key = MONITOR_TEXT[s];
  return key ? t(key) : s;
}

/** Nomes de coluna das queries (em pt continuam os nomes de antes). */
const MONITOR_COLS: Record<string, MessageKey> = {
  metric: "monitor.col.metric",
  value: "monitor.col.value",
  table_name: "monitor.col.table_name",
  wait: "monitor.col.wait",
  row_count: "monitor.col.row_count",
  calls: "monitor.col.calls",
  user_name: "monitor.col.user_name",
  avg_time_ms: "monitor.col.avg_time_ms",
  total_time_ms: "monitor.col.total_time_ms",
  total_size: "monitor.col.total_size",
  blocking_query: "monitor.col.blocking_query",
  blocked_query: "monitor.col.blocked_query",
  est_rows: "monitor.col.est_rows",
  state: "monitor.col.state",
  db: "monitor.col.db",
  blocking_user: "monitor.col.blocking_user",
  blocked_user: "monitor.col.blocked_user",
  type: "monitor.col.type",
  blocking_pid: "monitor.col.blocking_pid",
  blocked_pid: "monitor.col.blocked_pid",
  index_size: "monitor.col.index_size",
  duration: "monitor.col.duration",
  data: "monitor.col.data",
  used: "monitor.col.used",
  wait_type: "monitor.col.wait_type",
  blocking_spid: "monitor.col.blocking_spid",
  blocked_spid: "monitor.col.blocked_spid",
  seconds: "monitor.col.seconds",
  memory: "monitor.col.memory",
  example: "monitor.col.example",
  command: "monitor.col.command",
  topics: "monitor.col.topics",
  partitions: "monitor.col.partitions",
};

/** Cabeçalho de coluna do monitor no idioma da UI. */
export function monitorCol(name: string): string {
  const key = MONITOR_COLS[name];
  return key ? t(key) : name;
}
