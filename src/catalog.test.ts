import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let handler: (sql: string) => unknown[][] = () => [];

vi.mock("./api", () => ({
  execute: vi.fn(async (_sid: string, sql: string) => {
    calls.push(sql);
    const rows = handler(sql);
    return { result_sets: [{ columns: [], rows, truncated: false }], elapsed_ms: 1, messages: [], reconnected: false };
  }),
}));

import {
  countRows, getPrimaryKey, grantsSql, listColumns, listDatabases, listForeignKeys, listIndexes, listNamespaces, listTableKeys,
  mcpCapabilities, selectTopQuery,
} from "./catalog";
import type { DriverKind } from "./types";

beforeEach(() => {
  calls.length = 0;
  handler = () => [];
});

describe("selectTopQuery", () => {
  it("PostgreSQL: aspas duplas e LIMIT", () => expect(selectTopQuery("postgres", "public", "t")).toBe('SELECT * FROM "public"."t" LIMIT 1000;'));
  it("MySQL: crases e LIMIT", () => expect(selectTopQuery("mysql", "db", "t")).toBe("SELECT * FROM `db`.`t` LIMIT 1000;"));
  it("SQL Server: TOP em vez de LIMIT", () => {
    const q = selectTopQuery("sqlserver", "dbo", "t");
    expect(q).toContain("TOP 1000");
    expect(q).not.toContain("LIMIT");
  });
  it("ClickHouse usa LIMIT", () => expect(selectTopQuery("clickhouse", "d", "t")).toContain("LIMIT 1000"));
  it("Kafka consome as últimas mensagens", () => expect(selectTopQuery("kafka", "cluster", "pedidos")).toBe("consume pedidos from latest limit 200"));
  it("Redis abre a chave com view", () => expect(selectTopQuery("redis", "chaves", "k")).toBe("view k"));
  it("DynamoDB faz scan", () => expect(selectTopQuery("dynamodb", "tabelas", "t")).toBe("scan t limit 100"));
  it("MongoDB usa a base e find", () => expect(selectTopQuery("mongodb", "loja", "pedidos")).toBe("use loja;\ndb.pedidos.find({})"));
  it("nome com aspas é escapado no PostgreSQL", () => expect(selectTopQuery("postgres", "s", 'a"b')).toContain('"a""b"'));
});

describe("listDatabases", () => {
  it("PostgreSQL consulta pg_database e devolve nomes", async () => {
    handler = () => [["loja"], ["postgres"]];
    expect(await listDatabases("s", "postgres")).toEqual(["loja", "postgres"]);
    expect(calls[0]).toContain("pg_database");
  });
  it("SQL Server consulta sys.databases", async () => {
    handler = () => [["app"], ["master"]];
    expect(await listDatabases("s", "sqlserver")).toEqual(["app", "master"]);
    expect(calls[0]).toContain("sys.databases");
  });
  it.each(["mysql", "sqlite", "clickhouse", "mongodb", "redis"] as DriverKind[])("%s não lista bancos por aqui", async (d) => {
    expect(await listDatabases("s", d)).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe("listNamespaces", () => {
  it("SQLite tem só main", async () => expect(await listNamespaces("s", "sqlite")).toEqual(["main"]));
  it.each([["kafka", "cluster"], ["mcp", "servidor"], ["redis", "chaves"], ["dynamodb", "tabelas"]] as [DriverKind, string][])(
    "%s tem um namespace fixo",
    async (d, ns) => {
      expect(await listNamespaces("s", d)).toEqual([ns]);
      expect(calls).toHaveLength(0);
    },
  );
  it("PostgreSQL lê pg_namespace e esconde toast/temp", async () => {
    handler = () => [["public"], ["pg_catalog"]];
    expect(await listNamespaces("s", "postgres")).toEqual(["public", "pg_catalog"]);
    expect(calls[0]).toContain("pg_namespace");
    expect(calls[0]).toContain("pg\\_toast");
  });
  it("MySQL lê information_schema.schemata", async () => {
    handler = () => [["app"]];
    await listNamespaces("s", "mysql");
    expect(calls[0]).toContain("information_schema.schemata");
  });
  it("SQL Server esconde schemas internos", async () => {
    await listNamespaces("s", "sqlserver");
    expect(calls[0]).toContain("sys.schemas");
    expect(calls[0]).toContain("'INFORMATION_SCHEMA'");
  });
  it("ClickHouse lê system.databases", async () => {
    handler = () => [["default"]];
    expect(await listNamespaces("s", "clickhouse")).toEqual(["default"]);
    expect(calls[0]).toContain("system.databases");
  });
  it("MongoDB usa show dbs", async () => {
    handler = () => [["admin"], ["loja"]];
    expect(await listNamespaces("s", "mongodb")).toEqual(["admin", "loja"]);
    expect(calls[0]).toBe("show dbs");
  });
  it("converte valores para string", async () => {
    handler = () => [[1], [2]];
    expect(await listNamespaces("s", "postgres")).toEqual(["1", "2"]);
  });
});

describe("mcpCapabilities", () => {
  it("só as categorias anunciadas pelo servidor", async () => {
    handler = () => [["capabilities", JSON.stringify({ tools: {} })]];
    expect(await mcpCapabilities("s")).toEqual(["tools"]);
  });
  it("tools + prompts", async () => {
    handler = () => [["capabilities", JSON.stringify({ tools: {}, prompts: {}, logging: {} })]];
    expect(await mcpCapabilities("s")).toEqual(["tools", "prompts"]);
  });
  it("sem linha de capabilities, mostra tudo", async () => expect(await mcpCapabilities("s")).toEqual(["tools", "resources", "prompts"]));
  it("capabilities vazio, mostra tudo", async () => {
    handler = () => [["capabilities", "{}"]];
    expect(await mcpCapabilities("s")).toEqual(["tools", "resources", "prompts"]);
  });
  it("JSON inválido, mostra tudo", async () => {
    handler = () => [["capabilities", "{nao"]];
    expect(await mcpCapabilities("s")).toEqual(["tools", "resources", "prompts"]);
  });
});

describe("listColumns", () => {
  it("SQLite usa PRAGMA table_info e lê nullable de notnull", async () => {
    handler = () => [[0, "id", "INTEGER", 1, null, 1], [1, "nome", "TEXT", 0, null, 0]];
    const cols = await listColumns("s", "sqlite", "main", "t");
    expect(calls[0]).toBe('PRAGMA table_info("t")');
    expect(cols).toEqual([
      { name: "id", dataType: "INTEGER", nullable: false },
      { name: "nome", dataType: "TEXT", nullable: true },
    ]);
  });
  it("SQLite escapa aspas no nome da tabela", async () => {
    await listColumns("s", "sqlite", "main", 'a"b');
    expect(calls[0]).toBe('PRAGMA table_info("a""b")');
  });
  it("PostgreSQL usa pg_attribute e YES/NO", async () => {
    handler = () => [["id", "integer", "NO"], ["nome", "text", "YES"]];
    const cols = await listColumns("s", "postgres", "public", "t");
    expect(calls[0]).toContain("pg_attribute");
    expect(calls[0]).toContain("'public'");
    expect(cols.map((c) => c.nullable)).toEqual([false, true]);
  });
  it("MySQL usa information_schema.columns", async () => {
    handler = () => [["id", "int", "NO"]];
    await listColumns("s", "mysql", "db", "t");
    expect(calls[0]).toContain("information_schema.columns");
    expect(calls[0]).toContain("column_type");
  });
  it("SQL Server usa INFORMATION_SCHEMA.COLUMNS", async () => {
    await listColumns("s", "sqlserver", "dbo", "t");
    expect(calls[0]).toContain("INFORMATION_SCHEMA.COLUMNS");
  });
  it("ClickHouse: Nullable(...) é anulável", async () => {
    handler = () => [["a", "Nullable(Int32)"], ["b", "Int32"]];
    expect((await listColumns("s", "clickhouse", "d", "t")).map((c) => c.nullable)).toEqual([true, false]);
  });
  it("Kafka não tem colunas", async () => {
    expect(await listColumns("s", "kafka", "cluster", "t")).toEqual([]);
    expect(calls).toHaveLength(0);
  });
  it("aspas simples no nome entram escapadas no SQL", async () => {
    await listColumns("s", "postgres", "p", "o'neil");
    expect(calls[0]).toContain("'o''neil'");
  });
});

describe("getPrimaryKey", () => {
  it("SQLite: colunas com pk ≠ 0", async () => {
    handler = () => [[0, "id", "INTEGER", 1, null, 1], [1, "nome", "TEXT", 0, null, 0]];
    expect(await getPrimaryKey("s", "sqlite", "main", "t")).toEqual(["id"]);
  });
  it("MongoDB: _id", async () => expect(await getPrimaryKey("s", "mongodb", "d", "c")).toEqual(["_id"]));
  it.each(["clickhouse", "doris", "kafka"] as DriverKind[])("%s não tem PK editável", async (d) => {
    expect(await getPrimaryKey("s", d, "n", "t")).toEqual([]);
    expect(calls).toHaveLength(0);
  });
  it("PostgreSQL consulta pg_index/indisprimary", async () => {
    handler = () => [["a"], ["b"]];
    expect(await getPrimaryKey("s", "postgres", "public", "t")).toEqual(["a", "b"]);
    expect(calls[0]).toContain("indisprimary");
  });
  it("MySQL consulta key_column_usage com constraint PRIMARY", async () => {
    await getPrimaryKey("s", "mysql", "db", "t");
    expect(calls[0]).toContain("constraint_name = 'PRIMARY'");
  });
  it("SQL Server usa TABLE_CONSTRAINTS", async () => {
    await getPrimaryKey("s", "sqlserver", "dbo", "t");
    expect(calls[0]).toContain("PRIMARY KEY");
  });
});

describe("countRows", () => {
  it("monta COUNT(*) com o nome qualificado", async () => {
    handler = () => [["42"]];
    expect(await countRows("s", "postgres", "public", "t")).toBe(42);
    expect(calls[0]).toBe('SELECT COUNT(*) FROM "public"."t"');
  });
  it("sem linhas devolve 0", async () => expect(await countRows("s", "mysql", "d", "t")).toBe(0));
});

describe("listIndexes", () => {
  it("SQLite: lista e detalha as colunas (unique)", async () => {
    handler = (sql) => (sql.startsWith("PRAGMA index_list") ? [[0, "ix_a", 1, "c", 0]] : [[0, 0, "a"], [1, 1, "b"]]);
    expect(await listIndexes("s", "sqlite", "main", "t")).toEqual([{ name: "ix_a", detail: "unique (a, b)" }]);
  });
  it.each(["clickhouse", "doris", "kafka"] as DriverKind[])("%s não tem índices", async (d) => {
    expect(await listIndexes("s", d, "n", "t")).toEqual([]);
  });
  it("PostgreSQL abrevia a definição depois do USING", async () => {
    handler = () => [["ix", "CREATE UNIQUE INDEX ix ON public.t USING btree (a)"]];
    expect(await listIndexes("s", "postgres", "public", "t")).toEqual([{ name: "ix", detail: "btree (a)" }]);
  });
  it("MySQL usa information_schema.statistics", async () => {
    handler = () => [["PRIMARY", "unique (id)"]];
    expect(await listIndexes("s", "mysql", "db", "t")).toEqual([{ name: "PRIMARY", detail: "unique (id)" }]);
    expect(calls[0]).toContain("information_schema.statistics");
  });
  it("SQL Server usa sys.indexes", async () => {
    handler = () => [["ix", "(a)"]];
    expect(await listIndexes("s", "sqlserver", "dbo", "t")).toEqual([{ name: "ix", detail: "(a)" }]);
    expect(calls[0]).toContain("sys.indexes");
  });
  it("MongoDB usa getIndexes", async () => {
    handler = () => [["_id_", "{_id:1}"], ["x", null]];
    const r = await listIndexes("s", "mongodb", "loja", "c");
    expect(calls[0]).toBe("use loja;\ndb.c.getIndexes()");
    expect(r[1].detail).toBe("");
  });
});

describe("listTableKeys", () => {
  it("SQLite: PK composta em ordem e FKs", async () => {
    handler = (sql) =>
      sql.startsWith("PRAGMA table_info") ? [[0, "b", "", 0, null, 2], [1, "a", "", 0, null, 1], [2, "c", "", 0, null, 0]] : [[0, 0, "pai", "a", "id"]];
    expect(await listTableKeys("s", "sqlite", "main", "t")).toEqual([
      { name: "PRIMARY KEY", detail: "(a, b)" },
      { name: "FK a", detail: "→ pai(id)" },
    ]);
  });
  it.each(["clickhouse", "doris", "mongodb", "kafka"] as DriverKind[])("%s não tem constraints", async (d) => {
    expect(await listTableKeys("s", d, "n", "t")).toEqual([]);
  });
  it("PostgreSQL usa pg_get_constraintdef com regclass entre aspas", async () => {
    handler = () => [["pk", "PRIMARY KEY (id)"]];
    expect(await listTableKeys("s", "postgres", "public", "t")).toEqual([{ name: "pk", detail: "PRIMARY KEY (id)" }]);
    expect(calls[0]).toContain("'\"public\".\"t\"'::regclass");
  });
  it("SQL Server usa TABLE_CONSTRAINTS", async () => {
    handler = () => [["pk", "PRIMARY KEY"]];
    expect(await listTableKeys("s", "sqlserver", "dbo", "t")).toEqual([{ name: "pk", detail: "PRIMARY KEY" }]);
  });
  it("MySQL junta a tabela referenciada", async () => {
    handler = () => [["fk", "FOREIGN KEY → pai"]];
    expect((await listTableKeys("s", "mysql", "db", "t"))[0].detail).toBe("FOREIGN KEY → pai");
    expect(calls[0]).toContain("referenced_table_name");
  });
});

describe("listForeignKeys", () => {
  it("SQLite percorre as tabelas e lê foreign_key_list", async () => {
    handler = (sql) => (sql.includes("sqlite_master") ? [["filho"], ["pai"]] : sql.includes('"filho"') ? [[0, 0, "pai", "pai_id", "id"]] : []);
    expect(await listForeignKeys("s", "sqlite", "main")).toEqual([{ table: "filho", column: "pai_id", refTable: "pai", refColumn: "id" }]);
  });
  it.each(["clickhouse", "doris", "mongodb", "kafka"] as DriverKind[])("%s não tem FKs", async (d) => {
    expect(await listForeignKeys("s", d, "n")).toEqual([]);
  });
  it("PostgreSQL mapeia as 4 colunas para a aresta", async () => {
    handler = () => [["filho", "pai_id", "pai", "id"]];
    expect(await listForeignKeys("s", "postgres", "public")).toEqual([{ table: "filho", column: "pai_id", refTable: "pai", refColumn: "id" }]);
    expect(calls[0]).toContain("FOREIGN KEY");
  });
  it("SQL Server usa sys.foreign_key_columns", async () => {
    await listForeignKeys("s", "sqlserver", "dbo");
    expect(calls[0]).toContain("sys.foreign_key_columns");
  });
  it("MySQL usa key_column_usage", async () => {
    await listForeignKeys("s", "mysql", "db");
    expect(calls[0]).toContain("referenced_table_name IS NOT NULL");
  });
});

describe("grantsSql", () => {
  const u = { name: "ana", detail: "", raw: [] as (string | null)[] };
  it("MySQL: usuário@host", () => expect(grantsSql("mysql", { ...u, host: "10.0.0.1" })).toBe("SHOW GRANTS FOR 'ana'@'10.0.0.1';"));
  it("MySQL: host padrão %", () => expect(grantsSql("mysql", u)).toBe("SHOW GRANTS FOR 'ana'@'%';"));
  it("Doris usa o mesmo formato do MySQL", () => expect(grantsSql("doris", u)).toBe("SHOW GRANTS FOR 'ana'@'%';"));
  it("MySQL escapa aspas no nome e no host", () => expect(grantsSql("mysql", { ...u, name: "o'n", host: "h'x" })).toBe("SHOW GRANTS FOR 'o''n'@'h''x';"));
  it("ClickHouse: identificador com crases", () => expect(grantsSql("clickhouse", u)).toBe("SHOW GRANTS FOR `ana`;"));
  it("ClickHouse escapa crase interna", () => expect(grantsSql("clickhouse", { ...u, name: "a`b" })).toBe("SHOW GRANTS FOR `a``b`;"));
  it("PostgreSQL consulta privilégios de tabela e papéis", () => {
    const s = grantsSql("postgres", u);
    expect(s).toContain("role_table_grants");
    expect(s).toContain("pg_auth_members");
    expect(s).toContain("grantee = 'ana'");
  });
  it("PostgreSQL escapa aspas no nome", () => expect(grantsSql("postgres", { ...u, name: "o'n" })).toContain("grantee = 'o''n'"));
  it("SQL Server consulta database_permissions", () => {
    const s = grantsSql("sqlserver", u);
    expect(s).toContain("sys.database_permissions");
    expect(s).toContain("DATABASE_PRINCIPAL_ID('ana')");
  });
});

describe("triggers por tabela", () => {
  it("engines com pasta Triggers na tabela não têm mais a categoria solta no schema", async () => {
    const { ENGINES } = await import("./engines");
    const { TABLE_TRIGGER_ENGINES } = await import("./catalog");
    for (const d of TABLE_TRIGGER_ENGINES) {
      expect(ENGINES[d].categories.some((c) => c.key === "triggers"), d).toBe(false);
    }
  });
});
