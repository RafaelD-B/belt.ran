// Registry por engine: um único lugar reunindo os DESCRITORES de cada driver
// (label, porta, scheme, ícone, tipos de coluna, categorias do explorer, caps e
// campos do formulário de conexão). Adicionar um engine = adicionar uma entrada aqui
// (+ o driver Rust, inerente). Specs comportamentais pesados (monitor SQL, comandos
// de sessão) seguem nos seus módulos por coesão. Ver CLAUDE.md.
//
// Tipos de facet vêm por type-import (erasados em runtime) para não criar ciclo com
// os módulos que passam a ler deste registry.

import type { DriverKind } from "./types";
import type { CategoryDef } from "./catalog";
import type { MessageKey } from "./i18n";
import type { EngineCaps } from "./enginecaps";

import pgIcon from "./assets/engines/postgres.svg";
import myIcon from "./assets/engines/mysql.svg";
import sqliteIcon from "./assets/engines/sqlite.svg";
import mssqlIcon from "./assets/engines/sqlserver.svg";
import chIcon from "./assets/engines/clickhouse.svg";
import dorisIcon from "./assets/engines/doris.svg";
import mongoIcon from "./assets/engines/mongodb.svg";
import kafkaIcon from "./assets/engines/kafka.svg";
import mcpIcon from "./assets/engines/mcp.svg";
import redisIcon from "./assets/engines/redis.svg";
import dynamoIcon from "./assets/engines/dynamodb.svg";
// Variantes do tema claro: os ícones neon (glow + gradiente pastel) somem no branco; estas têm as
// cores escurecidas, sem glow e traço mais grosso (gerados a partir dos originais).
import pgIconLight from "./assets/engines/light/postgres.svg";
import myIconLight from "./assets/engines/light/mysql.svg";
import sqliteIconLight from "./assets/engines/light/sqlite.svg";
import mssqlIconLight from "./assets/engines/light/sqlserver.svg";
import chIconLight from "./assets/engines/light/clickhouse.svg";
import dorisIconLight from "./assets/engines/light/doris.svg";
import mongoIconLight from "./assets/engines/light/mongodb.svg";
import kafkaIconLight from "./assets/engines/light/kafka.svg";
import mcpIconLight from "./assets/engines/light/mcp.svg";
import redisIconLight from "./assets/engines/light/redis.svg";
import dynamoIconLight from "./assets/engines/light/dynamodb.svg";

/** Campo extra do formulário de conexão (específico de um engine). */
export interface ExtraField {
  key: string;
  label: MessageKey;
  /** `checkbox` grava "true" quando marcado (e remove a chave quando desmarcado). */
  kind: "select" | "text" | "password" | "textarea" | "checkbox";
  options?: string[];
  /** Exemplo técnico (não traduzido): "npx", "us-east-1". */
  placeholder?: string;
  hint?: MessageKey;
  /** Só aparece quando options["mode"] casa (ex.: campos só do stdio/http). */
  when?: (opts: Record<string, string>) => boolean;
}

/** Forma dos campos do formulário de conexão por engine. */
export interface FieldSpec {
  hostLabel: MessageKey;
  hostPlaceholder?: string;
  showHost: boolean;
  showDatabase: boolean;
  databaseLabel: MessageKey;
  databasePlaceholder?: string;
  userLabel: MessageKey;
  passwordLabel: MessageKey;
  showUserPass: boolean;
  showTls: boolean;
  showSsh: boolean;
  extras: ExtraField[];
}

const BASE_FIELDS: FieldSpec = {
  hostLabel: "conn.field.host",
  showHost: true,
  showDatabase: true,
  databaseLabel: "conn.field.database",
  userLabel: "conn.field.user",
  passwordLabel: "conn.field.password",
  showUserPass: true,
  showTls: true,
  showSsh: true,
  extras: [],
};

/** Forma efetiva do formulário de conexão de um engine (BASE + `fieldSpec`). */
export function fieldSpecFor(driver: DriverKind): FieldSpec {
  return { ...BASE_FIELDS, ...(ENGINES[driver].fieldSpec ?? {}) };
}

// Níveis de isolamento por engine (o 1º = não definir; usa o padrão do servidor).
// Sentinela interna (nunca gravada no perfil); a UI mostra conn.isolation.serverDefault.
export const ISO_PADRAO = "__server_default__";
const isolationExtra = (levels: string[]): ExtraField => ({
  key: "isolation",
  label: "conn.field.isolation",
  kind: "select",
  options: [ISO_PADRAO, ...levels],
  hint: "conn.hint.isolation",
});

/**
 * Nível do engine. **flagship**: onde o belt.ran concentra polimento, paridade com os clientes
 * de referência e testes (PostgreSQL, MySQL, SQL Server, ClickHouse). **supported**: conectar,
 * navegar, consultar e cancelar funcionam, mas as ferramentas avançadas podem ser mais enxutas e
 * não há promessa de paridade. Um engine novo entra como "supported" por padrão.
 */
export type EngineTier = "flagship" | "supported";

/** Descritor completo de um engine. */
export interface EngineDef {
  label: string;
  /** Vitrine (foco de polimento/paridade) ou apenas suportado — ver EngineTier. */
  tier: EngineTier;
  defaultPort: number;
  /** Esquema da connection string (postgresql://, mysql://, …). */
  scheme: string;
  iconSrc: string;
  /** Sigla de 2 letras do rodapé e dos modais (PG, MY, MG…). */
  badge: string;
  /** Mesmo ícone para o tema claro (ver `assets/engines/light/`). */
  iconSrcLight: string;
  /** Cor-assinatura do engine (diferencia engines na aba/explorer/switcher).
   *  A cor da conexão definida pelo usuário tem prioridade sobre esta. */
  accent: string;
  /** Tipos oferecidos no designer de tabela (vazio = sem designer). */
  columnTypes: string[];
  /** Categorias do explorer de objetos. */
  categories: CategoryDef[];
  caps: EngineCaps;
  /** Família de compatibilidade de reconexão (mysql/doris compartilham). */
  family: string;
  /** Campos próprios do formulário de conexão (merge sobre o BASE). */
  fieldSpec?: Partial<FieldSpec>;
  /** Engine oculto do seletor de conexões (experimental). Conexões já criadas
   *  continuam funcionando; só não aparece para criar novas. */
  hidden?: boolean;
}

const cat = (key: CategoryDef["key"], label: MessageKey, icon: string, look?: CategoryDef["look"]): CategoryDef =>
  look ? { key, label, icon, look } : { key, label, icon };

// A ORDEM deste objeto é a ordem do seletor de conexões (preservada).
export const ENGINES: Record<DriverKind, EngineDef> = {
  postgres: {
    accent: "#4E86C7",
    tier: "flagship",
    label: "PostgreSQL",
    defaultPort: 5432,
    scheme: "postgresql",
    iconSrc: pgIcon,
    badge: "PG",
    iconSrcLight: pgIconLight,
    columnTypes: [
      "integer", "bigint", "smallint", "numeric", "double precision", "boolean",
      "text", "varchar", "char", "date", "timestamp", "timestamptz", "time",
      "uuid", "jsonb", "bytea",
    ],
    categories: [
      cat("tables", "explorer.cat.tables", "▦"),
      cat("views", "explorer.cat.views", "▤"),
      cat("matviews", "explorer.cat.matviews", "▥"),
      cat("foreign_tables", "explorer.cat.foreignTables", "▧"),
      cat("functions", "explorer.cat.functions", "ƒ"),
      cat("procedures", "explorer.cat.procedures", "⚙"),
      cat("sequences", "explorer.cat.sequences", "№"),
      cat("types", "explorer.cat.types", "Ͳ"),
    ],
    caps: { hasPlan: true, canInserts: true, canCompare: true, isSql: true, hasTransactions: true, canCancel: true },
    family: "postgres",
    fieldSpec: {
      extras: [
        isolationExtra(["READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"]),
        // Modo DBA: a Topologia lê o cluster inteiro pela API REST do Patroni (GET /cluster).
        { key: "patroniUrl", label: "conn.field.patroniUrl", kind: "text", placeholder: "http://pg1:8008", hint: "conn.hint.patroniUrl" },
      ],
    },
  },
  mysql: {
    accent: "#E8A33D",
    tier: "flagship",
    label: "MySQL",
    defaultPort: 3306,
    scheme: "mysql",
    iconSrc: myIcon,
    badge: "MY",
    iconSrcLight: myIconLight,
    columnTypes: [
      "int", "bigint", "smallint", "decimal", "double", "tinyint(1)",
      "text", "varchar", "char", "date", "datetime", "timestamp", "time",
      "char(36)", "json", "blob",
    ],
    categories: [
      cat("tables", "explorer.cat.tables", "▦"),
      cat("views", "explorer.cat.views", "▤"),
      cat("procedures", "explorer.cat.procedures", "⚙"),
      cat("functions", "explorer.cat.functions", "ƒ"),
      cat("events", "explorer.cat.events", "⏱"),
    ],
    caps: { hasPlan: true, canInserts: true, canCompare: true, isSql: true, hasTransactions: true, canCancel: true },
    family: "mysql",
    fieldSpec: {
      extras: [
        isolationExtra(["READ UNCOMMITTED", "READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"]),
        // Servidor antigo que pede `mysql_old_password` (MySQL ≤ 5.6 com old_passwords).
        { key: "legacyAuth", label: "conn.field.legacyAuth", kind: "checkbox", hint: "conn.hint.legacyAuth" },
      ],
    },
  },
  sqlite: {
    accent: "#38BDB4",
    tier: "supported",
    label: "SQLite",
    defaultPort: 0,
    scheme: "sqlite",
    iconSrc: sqliteIcon,
    badge: "SQ",
    iconSrcLight: sqliteIconLight,
    columnTypes: ["INTEGER", "REAL", "TEXT", "BLOB", "NUMERIC"],
    categories: [
      cat("tables", "explorer.cat.tables", "▦"),
      cat("views", "explorer.cat.views", "▤"),
    ],
    caps: { hasPlan: true, canInserts: true, canCompare: true, isSql: true, hasTransactions: true, canCancel: true },
    family: "sqlite",
  },
  sqlserver: {
    accent: "#D64550",
    tier: "flagship",
    label: "SQL Server",
    defaultPort: 1433,
    scheme: "sqlserver",
    iconSrc: mssqlIcon,
    badge: "MS",
    iconSrcLight: mssqlIconLight,
    columnTypes: [
      "int", "bigint", "smallint", "tinyint", "decimal", "float", "bit",
      "nvarchar", "varchar", "char", "date", "datetime2", "datetime", "time",
      "uniqueidentifier", "nvarchar(max)", "varbinary(max)",
    ],
    categories: [
      cat("tables", "explorer.cat.tables", "▦"),
      cat("views", "explorer.cat.views", "▤"),
      cat("procedures", "explorer.cat.procedures", "⚙"),
      cat("functions", "explorer.cat.functions", "ƒ"),
    ],
    caps: { hasPlan: true, canInserts: true, canCompare: true, isSql: true, hasTransactions: true, canCancel: true },
    family: "sqlserver",
    fieldSpec: {
      extras: [
        isolationExtra(["READ UNCOMMITTED", "READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE", "SNAPSHOT"]),
      ],
    },
  },
  clickhouse: {
    accent: "#EAB308",
    tier: "flagship",
    label: "ClickHouse",
    defaultPort: 8123,
    scheme: "clickhouse",
    iconSrc: chIcon,
    badge: "CH",
    iconSrcLight: chIconLight,
    columnTypes: [
      "Int32", "Int64", "UInt32", "UInt64", "Float32", "Float64", "Decimal",
      "String", "FixedString", "Date", "DateTime", "DateTime64", "Bool",
      "UUID", "Enum8", "Array(String)",
    ],
    categories: [
      cat("tables", "explorer.cat.tables", "▦"),
      cat("views", "explorer.cat.views", "▤"),
    ],
    caps: { hasPlan: true, canInserts: true, canCompare: true, isSql: true, hasTransactions: false, canCancel: true },
    family: "clickhouse",
    fieldSpec: { databaseLabel: "conn.field.databaseDefault" },
  },
  doris: {
    accent: "#5B6EE1",
    tier: "supported",
    label: "Apache Doris",
    defaultPort: 9030,
    scheme: "doris",
    iconSrc: dorisIcon,
    badge: "DO",
    iconSrcLight: dorisIconLight,
    columnTypes: [
      "tinyint", "smallint", "int", "bigint", "largeint", "float", "double",
      "decimal", "boolean", "char", "varchar", "string", "date", "datetime",
      "json", "array<string>", "map<string,string>",
    ],
    categories: [
      cat("tables", "explorer.cat.tables", "▦"),
      cat("views", "explorer.cat.views", "▤"),
    ],
    caps: { hasPlan: true, canInserts: true, canCompare: true, isSql: true, hasTransactions: false, canCancel: true },
    family: "mysql",
  },
  mongodb: {
    accent: "#4CAF50",
    tier: "supported",
    label: "MongoDB",
    defaultPort: 27017,
    scheme: "mongodb",
    iconSrc: mongoIcon,
    badge: "MG",
    iconSrcLight: mongoIconLight,
    columnTypes: [
      "string", "int", "long", "double", "decimal", "bool", "date",
      "objectId", "array", "object", "null",
    ],
    categories: [cat("tables", "explorer.cat.collections", "▦", "collection")],
    caps: { hasPlan: false, canInserts: false, canCompare: true, isSql: false, hasTransactions: false, canCancel: true },
    family: "mongodb",
    fieldSpec: {
      databaseLabel: "conn.field.databaseDefault",
      extras: [
        { key: "authSource", label: "conn.field.authSource", kind: "text", placeholder: "admin", hint: "conn.hint.authSource" },
        { key: "srv", label: "conn.field.srv", kind: "checkbox", hint: "conn.hint.srv" },
      ],
    },
  },
  kafka: {
    accent: "#8892A6",
    tier: "supported",
    label: "Apache Kafka",
    defaultPort: 9092,
    scheme: "kafka",
    iconSrc: kafkaIcon,
    badge: "KF",
    iconSrcLight: kafkaIconLight,
    columnTypes: ["string", "bytes", "json"],
    categories: [cat("tables", "explorer.cat.topics", "▦", "topic")],
    caps: { hasPlan: false, canInserts: false, canCompare: false, isSql: false, hasTransactions: false, canCancel: true },
    family: "kafka",
    fieldSpec: {
      hostLabel: "conn.field.bootstrap",
      hostPlaceholder: "broker1:9092,broker2:9092",
      showDatabase: false,
      userLabel: "conn.field.saslUser",
      passwordLabel: "conn.field.saslPassword",
      showTls: true,
      showSsh: false,
      extras: [
        { key: "security", label: "conn.field.security", kind: "select", options: ["PLAINTEXT", "SASL_PLAINTEXT", "SASL_SSL"], hint: "conn.hint.security" },
        { key: "saslMechanism", label: "conn.field.saslMechanism", kind: "select", options: ["PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"] },
        { key: "schemaRegistryUrl", label: "conn.field.schemaRegistryUrl", kind: "text", placeholder: "http://localhost:8081", hint: "conn.hint.schemaRegistryUrl" },
        { key: "schemaRegistryUser", label: "conn.field.schemaRegistryUser", kind: "text", placeholder: "API key (Confluent Cloud)", hint: "conn.hint.schemaRegistryUser" },
        { key: "schemaRegistryPassword", label: "conn.field.schemaRegistryPassword", kind: "password", placeholder: "API secret", hint: "conn.hint.schemaRegistryPassword" },
      ],
    },
  },
  mcp: {
    accent: "#E06C9F",
    tier: "supported",
    label: "MCP",
    defaultPort: 0,
    scheme: "mcp",
    iconSrc: mcpIcon,
    badge: "MC",
    iconSrcLight: mcpIconLight,
    columnTypes: [],
    categories: [
      cat("tools", "explorer.cat.tools", "⚙"),
      cat("resources", "explorer.cat.resources", "▤"),
      cat("prompts", "explorer.cat.prompts", "✎"),
    ],
    caps: { hasPlan: false, canInserts: false, canCompare: false, isSql: false, hasTransactions: false, canCancel: true },
    family: "mcp",
    fieldSpec: {
      showHost: false,
      showDatabase: false,
      showUserPass: false,
      showTls: false,
      showSsh: false,
      extras: [
        { key: "mode", label: "conn.field.transport", kind: "select", options: ["stdio", "http"], hint: "conn.hint.transport" },
        { key: "command", label: "conn.field.command", kind: "text", placeholder: "npx", hint: "conn.hint.command", when: (o) => (o.mode ?? "stdio") === "stdio" },
        { key: "args", label: "conn.field.args", kind: "textarea", placeholder: "-y\n@modelcontextprotocol/server-filesystem\n/Users/you/docs", when: (o) => (o.mode ?? "stdio") === "stdio" },
        { key: "env", label: "conn.field.env", kind: "textarea", placeholder: "API_TOKEN=…", when: (o) => (o.mode ?? "stdio") === "stdio" },
        { key: "url", label: "conn.field.url", kind: "text", placeholder: "https://mcp.example.com/mcp", when: (o) => o.mode === "http" },
        { key: "headers", label: "conn.field.headers", kind: "textarea", placeholder: "Authorization: Bearer …", when: (o) => o.mode === "http" },
      ],
    },
  },
  redis: {
    accent: "#E1533A",
    tier: "supported",
    label: "Redis",
    defaultPort: 6379,
    scheme: "redis",
    iconSrc: redisIcon,
    badge: "RD",
    iconSrcLight: redisIconLight,
    columnTypes: [],
    categories: [cat("tables", "explorer.cat.keys", "▦", "kv")],
    caps: { hasPlan: false, canInserts: false, canCompare: false, isSql: false, hasTransactions: false, canCancel: true },
    family: "redis",
    fieldSpec: {
      databaseLabel: "conn.field.redisDb",
      databasePlaceholder: "0",
      userLabel: "conn.field.aclUser",
    },
  },
  dynamodb: {
    accent: "#9B59B6",
    tier: "supported",
    label: "DynamoDB",
    defaultPort: 0,
    scheme: "dynamodb",
    iconSrc: dynamoIcon,
    badge: "DY",
    iconSrcLight: dynamoIconLight,
    columnTypes: [],
    categories: [cat("tables", "explorer.cat.tables", "▦")],
    caps: { hasPlan: false, canInserts: false, canCompare: false, isSql: false, hasTransactions: false, canCancel: true },
    family: "dynamodb",
    fieldSpec: {
      showHost: false,
      showDatabase: false,
      showTls: false,
      showSsh: false,
      userLabel: "conn.field.accessKeyId",
      passwordLabel: "conn.field.secretAccessKey",
      extras: [
        { key: "region", label: "conn.field.region", kind: "text", placeholder: "us-east-1", hint: "conn.hint.region" },
        { key: "endpoint", label: "conn.field.endpoint", kind: "text", placeholder: "https://dynamodb.us-east-1.amazonaws.com", hint: "conn.hint.endpoint" },
        { key: "sessionToken", label: "conn.field.sessionToken", kind: "text", placeholder: "STS session token" },
      ],
    },
  },
};

/** Lista ordenada de engines (ordem do seletor de conexões). */
export const DRIVERS = Object.keys(ENGINES) as DriverKind[];

/** Engines por nível, cada grupo na ordem do registry (a ordem do seletor). */
export function driversByTier(): Record<EngineTier, DriverKind[]> {
  return {
    flagship: DRIVERS.filter((d) => ENGINES[d].tier === "flagship"),
    supported: DRIVERS.filter((d) => ENGINES[d].tier === "supported"),
  };
}
