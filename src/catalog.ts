import { fmtNumber, t } from "./i18n";
import type { MessageKey } from "./i18n";
import { execute } from "./api";
import { parseAclRows } from "./kafkaacl";
import type { KafkaAcl } from "./kafkaacl";
import { setMcpCatalog, parseArgNames } from "./mcpcomplete";
import type { DriverKind } from "./types";
import { quote, qualifiedName } from "./sqlident";
import { schemaChanges } from "./schemachange";
import { perfTime } from "./perf";
import type { SchemaChange } from "./schemachange";

// Reexporta a API pública do catálogo (citação vive em sqlident.ts — ver F-03).
export { qualifiedName };

export function selectTopQuery(driver: DriverKind, namespace: string, table: string): string {
  // Kafka: "abrir tópico" vira um consumo das últimas mensagens.
  if (driver === "kafka") return `consume ${table} from latest limit 200`;
  // Redis: "abrir chave" vira um view type-aware (GET/HGETALL/LRANGE/…).
  if (driver === "redis") return `view ${table}`;
  // DynamoDB: "abrir tabela" vira um scan das primeiras linhas.
  if (driver === "dynamodb") return `scan ${table} limit 100`;
  // MongoDB: "abrir coleção" vira um find no shell, com a base no `use`.
  if (driver === "mongodb") return `use ${namespace};\ndb.${table}.find({})`;
  const q = qualifiedName(driver, namespace, table);
  // SQL Server usa TOP em vez de LIMIT.
  if (driver === "sqlserver") return `SELECT TOP 1000 * FROM ${q};`;
  return `SELECT * FROM ${q} LIMIT 1000;`;
}

/* ------------------------------------------------------------------ */
/* Categorias — o conjunto é nativo de cada SGBD         */
/* ------------------------------------------------------------------ */

export type CategoryKey =
  | "tables"
  | "views"
  | "matviews"
  | "foreign_tables"
  | "functions"
  | "procedures"
  | "sequences"
  | "types"
  | "triggers"
  | "events"
  | "tools"
  | "resources"
  | "prompts";

export interface CategoryDef {
  key: CategoryKey;
  /** Chave i18n do rótulo — resolva com t() ao renderizar. */
  label: MessageKey;
  icon: string;
  /** Desenho do ícone quando o objeto NÃO é tabela (coleção do Mongo, tópico do Kafka, chave do
   *  Redis) — engines de comando reusam a categoria "tables" mas não devem parecer tabela. */
  look?: ObjectLook;
}

export type ObjectLook = "collection" | "topic" | "kv";


export interface DbObject {
  /** Identificador real (para SELECT / SHOW CREATE). */
  name: string;
  /** Rótulo exibido (funções: nome(args); triggers: nome + tabela). */
  display: string;
  /** Informação secundária exibida esmaecida (tipo de retorno, status…). */
  detail?: string;
  /** OID (Postgres) — necessário para pg_get_functiondef/triggerdef. */
  meta?: string;
  canSelect: boolean;
  canColumns: boolean;
  canDefinition: boolean;
}

export interface ColumnDetail {
  name: string;
  dataType: string;
  nullable: boolean;
}

async function rows(sessionId: string, sql: string, max = 5000): Promise<(string | null)[][]> {
  const outcome = await execute(sessionId, sql, max);
  return outcome.result_sets[0]?.rows ?? [];
}

/** Todos os bancos do cluster (PG sem banco fixo → escolher qual explorar). */
export async function listDatabases(sessionId: string, driver: DriverKind): Promise<string[]> {
  if (driver === "postgres") {
    return (
      await rows(
        sessionId,
        `SELECT datname FROM pg_database
         WHERE datallowconn AND NOT datistemplate
         ORDER BY (datname = 'postgres'), datname`,
        1000,
      )
    ).map((r) => String(r[0]));
  }
  if (driver === "sqlserver") {
    // Todos os bancos online: usuário primeiro, depois os 4 de sistema
    // (master/model/msdb/tempdb).
    return (
      await rows(
        sessionId,
        `SELECT name FROM sys.databases
         WHERE state = 0
         ORDER BY CASE WHEN name IN ('master','tempdb','model','msdb') THEN 1 ELSE 0 END, name`,
        1000,
      )
    ).map((r) => String(r[0]));
  }
  return [];
}

/** Postgres: schemas do banco conectado. MySQL: databases (mesmo conceito). */
/**
 * Categorias MCP que o servidor realmente expõe, lidas das `capabilities` do
 * `initialize` (via comando `info`). Ex.: o server-filesystem só anuncia
 * `tools` — então Resources/Prompts nem aparecem na árvore. Se não conseguir
 * ler (fallback), retorna as três para não esconder nada por engano.
 */
export async function mcpCapabilities(sessionId: string): Promise<CategoryKey[]> {
  const all: CategoryKey[] = ["tools", "resources", "prompts"];
  try {
    const r = await rows(sessionId, "info", 50);
    const capsRow = r.find((row) => String(row[0]) === "capabilities");
    if (!capsRow) return all;
    const caps = JSON.parse(String(capsRow[1])) as Record<string, unknown>;
    const out = all.filter((k) => caps[k] != null);
    return out.length > 0 ? out : all;
  } catch {
    return all;
  }
}

export async function listNamespaces(sessionId: string, driver: DriverKind): Promise<string[]> {
  if (driver === "sqlite") return ["main"];
  if (driver === "clickhouse") {
    return (
      await rows(
        sessionId,
        `SELECT name FROM system.databases
         ORDER BY (name IN ('system','INFORMATION_SCHEMA','information_schema')), name`,
        1000,
      )
    ).map((r) => String(r[0]));
  }
  if (driver === "sqlserver") {
    // Schemas do banco conectado; oculta os internos do SQL Server.
    return (
      await rows(
        sessionId,
        `SELECT name FROM sys.schemas
         WHERE name NOT IN ('sys','INFORMATION_SCHEMA','guest','db_owner',
           'db_accessadmin','db_securityadmin','db_ddladmin','db_backupoperator',
           'db_datareader','db_datawriter','db_denydatareader','db_denydatawriter')
         ORDER BY name`,
        1000,
      )
    ).map((r) => String(r[0]));
  }
  // MongoDB: os "namespaces" são as bases (show dbs).
  if (driver === "mongodb") {
    return (await rows(sessionId, "show dbs", 1000)).map((r) => String(r[0]));
  }
  // Kafka: um único "namespace" (cluster); os tópicos são os objetos.
  if (driver === "kafka") return ["cluster"];
  // MCP: um único "namespace" (servidor); Tools/Resources/Prompts são as categorias.
  if (driver === "mcp") return ["servidor"];
  if (driver === "redis") return ["chaves"];
  if (driver === "dynamodb") return ["tabelas"];
  // Mostra TODOS os schemas/databases — só oculta o ruído
  // interno de toast/temp do Postgres. Ordena schemas "de sistema" por último.
  const sql =
    driver === "postgres"
      ? `SELECT nspname FROM pg_catalog.pg_namespace
         WHERE nspname NOT LIKE 'pg\\_toast%' AND nspname NOT LIKE 'pg\\_temp%'
           AND nspname NOT LIKE 'pg\\_toast\\_temp%'
         ORDER BY (nspname IN ('pg_catalog','information_schema')), nspname`
      : `SELECT schema_name FROM information_schema.schemata
         ORDER BY (schema_name IN ('mysql','sys','performance_schema','information_schema')), schema_name`;
  return (await rows(sessionId, sql, 1000)).map((r) => String(r[0]));
}

/* ---------------------------- Postgres ---------------------------- */

function pgRelations(ns: string, relkinds: string): string {
  return `SELECT c.relname FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${quote(ns)} AND c.relkind IN (${relkinds})
    ORDER BY c.relname`;
}

const PG_ROUTINES = (ns: string, prokinds: string) => `
  SELECT p.oid,
         p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')',
         pg_catalog.pg_get_function_result(p.oid)
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = ${quote(ns)} AND p.prokind IN (${prokinds})
  ORDER BY p.proname`;

async function pgListObjects(
  sessionId: string,
  ns: string,
  category: CategoryKey,
): Promise<DbObject[]> {
  const relation = (canSelect: boolean, canColumns = true) => (r: (string | null)[]): DbObject => ({
    name: String(r[0]),
    display: String(r[0]),
    canSelect,
    canColumns,
    canDefinition: false,
  });

  switch (category) {
    case "tables":
      return (await rows(sessionId, pgRelations(ns, `'r','p'`))).map((r) => ({
        ...relation(true)(r),
        canDefinition: true,
      }));
    case "views":
      return (await rows(sessionId, pgRelations(ns, `'v'`))).map((r) => ({
        ...relation(true)(r),
        canDefinition: true,
      }));
    case "matviews":
      return (await rows(sessionId, pgRelations(ns, `'m'`))).map((r) => ({
        ...relation(true)(r),
        canDefinition: true,
      }));
    case "foreign_tables":
      return (await rows(sessionId, pgRelations(ns, `'f'`))).map(relation(true));
    case "sequences":
      return (await rows(sessionId, pgRelations(ns, `'S'`))).map(relation(true, false));
    case "functions":
      return (await rows(sessionId, PG_ROUTINES(ns, `'f','a','w'`))).map((r) => ({
        name: String(r[1]),
        display: String(r[1]),
        detail: r[2] ? `→ ${r[2]}` : undefined,
        meta: String(r[0]),
        canSelect: false,
        canColumns: false,
        canDefinition: true,
      }));
    case "procedures":
      return (await rows(sessionId, PG_ROUTINES(ns, `'p'`))).map((r) => ({
        name: String(r[1]),
        display: String(r[1]),
        meta: String(r[0]),
        canSelect: false,
        canColumns: false,
        canDefinition: true,
      }));
    case "types":
      return (
        await rows(
          sessionId,
          `SELECT t.typname,
                  CASE t.typtype WHEN 'e' THEN 'enum' WHEN 'c' THEN 'composite'
                                 WHEN 'd' THEN 'domain' WHEN 'r' THEN 'range' END
           FROM pg_catalog.pg_type t
           JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
           WHERE n.nspname = ${quote(ns)}
             AND t.typtype IN ('e','c','d','r')
             AND (t.typrelid = 0 OR EXISTS (
                   SELECT 1 FROM pg_catalog.pg_class c
                   WHERE c.oid = t.typrelid AND c.relkind = 'c'))
             AND NOT EXISTS (
                   SELECT 1 FROM pg_catalog.pg_type el
                   WHERE el.oid = t.typelem AND el.typarray = t.oid)
           ORDER BY t.typname`,
        )
      ).map((r) => ({
        name: String(r[0]),
        display: String(r[0]),
        detail: r[1] ?? undefined,
        canSelect: false,
        canColumns: false,
        canDefinition: false,
      }));
    case "triggers":
      return (
        await rows(
          sessionId,
          `SELECT t.oid, t.tgname, c.relname
           FROM pg_catalog.pg_trigger t
           JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = ${quote(ns)} AND NOT t.tgisinternal
           ORDER BY t.tgname`,
        )
      ).map((r) => ({
        name: String(r[1]),
        display: String(r[1]),
        detail: `em ${r[2]}`,
        meta: String(r[0]),
        canSelect: false,
        canColumns: false,
        canDefinition: true,
      }));
    default:
      return [];
  }
}

/* ----------------------------- MySQL ------------------------------ */

async function myListObjects(
  sessionId: string,
  ns: string,
  category: CategoryKey,
): Promise<DbObject[]> {
  switch (category) {
    case "tables":
    case "views": {
      const type = category === "tables" ? "BASE TABLE" : "VIEW";
      return (
        await rows(
          sessionId,
          `SELECT table_name FROM information_schema.tables
           WHERE table_schema = ${quote(ns)} AND table_type = '${type}'
           ORDER BY table_name`,
        )
      ).map((r) => ({
        name: String(r[0]),
        display: String(r[0]),
        canSelect: true,
        canColumns: true,
        canDefinition: true,
      }));
    }
    case "procedures":
    case "functions": {
      const type = category === "procedures" ? "PROCEDURE" : "FUNCTION";
      return (
        await rows(
          sessionId,
          `SELECT routine_name, dtd_identifier FROM information_schema.routines
           WHERE routine_schema = ${quote(ns)} AND routine_type = '${type}'
           ORDER BY routine_name`,
        )
      ).map((r) => ({
        name: String(r[0]),
        display: String(r[0]),
        detail: r[1] ? `→ ${r[1]}` : undefined,
        canSelect: false,
        canColumns: false,
        canDefinition: true,
      }));
    }
    case "triggers":
      return (
        await rows(
          sessionId,
          `SELECT trigger_name, event_object_table, event_manipulation
           FROM information_schema.triggers
           WHERE trigger_schema = ${quote(ns)} ORDER BY trigger_name`,
        )
      ).map((r) => ({
        name: String(r[0]),
        display: String(r[0]),
        detail: `${r[2]} em ${r[1]}`,
        canSelect: false,
        canColumns: false,
        canDefinition: true,
      }));
    case "events":
      return (
        await rows(
          sessionId,
          `SELECT event_name, status FROM information_schema.events
           WHERE event_schema = ${quote(ns)} ORDER BY event_name`,
        )
      ).map((r) => ({
        name: String(r[0]),
        display: String(r[0]),
        detail: r[1] ?? undefined,
        canSelect: false,
        canColumns: false,
        canDefinition: true,
      }));
    default:
      return [];
  }
}

async function sqliteListObjects(sessionId: string, category: CategoryKey): Promise<DbObject[]> {
  const type = category === "tables" ? "table" : category === "views" ? "view" : "trigger";
  const data = await rows(
    sessionId,
    `SELECT name FROM sqlite_master WHERE type = '${type}'
       AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    5000,
  );
  return data.map((r) => ({
    name: String(r[0]),
    display: String(r[0]),
    canSelect: category !== "triggers",
    canColumns: category !== "triggers",
    canDefinition: true,
  }));
}

async function msListObjects(
  sessionId: string,
  ns: string,
  category: CategoryKey,
): Promise<DbObject[]> {
  const q = quote(ns);
  let sql: string;
  if (category === "tables" || category === "views") {
    const type = category === "tables" ? "BASE TABLE" : "VIEW";
    sql = `SELECT table_name FROM INFORMATION_SCHEMA.TABLES
           WHERE table_schema = ${q} AND table_type = '${type}'
           ORDER BY table_name`;
  } else if (category === "procedures" || category === "functions") {
    const type = category === "procedures" ? "PROCEDURE" : "FUNCTION";
    sql = `SELECT routine_name FROM INFORMATION_SCHEMA.ROUTINES
           WHERE routine_schema = ${q} AND routine_type = '${type}'
           ORDER BY routine_name`;
  } else {
    return [];
  }
  const canData = category === "tables" || category === "views";
  return (await rows(sessionId, sql)).map((r) => ({
    name: String(r[0]),
    display: String(r[0]),
    canSelect: canData,
    canColumns: canData,
    canDefinition: false,
  }));
}

async function chListObjects(
  sessionId: string,
  ns: string,
  category: CategoryKey,
): Promise<DbObject[]> {
  if (category !== "tables" && category !== "views") return [];
  const cond = category === "views" ? "engine LIKE '%View%'" : "engine NOT LIKE '%View%'";
  const sql = `SELECT name FROM system.tables
               WHERE database = ${quote(ns)} AND ${cond} ORDER BY name`;
  return (await rows(sessionId, sql)).map((r) => ({
    name: String(r[0]),
    display: String(r[0]),
    canSelect: true,
    canColumns: true,
    canDefinition: false,
  }));
}

/** Kafka: tópicos do cluster (comando `topics`). */
async function kafkaListObjects(sessionId: string): Promise<DbObject[]> {
  const r = await rows(sessionId, "topics", 10_000);
  return r.map((row) => ({
    name: String(row[0]),
    display: String(row[0]),
    detail: row[1] ? `${row[1]} part.` : undefined,
    canSelect: true,
    canColumns: false,
    canDefinition: false,
  }));
}

/** MongoDB: coleções da base (show collections no contexto do `use <db>`). */
async function mongoListObjects(sessionId: string, ns: string): Promise<DbObject[]> {
  const r = await rows(sessionId, `use ${ns};\nshow collections`, 5000);
  return r.map((row) => ({
    name: String(row[0]),
    display: String(row[0]),
    canSelect: true,
    canColumns: true,
    canDefinition: false, // Mongo não tem "SHOW CREATE"
  }));
}

/** MCP: tools/resources/prompts do servidor viram objetos da categoria. */
async function mcpListObjects(sessionId: string, category: CategoryKey): Promise<DbObject[]> {
  const cmd = category === "tools" ? "tools" : category === "resources" ? "resources" : "prompts";
  const r = await rows(sessionId, cmd, 5000);
  // tools: [name, desc, args] · resources: [uri, name, mime, desc] · prompts: [name, desc, args]
  return r.map((row) => {
    const id = String(row[0]); // tool name / resource uri / prompt name
    const label = category === "resources" ? String(row[1] || row[0]) : id;
    const detail = category === "resources" ? String(row[2] ?? "") : String(row[1] ?? "");
    // tools/prompts: a 3ª coluna traz o spec de argumentos (ex.: "{ message* }"
    // ou "city*, state") — guardo em `meta` para montar o esqueleto ao abrir.
    const meta = category === "resources" ? undefined : String(row[2] ?? "");
    return { name: id, display: label, detail: detail || undefined, meta, canSelect: true, canColumns: false, canDefinition: false };
  });
}

/** Redis: lista as chaves (SCAN limitado via a conveniência `keys *`). */
async function redisListObjects(sessionId: string): Promise<DbObject[]> {
  const r = await rows(sessionId, "keys *", 5000);
  return r.map((row) => ({
    name: String(row[0]),
    display: String(row[0]),
    canSelect: true, // duplo clique → `view <chave>`
    canColumns: false,
    canDefinition: false,
  }));
}

/** DynamoDB: lista as tabelas (ListTables). */
async function dynamoListObjects(sessionId: string): Promise<DbObject[]> {
  const r = await rows(sessionId, "tables", 5000);
  return r.map((row) => ({
    name: String(row[0]),
    display: String(row[0]),
    canSelect: true, // duplo clique → `scan <tabela>`
    canColumns: false,
    canDefinition: false,
  }));
}

export async function listObjects(
  sessionId: string,
  driver: DriverKind,
  ns: string,
  category: CategoryKey,
): Promise<DbObject[]> {
  if (driver === "sqlite") return sqliteListObjects(sessionId, category);
  if (driver === "sqlserver") return msListObjects(sessionId, ns, category);
  if (driver === "clickhouse") return chListObjects(sessionId, ns, category);
  if (driver === "mongodb") return mongoListObjects(sessionId, ns);
  if (driver === "kafka") return kafkaListObjects(sessionId);
  if (driver === "mcp") return mcpListObjects(sessionId, category);
  if (driver === "redis") return redisListObjects(sessionId);
  if (driver === "dynamodb") return dynamoListObjects(sessionId);
  return driver === "postgres"
    ? pgListObjects(sessionId, ns, category)
    : myListObjects(sessionId, ns, category);
}

/* ----------------------------- Colunas ---------------------------- */

export async function listColumns(
  sessionId: string,
  driver: DriverKind,
  namespace: string,
  table: string,
): Promise<ColumnDetail[]> {
  if (driver === "sqlite") {
    // PRAGMA table_info: cid, name, type, notnull, dflt_value, pk
    const info = await rows(sessionId, `PRAGMA table_info("${table.replace(/"/g, '""')}")`, 2000);
    return info.map((r) => ({
      name: String(r[1]),
      dataType: String(r[2] ?? ""),
      nullable: String(r[3]) !== "1",
    }));
  }
  if (driver === "clickhouse") {
    const info = await rows(
      sessionId,
      `SELECT name, type FROM system.columns
       WHERE database = ${quote(namespace)} AND table = ${quote(table)} ORDER BY position`,
      2000,
    );
    return info.map((r) => ({
      name: String(r[0]),
      dataType: String(r[1]),
      nullable: String(r[1]).startsWith("Nullable("),
    }));
  }
  if (driver === "kafka") return []; // tópicos não têm schema de colunas
  if (driver === "mongodb") {
    // Schemaless: infere os campos amostrando alguns documentos. As colunas
    // projetadas (união dos campos de topo) são exatamente o que queremos.
    const out = await execute(sessionId, `use ${namespace};\ndb.${table}.find({})`, 50);
    return (out.result_sets[0]?.columns ?? []).map((c) => ({
      name: c.name,
      dataType: c.type_name || "",
      nullable: true,
    }));
  }
  // Postgres: pg_attribute cobre também views materializadas e tabelas
  // estrangeiras, que não aparecem em information_schema.columns.
  const sql =
    driver === "postgres"
      ? `SELECT a.attname,
                pg_catalog.format_type(a.atttypid, a.atttypmod),
                CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END
         FROM pg_catalog.pg_attribute a
         JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = ${quote(namespace)} AND c.relname = ${quote(table)}
           AND a.attnum > 0 AND NOT a.attisdropped
         ORDER BY a.attnum`
      : driver === "sqlserver"
        ? `SELECT column_name, data_type, is_nullable
           FROM INFORMATION_SCHEMA.COLUMNS
           WHERE table_schema = ${quote(namespace)} AND table_name = ${quote(table)}
           ORDER BY ordinal_position`
        : `SELECT column_name, column_type, is_nullable
           FROM information_schema.columns
           WHERE table_schema = ${quote(namespace)} AND table_name = ${quote(table)}
           ORDER BY ordinal_position`;
  return (await rows(sessionId, sql, 2000)).map((r) => ({
    name: String(r[0]),
    dataType: String(r[1]),
    nullable: String(r[2]).toUpperCase() === "YES",
  }));
}

/* ---------------- PK, índices e chaves (por tabela) ---------------- */

/** Colunas da chave primária, na ordem — base da edição no grid. */
export async function getPrimaryKey(
  sessionId: string,
  driver: DriverKind,
  ns: string,
  table: string,
): Promise<string[]> {
  if (driver === "sqlite") {
    const info = await rows(sessionId, `PRAGMA table_info("${table.replace(/"/g, '""')}")`, 500);
    return info.filter((r) => String(r[5]) !== "0").map((r) => String(r[1]));
  }
  // ClickHouse/Doris são colunares/analíticos: sem PK de linha para edição.
  if (driver === "clickhouse" || driver === "doris") return [];
  // MongoDB: _id é a chave natural — habilita editar o documento no grid
  // (gera updateOne/deleteOne por _id, não SQL).
  if (driver === "kafka") return [];
  if (driver === "mongodb") return ["_id"];
  const sql =
    driver === "postgres"
      ? `SELECT a.attname
         FROM pg_catalog.pg_index i
         JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(i.indkey)
         WHERE n.nspname = ${quote(ns)} AND c.relname = ${quote(table)} AND i.indisprimary
         ORDER BY array_position(i.indkey, a.attnum)`
      : driver === "sqlserver"
        ? `SELECT kcu.column_name
           FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
           JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
             ON kcu.constraint_name = tc.constraint_name
            AND kcu.table_schema = tc.table_schema
           WHERE tc.constraint_type = 'PRIMARY KEY'
             AND tc.table_schema = ${quote(ns)} AND tc.table_name = ${quote(table)}
           ORDER BY kcu.ordinal_position`
        : `SELECT column_name FROM information_schema.key_column_usage
           WHERE table_schema = ${quote(ns)} AND table_name = ${quote(table)}
             AND constraint_name = 'PRIMARY'
           ORDER BY ordinal_position`;
  return (await rows(sessionId, sql, 100)).map((r) => String(r[0]));
}

export interface SubItem {
  name: string;
  detail: string;
  /** Id interno quando o engine precisa dele para o DDL (PostgreSQL: oid do trigger). */
  meta?: string;
}

/** Engines cujos triggers ficam aninhados na tabela (pasta «Triggers»). */
export const TABLE_TRIGGER_ENGINES: DriverKind[] = ["postgres", "mysql", "sqlite", "sqlserver"];

/** Triggers de UMA tabela: nome + quando dispara (BEFORE/AFTER + evento). */
export async function listTableTriggers(
  sessionId: string,
  driver: DriverKind,
  ns: string,
  table: string,
): Promise<SubItem[]> {
  if (driver === "postgres") {
    const data = await rows(
      sessionId,
      `SELECT t.oid, t.tgname,
              CASE WHEN t.tgtype & 2 = 2 THEN 'BEFORE' WHEN t.tgtype & 64 = 64 THEN 'INSTEAD OF' ELSE 'AFTER' END
              || ' ' || concat_ws(' OR ',
                   CASE WHEN t.tgtype & 4 = 4 THEN 'INSERT' END,
                   CASE WHEN t.tgtype & 16 = 16 THEN 'UPDATE' END,
                   CASE WHEN t.tgtype & 8 = 8 THEN 'DELETE' END,
                   CASE WHEN t.tgtype & 32 = 32 THEN 'TRUNCATE' END)
              || CASE WHEN t.tgenabled = 'D' THEN ' · desligado' ELSE '' END
       FROM pg_catalog.pg_trigger t
       JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = ${quote(ns)} AND c.relname = ${quote(table)} AND NOT t.tgisinternal
       ORDER BY t.tgname`,
      500,
    );
    return data.map((r) => ({ name: String(r[1]), detail: String(r[2] ?? ""), meta: String(r[0]) }));
  }
  if (driver === "sqlite") {
    const data = await rows(
      sessionId,
      `SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ${quote(table)} ORDER BY name`,
      500,
    );
    return data.map((r) => {
      const m = /\b(BEFORE|AFTER|INSTEAD\s+OF)?\s*(INSERT|UPDATE|DELETE)\b/i.exec(String(r[1] ?? ""));
      return { name: String(r[0]), detail: m ? `${(m[1] ?? "BEFORE").toUpperCase()} ${m[2].toUpperCase()}` : "" };
    });
  }
  if (driver === "sqlserver") {
    const data = await rows(
      sessionId,
      `SELECT tr.name,
              CASE WHEN tr.is_instead_of_trigger = 1 THEN 'INSTEAD OF ' ELSE 'AFTER ' END +
              STRING_AGG(te.type_desc, ' OR ') +
              CASE WHEN tr.is_disabled = 1 THEN ' · desligado' ELSE '' END
       FROM sys.triggers tr
       JOIN sys.tables t ON t.object_id = tr.parent_id
       JOIN sys.schemas s ON s.schema_id = t.schema_id
       JOIN sys.trigger_events te ON te.object_id = tr.object_id
       WHERE s.name = ${quote(ns)} AND t.name = ${quote(table)}
       GROUP BY tr.name, tr.is_instead_of_trigger, tr.is_disabled
       ORDER BY tr.name`,
      500,
    );
    return data.map((r) => ({ name: String(r[0]), detail: String(r[1] ?? "") }));
  }
  if (driver === "mysql") {
    const data = await rows(
      sessionId,
      `SELECT trigger_name, CONCAT(action_timing, ' ', event_manipulation)
       FROM information_schema.triggers
       WHERE trigger_schema = ${quote(ns)} AND event_object_table = ${quote(table)}
       ORDER BY action_timing, event_manipulation, action_order`,
      500,
    );
    return data.map((r) => ({ name: String(r[0]), detail: String(r[1] ?? "") }));
  }
  return [];
}

export interface ObjProp {
  label: string;
  value: string;
}

const fmtInt = (v: unknown): string =>
  v == null || v === "" ? "—" : fmtNumber(Math.round(Number(v)));
const fmtBytes = (v: unknown): string => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let x = n;
  while (x >= 1024 && i < u.length - 1) {
    x /= 1024;
    i++;
  }
  return `${x.toFixed(x < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
};

/**
 * Propriedades de um objeto (tabela/view) para o painel de metadados: tamanho,
 * nº de linhas, engine/dono etc. — o que cada motor consegue informar barato.
 * Best-effort: falha vira lista vazia (o painel só some a seção).
 */
export async function objectProperties(
  sessionId: string,
  driver: DriverKind,
  ns: string,
  table: string,
): Promise<ObjProp[]> {
  try {
    if (driver === "postgres") {
      const r = await rows(
        sessionId,
        `SELECT pg_size_pretty(pg_total_relation_size(c.oid)),
                pg_size_pretty(pg_relation_size(c.oid)),
                pg_size_pretty(pg_indexes_size(c.oid)),
                c.reltuples::bigint,
                CASE c.relkind WHEN 'r' THEN 'table' WHEN 'v' THEN 'view'
                     WHEN 'm' THEN 'materialized view' WHEN 'p' THEN 'partitioned table'
                     WHEN 'f' THEN 'foreign table' ELSE c.relkind::text END,
                pg_get_userbyid(c.relowner),
                pg_catalog.obj_description(c.oid, 'pg_class')
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = ${quote(ns)} AND c.relname = ${quote(table)}`,
        1,
      );
      const x = r[0];
      if (!x) return [];
      return [
        { label: t("props.type"), value: String(x[4]) },
        { label: t("props.owner"), value: String(x[5] ?? "") },
        { label: t("props.estRows"), value: fmtInt(x[3]) },
        { label: t("props.totalSize"), value: String(x[0] ?? "") },
        { label: t("props.data"), value: String(x[1] ?? "") },
        { label: t("props.indexes"), value: String(x[2] ?? "") },
        ...(x[6] ? [{ label: t("props.comment"), value: String(x[6]) }] : []),
      ];
    }
    if (driver === "mysql" || driver === "doris") {
      const r = await rows(
        sessionId,
        `SELECT engine, table_rows, data_length, index_length, table_collation,
                create_time, table_comment
         FROM information_schema.tables
         WHERE table_schema = ${quote(ns)} AND table_name = ${quote(table)}`,
        1,
      );
      const x = r[0];
      if (!x) return [];
      return [
        { label: "Engine", value: String(x[0] ?? "") },
        { label: t("props.estRows"), value: fmtInt(x[1]) },
        { label: t("props.data"), value: fmtBytes(x[2]) },
        { label: t("props.indexes"), value: fmtBytes(x[3]) },
        { label: t("props.collation"), value: String(x[4] ?? "") },
        ...(x[5] ? [{ label: t("props.createdAt"), value: String(x[5]).replace("T", " ").slice(0, 19) }] : []),
        ...(x[6] ? [{ label: t("props.comment"), value: String(x[6]) }] : []),
      ];
    }
    if (driver === "sqlserver") {
      const r = await rows(
        sessionId,
        `SELECT SUM(CASE WHEN ps.index_id IN (0,1) THEN ps.row_count ELSE 0 END),
                SUM(ps.reserved_page_count) * 8,
                MAX(CONVERT(varchar(19), o.create_date, 120))
         FROM sys.dm_db_partition_stats ps
         JOIN sys.objects o ON o.object_id = ps.object_id
         JOIN sys.schemas s ON s.schema_id = o.schema_id
         WHERE s.name = ${quote(ns)} AND o.name = ${quote(table)}`,
        1,
      );
      const x = r[0];
      if (!x) return [];
      return [
        { label: t("props.rows"), value: fmtInt(x[0]) },
        { label: t("props.reserved"), value: fmtBytes(Number(x[1]) * 1024) },
        ...(x[2] ? [{ label: t("props.createdAt"), value: String(x[2]) }] : []),
      ];
    }
    if (driver === "clickhouse") {
      const r = await rows(
        sessionId,
        `SELECT sum(rows), formatReadableSize(sum(bytes_on_disk)), any(engine)
         FROM system.parts
         WHERE database = ${quote(ns)} AND table = ${quote(table)} AND active`,
        1,
      );
      const x = r[0];
      if (!x) return [];
      return [
        { label: "Engine", value: String(x[2] ?? "") },
        { label: t("props.rows"), value: fmtInt(x[0]) },
        { label: t("props.diskSize"), value: String(x[1] ?? "—") },
      ];
    }
    if (driver === "sqlite") {
      const r = await rows(sessionId, `SELECT COUNT(*) FROM "${table.replace(/"/g, '""')}"`, 1);
      return [{ label: t("props.rows"), value: fmtInt(r[0]?.[0]) }];
    }
  } catch {
    return [];
  }
  return [];
}

/** Contagem EXATA de linhas (sob demanda no painel — pode ser cara em tabelões). */
export async function countRows(
  sessionId: string,
  driver: DriverKind,
  ns: string,
  table: string,
): Promise<number> {
  const r = await rows(sessionId, `SELECT COUNT(*) FROM ${qualifiedName(driver, ns, table)}`, 1);
  return Number(r[0]?.[0] ?? 0);
}

export async function listIndexes(
  sessionId: string,
  driver: DriverKind,
  ns: string,
  table: string,
): Promise<SubItem[]> {
  if (driver === "sqlite") {
    const idxs = await rows(sessionId, `PRAGMA index_list("${table.replace(/"/g, '""')}")`, 500);
    // colunas: seq, name, unique, origin, partial
    const out: SubItem[] = [];
    for (const r of idxs) {
      const name = String(r[1]);
      const unique = String(r[2]) === "1";
      const info = await rows(sessionId, `PRAGMA index_info("${name.replace(/"/g, '""')}")`, 500);
      const cols = info.map((c) => String(c[2])).join(", ");
      out.push({ name, detail: `${unique ? "unique " : ""}(${cols})` });
    }
    return out;
  }
  if (driver === "clickhouse") return []; // sem índices no sentido OLTP
  if (driver === "doris") return []; // OLAP: sem índices secundários no sentido OLTP
  if (driver === "kafka") return []; // tópicos não têm índices
  if (driver === "mongodb") {
    // getIndexes() → colunas [name, key].
    const data = await rows(sessionId, `use ${ns};\ndb.${table}.getIndexes()`, 500);
    return data.map((r) => ({ name: String(r[0]), detail: r[1] ? `(${r[1]})` : "" }));
  }
  if (driver === "postgres") {
    const data = await rows(
      sessionId,
      `SELECT indexname, indexdef FROM pg_catalog.pg_indexes
       WHERE schemaname = ${quote(ns)} AND tablename = ${quote(table)}
       ORDER BY indexname`,
      500,
    );
    return data.map((r) => ({
      name: String(r[0]),
      detail: String(r[1]).replace(/^CREATE (UNIQUE )?INDEX .* USING /, "").slice(0, 80),
    }));
  }
  if (driver === "sqlserver") {
    const data = await rows(
      sessionId,
      `SELECT i.name,
              (CASE WHEN i.is_unique = 1 THEN 'unique ' ELSE '' END) + '(' +
               STRING_AGG(c.name, ', ') WITHIN GROUP (ORDER BY ic.key_ordinal) + ')'
       FROM sys.indexes i
       JOIN sys.tables t ON t.object_id = i.object_id
       JOIN sys.schemas s ON s.schema_id = t.schema_id
       JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
       JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
       WHERE s.name = ${quote(ns)} AND t.name = ${quote(table)} AND i.name IS NOT NULL
       GROUP BY i.name, i.is_unique
       ORDER BY i.name`,
      500,
    );
    return data.map((r) => ({ name: String(r[0]), detail: String(r[1]) }));
  }
  const data = await rows(
    sessionId,
    `SELECT index_name,
            CONCAT(IF(MAX(non_unique) = 0, 'unique ', ''), '(',
                   GROUP_CONCAT(column_name ORDER BY seq_in_index SEPARATOR ', '), ')')
     FROM information_schema.statistics
     WHERE table_schema = ${quote(ns)} AND table_name = ${quote(table)}
     GROUP BY index_name ORDER BY index_name`,
    500,
  );
  return data.map((r) => ({ name: String(r[0]), detail: String(r[1]) }));
}

/** Constraints: PK, FKs, unique, check — com a definição resumida. */
export async function listTableKeys(
  sessionId: string,
  driver: DriverKind,
  ns: string,
  table: string,
): Promise<SubItem[]> {
  if (driver === "sqlite") {
    const out: SubItem[] = [];
    // PK a partir do table_info (coluna pk > 0)
    const info = await rows(sessionId, `PRAGMA table_info("${table.replace(/"/g, '""')}")`, 500);
    const pk = info
      .filter((r) => String(r[5]) !== "0")
      .sort((a, b) => Number(a[5]) - Number(b[5]))
      .map((r) => String(r[1]));
    if (pk.length) out.push({ name: "PRIMARY KEY", detail: `(${pk.join(", ")})` });
    // FKs
    const fks = await rows(sessionId, `PRAGMA foreign_key_list("${table.replace(/"/g, '""')}")`, 500);
    // colunas: id, seq, table, from, to, on_update, on_delete, match
    for (const r of fks) {
      out.push({
        name: `FK ${r[3]}`,
        detail: `→ ${r[2]}(${r[4]})`,
      });
    }
    return out;
  }
  if (driver === "clickhouse" || driver === "doris" || driver === "mongodb" || driver === "kafka") return []; // sem constraints
  if (driver === "postgres") {
    const data = await rows(
      sessionId,
      `SELECT conname, pg_catalog.pg_get_constraintdef(oid)
       FROM pg_catalog.pg_constraint
       WHERE conrelid = ${quote(`"${ns}"."${table}"`)}::regclass
       ORDER BY contype, conname`,
      500,
    );
    return data.map((r) => ({ name: String(r[0]), detail: String(r[1]) }));
  }
  if (driver === "sqlserver") {
    const data = await rows(
      sessionId,
      `SELECT constraint_name, constraint_type
       FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
       WHERE table_schema = ${quote(ns)} AND table_name = ${quote(table)}
       ORDER BY constraint_type, constraint_name`,
      500,
    );
    return data.map((r) => ({ name: String(r[0]), detail: String(r[1]) }));
  }
  const data = await rows(
    sessionId,
    `SELECT tc.constraint_name,
            CONCAT(tc.constraint_type,
                   COALESCE(CONCAT(' → ', kcu.referenced_table_name), ''))
     FROM information_schema.table_constraints tc
     LEFT JOIN information_schema.key_column_usage kcu
       ON kcu.constraint_name = tc.constraint_name
      AND kcu.table_schema = tc.table_schema
      AND kcu.table_name = tc.table_name
      AND kcu.referenced_table_name IS NOT NULL
     WHERE tc.table_schema = ${quote(ns)} AND tc.table_name = ${quote(table)}
     GROUP BY tc.constraint_name, tc.constraint_type, kcu.referenced_table_name
     ORDER BY tc.constraint_type, tc.constraint_name`,
    500,
  );
  return data.map((r) => ({ name: String(r[0]), detail: String(r[1]) }));
}

/* ------------------- Cache para autocomplete ---------------------- */

/** Coluna no cache de autocomplete — nome + tipo (para o «detail» do IntelliSense). */
export interface CatalogColumn {
  name: string;
  type: string;
}

export interface CompletionCatalog {
  namespaces: Set<string>;
  /** namespace → tabelas/views */
  tables: Map<string, Set<string>>;
  /** "namespace.tabela" → colunas (nome + tipo) */
  columns: Map<string, CatalogColumn[]>;
  /** tabela (minúscula) → foreign keys, para JOIN automático */
  fks: Map<string, ForeignKeyEdge[]>;
  /** Namespaces de sistema (ex.: `sys` no SQL Server): conhecidos p/ validação e
   *  completáveis via `sys.`, mas fora da sugestão geral (não poluem). */
  systemNamespaces?: Set<string>;
}

const completionCaches = new Map<string, CompletionCatalog>();

/** Ouvintes de mudança do catálogo (carga, refresh por DDL, ajuste otimista):
 *  o App revalida os editores sem cada chamador precisar saber disso. */
const catalogListeners = new Set<() => void>();

export function onCatalogChange(fn: () => void): () => void {
  catalogListeners.add(fn);
  return () => catalogListeners.delete(fn);
}

function notifyCatalog(): void {
  for (const fn of catalogListeners) {
    try {
      fn();
    } catch (e) {
      console.warn("beltran: catalog listener failed —", e);
    }
  }
}

export function completionCatalogFor(profileId: string): CompletionCatalog | undefined {
  return completionCaches.get(profileId);
}

/** Todos os catálogos em cache (perfis conectados + bancos derivados), para a
 *  busca global de objetos. */
export function allCompletionCatalogs(): Array<[string, CompletionCatalog]> {
  return [...completionCaches.entries()];
}

/** Teto de colunas por consulta de catálogo. Ao bater nele a carga única não
 *  vale (colunas somem em silêncio) e o catálogo é carregado schema a schema. */
const COLUMN_CAP = 50_000;

/** Cargas em andamento por perfil: conectar aba + explorador disparava a carga
 *  completa duas vezes ao mesmo tempo (dobro de round trips em banco remoto). */
const inflight = new Map<string, Promise<void>>();

function emptyCatalog(): CompletionCatalog {
  return {
    namespaces: new Set(),
    tables: new Map(),
    columns: new Map(),
    fks: new Map(),
    systemNamespaces: new Set(),
  };
}

/** SQL de colunas do catálogo — do banco inteiro, ou só de um schema (`ns`). */
function columnsSql(driver: DriverKind, ns?: string): string {
  const lit = ns === undefined ? null : quote(ns);
  if (driver === "clickhouse") {
    return `SELECT database, table, name, type FROM system.columns
         WHERE database NOT IN ('system','INFORMATION_SCHEMA','information_schema')
         ${lit ? `AND database = ${lit}` : ""}
         ORDER BY database, table, position`;
  }
  if (driver === "postgres") {
    return `SELECT n.nspname, c.relname, a.attname,
                pg_catalog.format_type(a.atttypid, a.atttypmod)
         FROM pg_catalog.pg_attribute a
         JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind IN ('r','p','v','m','f')
           AND a.attnum > 0 AND NOT a.attisdropped
           AND n.nspname NOT LIKE 'pg\\_%'
           ${lit ? `AND n.nspname = ${lit}` : ""}
         ORDER BY 1, 2, a.attnum`;
  }
  if (driver === "sqlserver") {
    return `SELECT table_schema, table_name, column_name, data_type
           FROM INFORMATION_SCHEMA.COLUMNS
           ${lit ? `WHERE table_schema = ${lit}` : ""}
           ORDER BY table_schema, table_name, ordinal_position`;
  }
  // MySQL/Doris: information_schema.columns lista TODOS os schemas do
  // servidor. Sem excluir os de sistema (inclusive o próprio
  // `information_schema`, que sozinho traz centenas de colunas), o
  // catálogo de autocomplete/busca afoga as tabelas do usuário no lixo
  // do sistema — o que fazia o autocomplete "não funcionar" no MySQL.
  return `SELECT table_schema, table_name, column_name, column_type
           FROM information_schema.columns
           WHERE table_schema NOT IN ('mysql','sys','performance_schema','information_schema')
           ${lit ? `AND table_schema = ${lit}` : ""}
           ORDER BY table_schema, table_name, ordinal_position`;
}

function ingestColumns(catalog: CompletionCatalog, data: (string | null)[][]): void {
  for (const r of data) {
    const [ns, table, col, type] = [String(r[0]), String(r[1]), String(r[2]), String(r[3] ?? "")];
    catalog.namespaces.add(ns);
    if (!catalog.tables.has(ns)) catalog.tables.set(ns, new Set());
    catalog.tables.get(ns)!.add(table);
    const key = `${ns}.${table}`;
    if (!catalog.columns.has(key)) catalog.columns.set(key, []);
    catalog.columns.get(key)!.push({ name: col, type });
  }
}

/** FKs por schema (para JOIN automático) — melhor esforço. */
async function loadFks(
  catalog: CompletionCatalog,
  sessionId: string,
  driver: DriverKind,
  namespaces: string[],
): Promise<void> {
  for (const ns of namespaces) {
    try {
      const edges = await listForeignKeys(sessionId, driver, ns);
      for (const e of edges) {
        const k = e.table.toLowerCase();
        if (!catalog.fks.has(k)) catalog.fks.set(k, []);
        catalog.fks.get(k)!.push(e);
      }
    } catch {
      // FKs são opcionais para o autocomplete
    }
  }
}

/**
 * Carrega o catálogo de autocomplete do editor. Dispara ao conectar o
 * explorador e é deduplicada por perfil: chamadas concorrentes dividem a mesma
 * carga (`force` espera a atual terminar e refaz — ex.: troca de banco).
 */
export function prefetchCompletionCatalog(
  sessionId: string,
  driver: DriverKind,
  profileId: string,
  force = false,
): Promise<void> {
  const running = inflight.get(profileId);
  if (running && !force) return running;
  const start = () =>
    perfTime("catalog.total", () => loadCompletionCatalog(sessionId, driver, profileId), driver);
  const p = (running ? running.catch(() => {}).then(start) : start()).finally(() => {
    if (inflight.get(profileId) === p) inflight.delete(profileId);
  });
  inflight.set(profileId, p);
  return p;
}

async function loadCompletionCatalog(
  sessionId: string,
  driver: DriverKind,
  profileId: string,
): Promise<void> {
  // MCP não é relacional: o "catálogo" são tools/resources/prompts do servidor.
  if (driver === "mcp") {
    await prefetchMcpCatalog(sessionId, profileId);
    notifyCatalog();
    return;
  }
  // Redis/DynamoDB: sem catálogo relacional para autocomplete.
  if (driver === "redis" || driver === "dynamodb") return;

  const catalog = emptyCatalog();

  if (driver === "sqlite") {
    const tables = await rows(
      sessionId,
      `SELECT name FROM sqlite_master WHERE type IN ('table','view')
         AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      5000,
    );
    catalog.namespaces.add("main");
    catalog.tables.set("main", new Set());
    for (const t of tables) {
      const table = String(t[0]);
      catalog.tables.get("main")!.add(table);
      const cols = await rows(sessionId, `PRAGMA table_info("${table.replace(/"/g, '""')}")`, 2000);
      catalog.columns.set(
        "main." + table,
        cols.map((c) => ({ name: String(c[1]), type: String(c[2] ?? "") })),
      );
    }
    completionCaches.set(profileId, catalog);
    notifyCatalog();
    await loadFks(catalog, sessionId, driver, ["main"]);
    return;
  }

  let data = await perfTime("catalog.columns", () => rows(sessionId, columnsSql(driver), COLUMN_CAP), driver);
  if (data.length >= COLUMN_CAP) {
    // Banco grande: a carga única foi truncada (tabelas/colunas faltando).
    // Carrega schema a schema, cada um com o seu teto.
    data = [];
    for (const ns of await listNamespaces(sessionId, driver)) {
      data.push(...(await rows(sessionId, columnsSql(driver, ns), COLUMN_CAP)));
    }
  }
  ingestColumns(catalog, data);
  // SQL Server: as system views (sys.tables, sys.columns, …) NÃO estão no
  // INFORMATION_SCHEMA. Buscamos o schema `sys` à parte e o marcamos como
  // sistema — completável via `sys.` e conhecido pela validação (não marca
  // sys.* como "não encontrada"), mas fora da sugestão geral.
  if (driver === "sqlserver") {
    try {
      const sysCols = await rows(
        sessionId,
        `SELECT o.name, c.name, ty.name
         FROM sys.all_columns c
         JOIN sys.all_objects o ON o.object_id = c.object_id
         JOIN sys.types ty ON ty.user_type_id = c.user_type_id
         WHERE o.schema_id = SCHEMA_ID('sys') AND o.type IN ('V','U')
         ORDER BY o.name, c.column_id`,
        COLUMN_CAP,
      );
      if (sysCols.length) {
        catalog.namespaces.add("sys");
        catalog.systemNamespaces!.add("sys");
        catalog.tables.set("sys", catalog.tables.get("sys") ?? new Set());
        for (const r of sysCols) {
          const [table, col, type] = [String(r[0]), String(r[1]), String(r[2] ?? "")];
          catalog.tables.get("sys")!.add(table);
          const key = `sys.${table}`;
          if (!catalog.columns.has(key)) catalog.columns.set(key, []);
          catalog.columns.get(key)!.push({ name: col, type });
        }
      }
    } catch {
      // sistema de catálogo indisponível → segue sem o sys (não quebra o prefetch)
    }
  }
  // Publica já: tabelas e colunas são o que o autocomplete precisa. As FKs
  // (uma consulta por schema, em série) entram depois, sem segurar o resto —
  // em banco remoto cada uma é um round trip.
  completionCaches.set(profileId, catalog);
  notifyCatalog();
  await perfTime(
    "catalog.fks",
    () => loadFks(catalog, sessionId, driver, [...catalog.namespaces].slice(0, 20)),
    driver,
  );
}

/** Schema onde um `CREATE TABLE` sem qualificação cai, quando dá para deduzir. */
function defaultNamespace(catalog: CompletionCatalog, driver: DriverKind): string | undefined {
  if (driver === "sqlite") return "main";
  const preferred = driver === "postgres" ? "public" : driver === "sqlserver" ? "dbo" : null;
  if (preferred && catalog.namespaces.has(preferred)) return preferred;
  const user = [...catalog.namespaces].filter((n) => !catalog.systemNamespaces?.has(n));
  return user.length === 1 ? user[0] : undefined;
}

function dropNamespace(catalog: CompletionCatalog, ns: string): void {
  for (const table of catalog.tables.get(ns) ?? []) catalog.fks.delete(table.toLowerCase());
  catalog.tables.delete(ns);
  for (const key of [...catalog.columns.keys()]) {
    if (key.startsWith(`${ns}.`)) catalog.columns.delete(key);
  }
}

/**
 * Aplica no catálogo, na hora, o que o DDL declara (objeto novo aparece no
 * autocomplete sem esperar a consulta ao servidor). Devolve o que ainda precisa
 * ser relido do servidor: schemas afetados, ou tudo quando o schema é incerto.
 */
function applySchemaChanges(
  catalog: CompletionCatalog,
  driver: DriverKind,
  changes: SchemaChange[],
): { changed: boolean; all: boolean; namespaces: Set<string> } {
  let changed = false;
  let all = false;
  const namespaces = new Set<string>();
  for (const c of changes) {
    if (c.kind === "schema") {
      if (c.op === "create" && !catalog.namespaces.has(c.name)) {
        catalog.namespaces.add(c.name);
        catalog.tables.set(c.name, new Set());
        changed = true;
      } else if (c.op === "drop" && catalog.namespaces.has(c.name)) {
        dropNamespace(catalog, c.name);
        catalog.namespaces.delete(c.name);
        changed = true;
      }
      continue;
    }
    const ns = c.ns ?? defaultNamespace(catalog, driver);
    if (!ns) {
      all = true; // não dá para saber o schema: relê tudo
      continue;
    }
    namespaces.add(ns);
    const key = `${ns}.${c.name}`;
    if (c.op === "create") {
      if (!catalog.tables.has(ns)) catalog.tables.set(ns, new Set());
      catalog.namespaces.add(ns);
      if (!catalog.tables.get(ns)!.has(c.name)) {
        catalog.tables.get(ns)!.add(c.name);
        if (!catalog.columns.has(key)) catalog.columns.set(key, []);
        changed = true;
      }
    } else if (c.op === "drop") {
      if (catalog.tables.get(ns)?.delete(c.name)) {
        catalog.columns.delete(key);
        catalog.fks.delete(c.name.toLowerCase());
        changed = true;
      }
    }
  }
  return { changed, all, namespaces };
}

/** Relê só os schemas dados e troca-os no catálogo em cache. */
async function refreshNamespaces(
  sessionId: string,
  driver: DriverKind,
  profileId: string,
  namespaces: string[],
): Promise<void> {
  // Carga completa em andamento: espera, para a releitura valer por cima dela.
  await inflight.get(profileId)?.catch(() => {});
  const catalog = completionCaches.get(profileId);
  if (!catalog) return;
  for (const ns of namespaces) {
    const data = await rows(sessionId, columnsSql(driver, ns), COLUMN_CAP);
    const known = catalog.namespaces.has(ns);
    dropNamespace(catalog, ns);
    if (data.length === 0 && known) catalog.tables.set(ns, new Set());
    ingestColumns(catalog, data);
    await loadFks(catalog, sessionId, driver, [ns]);
  }
  notifyCatalog();
}

/** Atrasos de releitura por perfil: junta uma sequência de DDLs numa só carga. */
const REFRESH_DELAY_MS = 300;
const MAX_SCOPED_NAMESPACES = 5;
const pendingRefresh = new Map<
  string,
  { sessionId: string; driver: DriverKind; all: boolean; namespaces: Set<string>; timer: ReturnType<typeof setTimeout> }
>();

/**
 * Chamado depois de uma query bem-sucedida: se ela mudou objetos (CREATE/DROP/
 * ALTER de tabela, view, schema), o catálogo do autocomplete acompanha — na hora
 * pelo que o SQL declara, e depois relendo do servidor só o que foi afetado.
 * `sessionId` é a da aba que rodou o DDL (enxerga o objeto até em transação).
 */
export function noteSchemaChange(
  profileId: string,
  driver: DriverKind,
  sessionId: string,
  sql: string,
): void {
  const catalog = completionCaches.get(profileId);
  if (!catalog) return; // sem catálogo ainda: a carga inicial já pega tudo
  const changes = schemaChanges(sql);
  if (changes.length === 0) return;

  const { changed, all, namespaces } = applySchemaChanges(catalog, driver, changes);
  if (changed) notifyCatalog();
  if (!all && namespaces.size === 0) return;

  const prev = pendingRefresh.get(profileId);
  if (prev) clearTimeout(prev.timer);
  const merged = {
    sessionId,
    driver,
    all: all || prev?.all === true,
    namespaces: new Set([...(prev?.namespaces ?? []), ...namespaces]),
  };
  const timer = setTimeout(() => {
    pendingRefresh.delete(profileId);
    const full = merged.all || driver === "sqlite" || merged.namespaces.size > MAX_SCOPED_NAMESPACES;
    const run = full
      ? prefetchCompletionCatalog(merged.sessionId, driver, profileId, true)
      : refreshNamespaces(merged.sessionId, driver, profileId, [...merged.namespaces]);
    run.catch((e) => console.warn("beltran: catalog refresh failed —", e));
  }, REFRESH_DELAY_MS);
  pendingRefresh.set(profileId, { ...merged, timer });
}

/** Catálogo de autocomplete do MCP: tools/resources/prompts + argumentos. */
async function prefetchMcpCatalog(sessionId: string, profileId: string): Promise<void> {
  const safe = async (cmd: string) => {
    try {
      return await rows(sessionId, cmd, 5000);
    } catch {
      return [] as (string | null)[][]; // capability ausente / servidor recusou
    }
  };
  const [toolRows, resRows, promptRows] = await Promise.all([
    safe("tools"),
    safe("resources"),
    safe("prompts"),
  ]);
  setMcpCatalog(profileId, {
    // tools/prompts: [nome, descrição, spec-de-args] · resources: [uri, nome, mime, desc]
    tools: toolRows.map((r) => ({
      name: String(r[0]),
      detail: String(r[1] ?? ""),
      args: parseArgNames(r[2] == null ? undefined : String(r[2])),
    })),
    resources: resRows.map((r) => ({
      uri: String(r[0]),
      name: String(r[1] ?? ""),
      detail: String(r[3] ?? ""),
    })),
    prompts: promptRows.map((r) => ({
      name: String(r[0]),
      detail: String(r[1] ?? ""),
      args: parseArgNames(r[2] == null ? undefined : String(r[2])),
    })),
  });
}

/* --------------------------- Definições --------------------------- */

export interface TableScriptParts {
  /** CREATE TABLE com constraints inline, exceto FKs. */
  create: string;
  /** ALTER TABLE … ADD CONSTRAINT (FKs) — aplicáveis após criar todas as tabelas. */
  foreignKeys: string[];
  /** CREATE INDEX dos índices que não pertencem a constraints. */
  indexes: string[];
}

/** Postgres não tem SHOW CREATE TABLE: o script é montado do catálogo —
 *  colunas com tipo/default/not null, constraints (PK/FK/unique/check) e
 *  índices que não pertencem a constraints. FKs saem separadas para que o
 *  backup possa criar todas as tabelas antes de ligá-las. */
export async function pgTableScriptParts(
  sessionId: string,
  ns: string,
  table: string,
): Promise<TableScriptParts> {
  const regclass = `${quote(`"${ns}"."${table}"`)}::regclass`;
  const cols = await rows(
    sessionId,
    `SELECT a.attname,
            pg_catalog.format_type(a.atttypid, a.atttypmod),
            a.attnotnull,
            pg_catalog.pg_get_expr(d.adbin, d.adrelid)
     FROM pg_catalog.pg_attribute a
     LEFT JOIN pg_catalog.pg_attrdef d
       ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE a.attrelid = ${regclass} AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY a.attnum`,
    2000,
  );
  const constraints = await rows(
    sessionId,
    `SELECT conname, pg_catalog.pg_get_constraintdef(oid), contype
     FROM pg_catalog.pg_constraint
     WHERE conrelid = ${regclass}
     ORDER BY contype, conname`,
    500,
  );
  const indexes = await rows(
    sessionId,
    `SELECT pg_catalog.pg_get_indexdef(i.indexrelid)
     FROM pg_catalog.pg_index i
     WHERE i.indrelid = ${regclass}
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint con
                       WHERE con.conindid = i.indexrelid)`,
    500,
  );

  const lines = cols.map((c) => {
    let line = `    "${c[0]}" ${c[1]}`;
    if (String(c[2]) === "t" || String(c[2]) === "true") line += " NOT NULL";
    if (c[3]) line += ` DEFAULT ${c[3]}`;
    return line;
  });
  const foreignKeys: string[] = [];
  for (const con of constraints) {
    if (String(con[2]) === "f") {
      foreignKeys.push(
        `ALTER TABLE "${ns}"."${table}" ADD CONSTRAINT "${con[0]}" ${con[1]};`,
      );
    } else {
      lines.push(`    CONSTRAINT "${con[0]}" ${con[1]}`);
    }
  }

  return {
    create: `CREATE TABLE "${ns}"."${table}" (\n${lines.join(",\n")}\n);`,
    foreignKeys,
    indexes: indexes.map((idx) => `${idx[0]};`),
  };
}

async function pgTableScript(sessionId: string, ns: string, table: string): Promise<string> {
  const parts = await pgTableScriptParts(sessionId, ns, table);
  const extras = [...parts.foreignKeys, ...parts.indexes];
  return extras.length ? `${parts.create}\n\n${extras.join("\n")}` : parts.create;
}

/** DDL do objeto ("Script as CREATE"). */
export async function getDefinition(
  sessionId: string,
  driver: DriverKind,
  ns: string,
  category: CategoryKey,
  obj: DbObject,
): Promise<string> {
  if (driver === "sqlite") {
    // sqlite_master.sql já guarda o CREATE original.
    const r = await rows(
      sessionId,
      `SELECT sql FROM sqlite_master WHERE name = ${quote(obj.name)}`,
      10,
    );
    return r[0]?.[0] ? `${r[0][0]};` : `-- ${t("props.defNotFound", { name: obj.display })}`;
  }
  if (driver === "sqlserver" && category === "triggers") {
    const r = await rows(sessionId, `SELECT OBJECT_DEFINITION(OBJECT_ID(${quote(`[${ns}].[${obj.name}]`)}))`, 10);
    return r[0]?.[0] ? String(r[0][0]) : `-- ${t("props.defNotFound", { name: obj.display })}`;
  }
  if (driver === "postgres") {
    const qualified = `${quote(`"${ns}"."${obj.name}"`)}::regclass`;
    let sql: string;
    switch (category) {
      case "tables":
        return pgTableScript(sessionId, ns, obj.name);
      case "functions":
      case "procedures":
        sql = `SELECT pg_catalog.pg_get_functiondef(${obj.meta}::oid)`;
        break;
      case "triggers":
        sql = `SELECT pg_catalog.pg_get_triggerdef(${obj.meta}::oid, true)`;
        break;
      case "views":
        sql = `SELECT 'CREATE OR REPLACE VIEW "${ns}"."${obj.name}" AS'
               || E'\\n' || pg_catalog.pg_get_viewdef(${qualified}, true)`;
        break;
      case "matviews":
        sql = `SELECT 'CREATE MATERIALIZED VIEW "${ns}"."${obj.name}" AS'
               || E'\\n' || pg_catalog.pg_get_viewdef(${qualified}, true)`;
        break;
      default:
        return `-- ${t("props.defUnavailable", { name: obj.display })}`;
    }
    const r = await rows(sessionId, sql, 10);
    return String(r[0]?.[0] ?? "");
  }

  // MySQL: SHOW CREATE devolve o DDL numa coluna cujo nome varia por tipo
  // de objeto ("Create View", "Create Procedure", "SQL Original Statement"…).
  const kind: Partial<Record<CategoryKey, string>> = {
    tables: "TABLE",
    views: "VIEW",
    procedures: "PROCEDURE",
    functions: "FUNCTION",
    triggers: "TRIGGER",
    events: "EVENT",
  };
  const showKind = kind[category];
  if (!showKind) return `-- ${t("props.defUnavailable", { name: obj.display })}`;

  const outcome = await execute(
    sessionId,
    `SHOW CREATE ${showKind} ${qualifiedName("mysql", ns, obj.name)}`,
    10,
  );
  const rs = outcome.result_sets[0];
  if (!rs || rs.rows.length === 0) return "";
  const idx = rs.columns.findIndex(
    (c) => c.name.startsWith("Create") || c.name.startsWith("SQL Original"),
  );
  return String(rs.rows[0][idx >= 0 ? idx : 0] ?? "");
}

/* ---------------------- Usuários e permissões ---------------------- */

export interface DbUser {
  /** Nome do role/usuário. */
  name: string;
  /** MySQL: host da conta ('%'/'localhost'). */
  host?: string;
  /** Atributos exibidos esmaecidos (superuser, login, host…). */
  detail: string;
  raw: (string | null)[];
}

export async function listUsers(sessionId: string, driver: DriverKind): Promise<DbUser[]> {
  if (driver === "sqlserver") {
    const data = await rows(
      sessionId,
      `SELECT name, type_desc, is_disabled
       FROM sys.server_principals
       WHERE type IN ('S','U','G') AND name NOT LIKE '##%'
       ORDER BY name`,
      1000,
    );
    return data.map((r) => ({
      name: String(r[0]),
      detail: `${String(r[1]).toLowerCase()}${String(r[2]) === "1" ? " · desabilitado" : ""}`,
      raw: r,
    }));
  }
  if (driver === "clickhouse") {
    const data = await rows(sessionId, `SELECT name, storage FROM system.users ORDER BY name`, 1000);
    return data.map((r) => ({ name: String(r[0]), detail: String(r[1] ?? ""), raw: r }));
  }
  if (driver === "postgres") {
    const data = await rows(
      sessionId,
      `SELECT rolname, rolsuper, rolcanlogin, rolcreatedb, rolcreaterole,
              rolreplication, rolconnlimit
       FROM pg_catalog.pg_roles
       WHERE rolname NOT LIKE 'pg\\_%'
       ORDER BY rolname`,
      1000,
    );
    const flag = (v: string | null) => String(v) === "t" || String(v) === "true";
    return data.map((r) => {
      const attrs = [
        flag(r[1]) && "superuser",
        flag(r[2]) ? "login" : "norole-login",
        flag(r[3]) && "createdb",
        flag(r[4]) && "createrole",
        flag(r[5]) && "replication",
      ]
        .filter((a) => a && a !== "norole-login")
        .join(", ");
      return { name: String(r[0]), detail: attrs || "sem atributos", raw: r };
    });
  }
  // Doris tem sistema de auth próprio (sem mysql.user acessível por SELECT):
  // gestão de usuários fica para uma próxima versão.
  if (driver === "doris") return [];
  // MongoDB: usuários via db.runCommand(usersInfo) — fica para depois (v1 leitura).
  if (driver === "mongodb") return [];
  if (driver === "kafka") return []; // ACLs do Kafka ficam para depois

  const data = await rows(
    sessionId,
    `SELECT user, host, account_locked FROM mysql.user ORDER BY user, host`,
    1000,
  );
  return data.map((r) => ({
    name: String(r[0]),
    host: String(r[1]),
    detail: `@${r[1]}${String(r[2]) === "Y" ? " · bloqueado" : ""}`,
    raw: r,
  }));
}

/** SQL aberto numa aba para inspecionar as permissões de um usuário. */
export function grantsSql(driver: DriverKind, user: DbUser): string {
  if (driver === "postgres") {
    const name = user.name.replace(/'/g, "''");
    return `-- ${t("grants.title", { name: user.name })}

-- ${t("grants.tablePrivileges")}
SELECT table_schema, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE grantee = '${name}'
ORDER BY table_schema, table_name, privilege_type;

-- ${t("grants.roleMemberships")}
SELECT r.rolname AS role, m.rolname AS member
FROM pg_catalog.pg_auth_members am
JOIN pg_catalog.pg_roles r ON r.oid = am.roleid
JOIN pg_catalog.pg_roles m ON m.oid = am.member
WHERE r.rolname = '${name}' OR m.rolname = '${name}';

-- ${t("grants.defaultPrivileges")}
SELECT * FROM pg_catalog.pg_default_acl;`;
  }
  if (driver === "sqlserver") {
    const name = user.name.replace(/'/g, "''");
    return `-- ${t("grants.title", { name: user.name })} (SQL Server)

-- ${t("grants.directPrivileges")}
SELECT dp.class_desc,
       COALESCE(SCHEMA_NAME(o.schema_id) + '.', '') + COALESCE(o.name, '') AS object,
       dp.permission_name, dp.state_desc
FROM sys.database_permissions dp
LEFT JOIN sys.objects o ON dp.major_id = o.object_id
WHERE dp.grantee_principal_id = DATABASE_PRINCIPAL_ID('${name}')
ORDER BY object, dp.permission_name;

-- ${t("grants.userRoles")}
SELECT r.name AS role
FROM sys.database_role_members rm
JOIN sys.database_principals r ON r.principal_id = rm.role_principal_id
JOIN sys.database_principals u ON u.principal_id = rm.member_principal_id
WHERE u.name = '${name}';`;
  }
  if (driver === "clickhouse") {
    // ClickHouse: identificador (nome), sem o par usuário@host do MySQL.
    return `SHOW GRANTS FOR ${chIdent(user.name)};`;
  }
  // MySQL / Doris (protocolo MySQL): usuário@host.
  const u = user.name.replace(/'/g, "''");
  const h = (user.host ?? "%").replace(/'/g, "''");
  return `SHOW GRANTS FOR '${u}'@'${h}';`;
}

/** Identificador ClickHouse entre crases (escapa crases internas). */
function chIdent(name: string): string {
  return "`" + name.replace(/`/g, "``") + "`";
}

/** Script CREATE do usuário/role. */
export async function userCreateScript(
  sessionId: string,
  driver: DriverKind,
  user: DbUser,
): Promise<string> {
  if (driver === "postgres") {
    const flag = (v: string | null) => String(v) === "t" || String(v) === "true";
    const [, superuser, login, createdb, createrole, replication, connlimit] = user.raw;
    const opts = [
      flag(superuser) ? "SUPERUSER" : "NOSUPERUSER",
      flag(login) ? "LOGIN" : "NOLOGIN",
      flag(createdb) ? "CREATEDB" : "NOCREATEDB",
      flag(createrole) ? "CREATEROLE" : "NOCREATEROLE",
      flag(replication) ? "REPLICATION" : "NOREPLICATION",
      Number(connlimit) >= 0 ? `CONNECTION LIMIT ${connlimit}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    return `CREATE ROLE "${user.name}" ${opts};\n-- ${t("grants.setPassword")}:\n-- ALTER ROLE "${user.name}" WITH PASSWORD '…';`;
  }
  if (driver === "clickhouse") {
    // ClickHouse tem SHOW CREATE USER (por nome, sem @host).
    const outcome = await execute(sessionId, `SHOW CREATE USER ${chIdent(user.name)}`, 10);
    return String(outcome.result_sets[0]?.rows[0]?.[0] ?? "");
  }
  if (driver === "sqlserver") {
    // SQL Server não tem SHOW CREATE USER — reconstrói o essencial (usuário +
    // papéis atuais) consultando o catálogo.
    const name = user.name.replace(/'/g, "''");
    const id = user.name.replace(/]/g, "]]");
    const rolesOut = await execute(
      sessionId,
      `SELECT r.name FROM sys.database_role_members rm
       JOIN sys.database_principals r ON r.principal_id = rm.role_principal_id
       JOIN sys.database_principals u ON u.principal_id = rm.member_principal_id
       WHERE u.name = '${name}' ORDER BY r.name`,
      200,
    );
    const roles = (rolesOut.result_sets[0]?.rows ?? []).map((r) => String(r[0]));
    const roleLines = roles.length
      ? roles.map((rn) => `ALTER ROLE [${rn.replace(/]/g, "]]")}] ADD MEMBER [${id}];`).join("\n")
      : `-- ${t("grants.noRoles")}`;
    return `-- ${t("grants.userApprox", { name: user.name })}
CREATE USER [${id}] FOR LOGIN [${id}];

-- ${t("grants.currentRoles")}:
${roleLines}`;
  }
  // MySQL / Doris (protocolo MySQL): SHOW CREATE USER usuário@host.
  const u = user.name.replace(/'/g, "''");
  const h = (user.host ?? "%").replace(/'/g, "''");
  const outcome = await execute(sessionId, `SHOW CREATE USER '${u}'@'${h}'`, 10);
  const rs = outcome.result_sets[0];
  return String(rs?.rows[0]?.[0] ?? "");
}

/** Template comentado de criação de usuário/acesso, no dialeto do driver. */
export { newUserTemplate } from "./usertemplates";

/** Kafka: lista as ACLs do cluster via a DSL `acls` (admin protocol). */
export async function listAcls(sessionId: string): Promise<KafkaAcl[]> {
  const outcome = await execute(sessionId, "acls", 5000);
  return parseAclRows(outcome.result_sets[0]?.rows ?? []);
}

/* ------------------------- Diagrama ER ----------------------------- */

export interface ForeignKeyEdge {
  table: string;
  column: string;
  refTable: string;
  refColumn: string;
}

export async function listForeignKeys(
  sessionId: string,
  driver: DriverKind,
  ns: string,
): Promise<ForeignKeyEdge[]> {
  if (driver === "sqlite") {
    const tables = await rows(
      sessionId,
      `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`,
      2000,
    );
    const edges: ForeignKeyEdge[] = [];
    for (const t of tables) {
      const table = String(t[0]);
      const fks = await rows(sessionId, `PRAGMA foreign_key_list("${table.replace(/"/g, '""')}")`, 500);
      // colunas: id, seq, table, from, to, ...
      for (const r of fks) {
        edges.push({
          table,
          column: String(r[3]),
          refTable: String(r[2]),
          refColumn: String(r[4]),
        });
      }
    }
    return edges;
  }
  if (driver === "clickhouse" || driver === "doris" || driver === "mongodb" || driver === "kafka") return []; // sem foreign keys
  const sql =
    driver === "postgres"
      ? `SELECT tc.table_name, kcu.column_name, ccu.table_name, ccu.column_name
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON kcu.constraint_name = tc.constraint_name
          AND kcu.table_schema = tc.table_schema
         JOIN information_schema.constraint_column_usage ccu
           ON ccu.constraint_name = tc.constraint_name
          AND ccu.table_schema = tc.table_schema
         WHERE tc.constraint_type = 'FOREIGN KEY'
           AND tc.table_schema = ${quote(ns)}
         ORDER BY 1, 2`
      : driver === "sqlserver"
        ? `SELECT tp.name, cp.name, tr.name, cr.name
           FROM sys.foreign_key_columns fkc
           JOIN sys.tables tp ON tp.object_id = fkc.parent_object_id
           JOIN sys.schemas sp ON sp.schema_id = tp.schema_id
           JOIN sys.columns cp ON cp.object_id = fkc.parent_object_id AND cp.column_id = fkc.parent_column_id
           JOIN sys.tables tr ON tr.object_id = fkc.referenced_object_id
           JOIN sys.columns cr ON cr.object_id = fkc.referenced_object_id AND cr.column_id = fkc.referenced_column_id
           WHERE sp.name = ${quote(ns)}
           ORDER BY tp.name, cp.name`
        : `SELECT table_name, column_name, referenced_table_name, referenced_column_name
           FROM information_schema.key_column_usage
           WHERE table_schema = ${quote(ns)}
             AND referenced_table_name IS NOT NULL
           ORDER BY 1, 2`;
  return (await rows(sessionId, sql, 5000)).map((r) => ({
    table: String(r[0]),
    column: String(r[1]),
    refTable: String(r[2]),
    refColumn: String(r[3]),
  }));
}
