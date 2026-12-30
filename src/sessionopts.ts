/**
 * Opções de sessão por engine (painel "Sessão" ao vivo): cada SGBD expõe
 * knobs próprios — nível de isolamento, timeouts, flags de SET. Este módulo é
 * PURO: descreve os knobs, a query que lê os valores atuais da sessão e como
 * gerar o comando que aplica cada mudança. O I/O fica no componente.
 *
 * Cobertura v1: PostgreSQL e SQL Server.
 */

import type { DriverKind } from "./types";
import { raw } from "./i18n";
import type { MessageKey, Text } from "./i18n";

export type KnobKind = "enum" | "bool" | "int";

export interface Knob {
  /** Id interno (para PG casa com o nome em pg_settings). */
  key: string;
  /** Chave i18n ou nome técnico (raw) — resolva com tx() ao renderizar. */
  label: Text;
  kind: KnobKind;
  /** Valores possíveis (kind="enum"), na forma canônica exibida/guardada. */
  options?: readonly string[];
  /** Dica de unidade para o input (ex.: "ms"). */
  unit?: string;
  help?: MessageKey;
  /** SQL que aplica o valor na sessão atual. */
  apply(value: string): string;
}

export interface SessionSpec {
  driver: DriverKind;
  knobs: readonly Knob[];
  /** SELECT único que traz os valores atuais da sessão. */
  readQuery: string;
  /** Decodifica o resultado da readQuery em { knob.key: valorAtual }. */
  parse(rows: readonly unknown[][], columns: readonly string[]): Record<string, string>;
}

function str(v: unknown): string {
  return v === null || v === undefined ? "" : String(v);
}

/* ----------------------------- PostgreSQL ----------------------------- */

const PG_ISOLATION = ["read committed", "repeatable read", "serializable"] as const;

const pgKnobs: readonly Knob[] = [
  {
    key: "default_transaction_isolation",
    label: "session.isolation",
    kind: "enum",
    options: PG_ISOLATION,
    help: "session.pg.default_transaction_isolation",
    apply: (v) => `SET default_transaction_isolation = '${v}'`,
  },
  {
    key: "statement_timeout",
    label: raw("statement_timeout"),
    kind: "int",
    unit: "ms",
    help: "session.pg.statement_timeout",
    apply: (v) => `SET statement_timeout = ${Number(v) || 0}`,
  },
  {
    key: "lock_timeout",
    label: raw("lock_timeout"),
    kind: "int",
    unit: "ms",
    help: "session.pg.lock_timeout",
    apply: (v) => `SET lock_timeout = ${Number(v) || 0}`,
  },
  {
    key: "idle_in_transaction_session_timeout",
    label: raw("idle_in_transaction_timeout"),
    kind: "int",
    unit: "ms",
    help: "session.pg.idle_in_transaction_session_timeout",
    apply: (v) => `SET idle_in_transaction_session_timeout = ${Number(v) || 0}`,
  },
  {
    key: "default_transaction_read_only",
    label: "session.readOnlyTx",
    kind: "bool",
    help: "session.pg.default_transaction_read_only",
    apply: (v) => `SET default_transaction_read_only = ${v === "on" ? "on" : "off"}`,
  },
  {
    key: "search_path",
    label: raw("search_path"),
    kind: "enum",
    options: [],
    help: "session.pg.search_path",
    apply: (v) => `SET search_path = ${v}`,
  },
  {
    key: "application_name",
    label: raw("application_name"),
    kind: "enum",
    options: [],
    help: "session.pg.application_name",
    apply: (v) => `SET application_name = '${v.replace(/'/g, "''")}'`,
  },
  {
    key: "timezone",
    label: raw("timezone"),
    kind: "enum",
    options: [],
    help: "session.pg.timezone",
    apply: (v) => `SET timezone = '${v.replace(/'/g, "''")}'`,
  },
];

const pgSpec: SessionSpec = {
  driver: "postgres",
  knobs: pgKnobs,
  // lower(name): em pg_settings alguns nomes preservam maiúsculas (ex.: TimeZone),
  // então filtramos e devolvemos o nome já em minúsculas para casar com os keys.
  readQuery: `SELECT lower(name), setting FROM pg_settings WHERE lower(name) IN (${pgKnobs
    .map((k) => `'${k.key}'`)
    .join(", ")})`,
  parse(rows) {
    const out: Record<string, string> = {};
    for (const row of rows) {
      const name = str(row[0]);
      let val = str(row[1]);
      // pg_settings devolve 'on'/'off' para os booleanos — mantém canônico.
      if (val === "true") val = "on";
      else if (val === "false") val = "off";
      out[name] = val;
    }
    return out;
  },
};

/* ----------------------------- SQL Server ----------------------------- */

const MS_ISOLATION = [
  "read uncommitted",
  "read committed",
  "repeatable read",
  "serializable",
  "snapshot",
] as const;

// Bits de @@OPTIONS que nos interessam (flags de SET da sessão).
const MS_OPTION_BITS: Record<string, number> = {
  implicit_transactions: 2,
  ansi_nulls: 32,
  arithabort: 64,
  quoted_identifier: 256,
  nocount: 512,
  xact_abort: 16384,
};

function msBoolKnob(key: string, label: Text, help: MessageKey, sqlName: string): Knob {
  return {
    key,
    label,
    kind: "bool",
    help,
    apply: (v) => `SET ${sqlName} ${v === "on" ? "ON" : "OFF"}`,
  };
}

const msKnobs: readonly Knob[] = [
  {
    key: "isolation",
    label: "session.isolation",
    kind: "enum",
    options: MS_ISOLATION,
    help: "session.mssql.isolation",
    apply: (v) => `SET TRANSACTION ISOLATION LEVEL ${v.toUpperCase()}`,
  },
  {
    key: "lock_timeout",
    label: raw("LOCK_TIMEOUT"),
    kind: "int",
    unit: "ms",
    help: "session.mssql.lock_timeout",
    apply: (v) => `SET LOCK_TIMEOUT ${Number.isFinite(Number(v)) ? Number(v) : -1}`,
  },
  msBoolKnob("nocount", raw("NOCOUNT"), "session.mssql.nocount", "NOCOUNT"),
  msBoolKnob("xact_abort", raw("XACT_ABORT"), "session.mssql.xact_abort", "XACT_ABORT"),
  msBoolKnob("arithabort", raw("ARITHABORT"), "session.mssql.arithabort", "ARITHABORT"),
  msBoolKnob("quoted_identifier", raw("QUOTED_IDENTIFIER"), "session.mssql.quoted_identifier", "QUOTED_IDENTIFIER"),
  msBoolKnob("ansi_nulls", raw("ANSI_NULLS"), "session.mssql.ansi_nulls", "ANSI_NULLS"),
  msBoolKnob("implicit_transactions", raw("IMPLICIT_TRANSACTIONS"), "session.mssql.implicit_transactions", "IMPLICIT_TRANSACTIONS"),
];

const msSpec: SessionSpec = {
  driver: "sqlserver",
  knobs: msKnobs,
  readQuery:
    "SELECT @@OPTIONS AS opts, @@LOCK_TIMEOUT AS lock_timeout, " +
    "CONVERT(int, (SELECT transaction_isolation_level FROM sys.dm_exec_sessions WHERE session_id = @@SPID)) AS iso",
  parse(rows) {
    const out: Record<string, string> = {};
    const row = rows[0];
    if (!row) return out;
    const opts = Number(str(row[0])) | 0;
    out.lock_timeout = str(row[1]) || "-1";
    const iso = Number(str(row[2])) | 0;
    // transaction_isolation_level: 1..5 (0 = não especificado).
    out.isolation = MS_ISOLATION[iso - 1] ?? "read committed";
    for (const [key, bit] of Object.entries(MS_OPTION_BITS)) {
      out[key] = (opts & bit) !== 0 ? "on" : "off";
    }
    return out;
  },
};

/* ------------------------------- MySQL -------------------------------- */

const MY_ISOLATION = [
  "READ-UNCOMMITTED",
  "READ-COMMITTED",
  "REPEATABLE-READ",
  "SERIALIZABLE",
] as const;

// Leitura posicional: uma linha, colunas na ordem abaixo.
const MY_ORDER = [
  "transaction_isolation",
  "sql_mode",
  "max_execution_time",
  "autocommit",
  "foreign_key_checks",
  "unique_checks",
  "time_zone",
  "group_concat_max_len",
] as const;

function myBool(key: string, label: Text, help: MessageKey): Knob {
  return {
    key,
    label,
    kind: "bool",
    help,
    apply: (v) => `SET SESSION ${key} = ${v === "on" ? 1 : 0}`,
  };
}

const myKnobs: readonly Knob[] = [
  {
    key: "transaction_isolation",
    label: "session.isolation",
    kind: "enum",
    options: MY_ISOLATION,
    help: "session.mysql.transaction_isolation",
    apply: (v) => `SET SESSION transaction_isolation = '${v}'`,
  },
  {
    key: "max_execution_time",
    label: raw("max_execution_time"),
    kind: "int",
    unit: "ms",
    help: "session.mysql.max_execution_time",
    apply: (v) => `SET SESSION max_execution_time = ${Number(v) || 0}`,
  },
  myBool("autocommit", raw("autocommit"), "session.mysql.autocommit"),
  myBool("foreign_key_checks", raw("foreign_key_checks"), "session.mysql.foreign_key_checks"),
  myBool("unique_checks", raw("unique_checks"), "session.mysql.unique_checks"),
  {
    key: "group_concat_max_len",
    label: raw("group_concat_max_len"),
    kind: "int",
    unit: "bytes",
    help: "session.mysql.group_concat_max_len",
    apply: (v) => `SET SESSION group_concat_max_len = ${Number(v) || 0}`,
  },
  {
    key: "time_zone",
    label: raw("time_zone"),
    kind: "enum",
    options: [],
    help: "session.mysql.time_zone",
    apply: (v) => `SET SESSION time_zone = '${v.replace(/'/g, "''")}'`,
  },
  {
    key: "sql_mode",
    label: raw("sql_mode"),
    kind: "enum",
    options: [],
    help: "session.mysql.sql_mode",
    apply: (v) => `SET SESSION sql_mode = '${v.replace(/'/g, "''")}'`,
  },
];

const mySpec: SessionSpec = {
  driver: "mysql",
  knobs: myKnobs,
  readQuery: `SELECT ${MY_ORDER.map((k) => `@@session.${k}`).join(", ")}`,
  parse(rows) {
    const out: Record<string, string> = {};
    const row = rows[0];
    if (!row) return out;
    MY_ORDER.forEach((key, i) => {
      let v = str(row[i]);
      // Booleanos vêm como 1/0.
      if (key === "autocommit" || key === "foreign_key_checks" || key === "unique_checks") {
        v = v === "1" || v === "true" ? "on" : "off";
      }
      out[key] = v;
    });
    return out;
  },
};

/* ------------------------------- SQLite ------------------------------- */

const SQLITE_SYNC = ["OFF", "NORMAL", "FULL", "EXTRA"] as const; // valores 0..3
const SQLITE_TEMP = ["DEFAULT", "FILE", "MEMORY"] as const; // valores 0..2
const SQLITE_JOURNAL = ["delete", "truncate", "persist", "memory", "wal", "off"] as const;

const sqliteKnobs: readonly Knob[] = [
  {
    key: "foreign_keys",
    label: raw("foreign_keys"),
    kind: "bool",
    help: "session.sqlite.foreign_keys",
    apply: (v) => `PRAGMA foreign_keys = ${v === "on" ? "ON" : "OFF"}`,
  },
  {
    key: "journal_mode",
    label: raw("journal_mode"),
    kind: "enum",
    options: SQLITE_JOURNAL,
    help: "session.sqlite.journal_mode",
    apply: (v) => `PRAGMA journal_mode = ${v}`,
  },
  {
    key: "synchronous",
    label: raw("synchronous"),
    kind: "enum",
    options: SQLITE_SYNC,
    help: "session.sqlite.synchronous",
    apply: (v) => `PRAGMA synchronous = ${v}`,
  },
  {
    key: "temp_store",
    label: raw("temp_store"),
    kind: "enum",
    options: SQLITE_TEMP,
    help: "session.sqlite.temp_store",
    apply: (v) => `PRAGMA temp_store = ${v}`,
  },
  {
    key: "busy_timeout",
    label: raw("busy_timeout"),
    kind: "int",
    unit: "ms",
    help: "session.sqlite.busy_timeout",
    apply: (v) => `PRAGMA busy_timeout = ${Number(v) || 0}`,
  },
  {
    key: "cache_size",
    label: raw("cache_size"),
    kind: "int",
    help: "session.sqlite.cache_size",
    apply: (v) => `PRAGMA cache_size = ${Number(v) || 0}`,
  },
];

const sqliteSpec: SessionSpec = {
  driver: "sqlite",
  knobs: sqliteKnobs,
  // Uma linha só via funções de tabela pragma_*.
  readQuery:
    "SELECT " +
    [
      "foreign_keys",
      "journal_mode",
      "synchronous",
      "temp_store",
      "busy_timeout",
      "cache_size",
    ]
      .map((p) => `(SELECT * FROM pragma_${p}())`)
      .join(", "),
  parse(rows) {
    const out: Record<string, string> = {};
    const row = rows[0];
    if (!row) return out;
    out.foreign_keys = str(row[0]) === "1" ? "on" : "off";
    out.journal_mode = str(row[1]).toLowerCase();
    out.synchronous = SQLITE_SYNC[Number(str(row[2])) | 0] ?? "FULL";
    out.temp_store = SQLITE_TEMP[Number(str(row[3])) | 0] ?? "DEFAULT";
    out.busy_timeout = str(row[4]);
    out.cache_size = str(row[5]);
    return out;
  },
};

/* ----------------------------- ClickHouse ----------------------------- */

const CH_KEYS = [
  "max_threads",
  "max_memory_usage",
  "max_execution_time",
  "max_result_rows",
  "max_block_size",
  "join_use_nulls",
] as const;

const chKnobs: readonly Knob[] = [
  {
    key: "max_threads",
    label: raw("max_threads"),
    kind: "enum",
    options: [], // texto livre: aceita número ou "auto(N)"
    help: "session.ch.max_threads",
    apply: (v) => `SET max_threads = ${/^\d+$/.test(v.trim()) ? v.trim() : "'auto'"}`,
  },
  {
    key: "max_memory_usage",
    label: raw("max_memory_usage"),
    kind: "int",
    unit: "bytes",
    help: "session.ch.max_memory_usage",
    apply: (v) => `SET max_memory_usage = ${Number(v) || 0}`,
  },
  {
    key: "max_execution_time",
    label: raw("max_execution_time"),
    kind: "int",
    unit: "s",
    help: "session.ch.max_execution_time",
    apply: (v) => `SET max_execution_time = ${Number(v) || 0}`,
  },
  {
    key: "max_result_rows",
    label: raw("max_result_rows"),
    kind: "int",
    help: "session.ch.max_result_rows",
    apply: (v) => `SET max_result_rows = ${Number(v) || 0}`,
  },
  {
    key: "max_block_size",
    label: raw("max_block_size"),
    kind: "int",
    help: "session.ch.max_block_size",
    apply: (v) => `SET max_block_size = ${Number(v) || 0}`,
  },
  {
    key: "join_use_nulls",
    label: raw("join_use_nulls"),
    kind: "bool",
    help: "session.ch.join_use_nulls",
    apply: (v) => `SET join_use_nulls = ${v === "on" ? 1 : 0}`,
  },
];

const chSpec: SessionSpec = {
  driver: "clickhouse",
  knobs: chKnobs,
  readQuery: `SELECT name, value FROM system.settings WHERE name IN (${CH_KEYS.map(
    (k) => `'${k}'`,
  ).join(", ")})`,
  parse(rows) {
    const out: Record<string, string> = {};
    for (const row of rows) {
      const name = str(row[0]);
      let val = str(row[1]);
      if (name === "join_use_nulls") val = val === "1" ? "on" : "off";
      out[name] = val;
    }
    return out;
  },
};

/* ------------------------------- Doris -------------------------------- */

const dorisKnobs: readonly Knob[] = [
  {
    key: "query_timeout",
    label: raw("query_timeout"),
    kind: "int",
    unit: "s",
    help: "session.doris.query_timeout",
    apply: (v) => `SET query_timeout = ${Number(v) || 0}`,
  },
  {
    key: "insert_timeout",
    label: raw("insert_timeout"),
    kind: "int",
    unit: "s",
    help: "session.doris.insert_timeout",
    apply: (v) => `SET insert_timeout = ${Number(v) || 0}`,
  },
  {
    key: "exec_mem_limit",
    label: raw("exec_mem_limit"),
    kind: "int",
    unit: "bytes",
    help: "session.doris.exec_mem_limit",
    apply: (v) => `SET exec_mem_limit = ${Number(v) || 0}`,
  },
  {
    key: "parallel_pipeline_task_num",
    label: raw("parallel_pipeline_task_num"),
    kind: "int",
    help: "session.doris.parallel_pipeline_task_num",
    apply: (v) => `SET parallel_pipeline_task_num = ${Number(v) || 0}`,
  },
  {
    key: "enable_profile",
    label: raw("enable_profile"),
    kind: "bool",
    help: "session.doris.enable_profile",
    apply: (v) => `SET enable_profile = ${v === "on" ? "true" : "false"}`,
  },
  {
    key: "time_zone",
    label: raw("time_zone"),
    kind: "enum",
    options: [],
    help: "session.doris.time_zone",
    apply: (v) => `SET time_zone = '${v.replace(/'/g, "''")}'`,
  },
  {
    key: "sql_mode",
    label: raw("sql_mode"),
    kind: "enum",
    options: [],
    help: "session.doris.sql_mode",
    apply: (v) => `SET sql_mode = '${v.replace(/'/g, "''")}'`,
  },
];

const dorisSpec: SessionSpec = {
  driver: "doris",
  knobs: dorisKnobs,
  readQuery: `SHOW VARIABLES WHERE Variable_name IN (${dorisKnobs
    .map((k) => `'${k.key}'`)
    .join(", ")})`,
  parse(rows) {
    const out: Record<string, string> = {};
    for (const row of rows) {
      const name = str(row[0]);
      let val = str(row[1]);
      if (name === "enable_profile") val = val === "true" || val === "1" ? "on" : "off";
      out[name] = val;
    }
    return out;
  },
};

/* ------------------------------- Registro ----------------------------- */

const SPECS: Partial<Record<DriverKind, SessionSpec>> = {
  postgres: pgSpec,
  sqlserver: msSpec,
  mysql: mySpec,
  sqlite: sqliteSpec,
  clickhouse: chSpec,
  doris: dorisSpec,
};

/** Spec de opções de sessão do driver, ou null se não suportado (v1). */
export function sessionSpec(driver: DriverKind): SessionSpec | null {
  return SPECS[driver] ?? null;
}

/** Só os knobs que mudaram vs. o valor atual → lista de comandos a aplicar. */
export function diffApply(
  spec: SessionSpec,
  current: Record<string, string>,
  draft: Record<string, string>,
): string[] {
  const out: string[] = [];
  for (const knob of spec.knobs) {
    const next = draft[knob.key];
    if (next !== undefined && next !== current[knob.key]) {
      out.push(knob.apply(next));
    }
  }
  return out;
}
