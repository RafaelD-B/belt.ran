import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ENGINES, DRIVERS, driversByTier } from "./engines";
import { engineCaps, connFamily } from "./enginecaps";

const ALL: string[] = [
  "postgres", "mysql", "sqlite", "sqlserver", "clickhouse", "doris",
  "mongodb", "kafka", "mcp", "redis", "dynamodb",
];

describe("registry de engines", () => {
  it("cobre os 11 engines, cada um com os campos do EngineDef", () => {
    expect(DRIVERS.length).toBe(11);
    expect([...DRIVERS].sort()).toEqual([...ALL].sort());
    for (const d of DRIVERS) {
      const e = ENGINES[d];
      expect(typeof e.label).toBe("string");
      expect(e.label.length).toBeGreaterThan(0);
      expect(typeof e.defaultPort).toBe("number");
      expect(typeof e.scheme).toBe("string");
      expect(e.iconSrc).toBeTruthy();
      expect(Array.isArray(e.columnTypes)).toBe(true);
      expect(Array.isArray(e.categories)).toBe(true);
      expect(e.categories.length).toBeGreaterThan(0);
      expect(typeof e.family).toBe("string");
      for (const k of ["hasPlan", "canInserts", "canCompare", "isSql", "hasTransactions"] as const) {
        expect(typeof e.caps[k]).toBe("boolean");
      }
    }
  });

  it("cada engine tem uma cor-assinatura (accent) hex e única", () => {
    const accents = DRIVERS.map((d) => ENGINES[d].accent);
    for (const a of accents) expect(a).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(new Set(accents).size).toBe(DRIVERS.length); // todas distintas
  });

  it("equivalência dos valores (idênticos ao pré-refactor)", () => {
    // Ordem do seletor
    expect(DRIVERS).toEqual(ALL);

    // Portas
    const ports: Record<string, number> = {
      postgres: 5432, mysql: 3306, sqlite: 0, sqlserver: 1433, clickhouse: 8123,
      doris: 9030, mongodb: 27017, kafka: 9092, mcp: 0, redis: 6379, dynamodb: 0,
    };
    // Labels
    const labels: Record<string, string> = {
      postgres: "PostgreSQL", mysql: "MySQL", sqlite: "SQLite", sqlserver: "SQL Server",
      clickhouse: "ClickHouse", doris: "Apache Doris", mongodb: "MongoDB",
      kafka: "Apache Kafka", mcp: "MCP", redis: "Redis", dynamodb: "DynamoDB",
    };
    // Schemes
    const schemes: Record<string, string> = {
      postgres: "postgresql", mysql: "mysql", sqlite: "sqlite", sqlserver: "sqlserver",
      clickhouse: "clickhouse", doris: "doris", mongodb: "mongodb", kafka: "kafka",
      mcp: "mcp", redis: "redis", dynamodb: "dynamodb",
    };
    // Nº de categorias (triggers saíram do schema: agora são pasta dentro de cada tabela)
    const catCount: Record<string, number> = {
      postgres: 8, mysql: 5, sqlite: 2, sqlserver: 4, clickhouse: 2, doris: 2,
      mongodb: 1, kafka: 1, mcp: 3, redis: 1, dynamodb: 1,
    };
    for (const d of ALL) {
      expect(ENGINES[d as keyof typeof ENGINES].defaultPort).toBe(ports[d]);
      expect(ENGINES[d as keyof typeof ENGINES].label).toBe(labels[d]);
      expect(ENGINES[d as keyof typeof ENGINES].scheme).toBe(schemes[d]);
      expect(ENGINES[d as keyof typeof ENGINES].categories.length).toBe(catCount[d]);
    }

    // Caps (via engineCaps, preservando a lógica antiga)
    const plan = new Set(["postgres", "mysql", "sqlite", "clickhouse", "doris", "sqlserver"]);
    const txn = new Set(["postgres", "mysql", "sqlite", "sqlserver"]);
    const nonRelational = new Set(["mongodb", "kafka", "mcp", "redis", "dynamodb"]);
    const noCompare = new Set(["kafka", "mcp", "redis", "dynamodb"]);
    for (const d of ALL) {
      const c = engineCaps(d as keyof typeof ENGINES);
      expect(c.hasPlan).toBe(plan.has(d));
      expect(c.hasTransactions).toBe(txn.has(d));
      expect(c.canInserts).toBe(!nonRelational.has(d));
      expect(c.isSql).toBe(!nonRelational.has(d));
      expect(c.canCompare).toBe(!noCompare.has(d));
    }

    // Família de reconexão (doris compartilha com mysql)
    expect(connFamily("doris")).toBe("mysql");
    expect(connFamily("mysql")).toBe("mysql");
    expect(connFamily("postgres")).toBe("postgres");
    expect(connFamily("redis")).toBe("redis");

    // columnTypes: amostras
    expect(ENGINES.sqlite.columnTypes).toEqual(["INTEGER", "REAL", "TEXT", "BLOB", "NUMERIC"]);
    expect(ENGINES.postgres.columnTypes).toContain("jsonb");
    for (const d of ["mcp", "redis", "dynamodb"] as const) {
      expect(ENGINES[d].columnTypes).toEqual([]);
    }
  });

  it("sem mapas de descritor espalhados fora do registry", () => {
    const files = [
      "connstring.ts", "catalog.ts", "enginecaps.ts",
      "components/TableDesigner.tsx", "components/ConnectionModal.tsx", "components/Icons.tsx",
    ];
    for (const f of files) {
      const src = readFileSync(resolve(__dirname, f), "utf8");
      expect(src, `${f} não deve ter Record<DriverKind`).not.toContain("Record<DriverKind");
      expect(src, `${f} não deve ter Set<DriverKind`).not.toContain("Set<DriverKind");
    }
  });

  it("níveis: só PostgreSQL, MySQL, SQL Server e ClickHouse são vitrine; o resto é «supported»", () => {
    const { flagship, supported } = driversByTier();
    expect(flagship).toEqual(["postgres", "mysql", "sqlserver", "clickhouse"]); // ordem do registry
    expect(supported).toEqual(["sqlite", "doris", "mongodb", "kafka", "mcp", "redis", "dynamodb"]);
    expect(flagship.length + supported.length).toBe(DRIVERS.length); // todo engine tem nível
    for (const d of DRIVERS) expect(["flagship", "supported"]).toContain(ENGINES[d].tier);
  });

  it("engine de vitrine tem o conjunto completo de recursos SQL de gestão", () => {
    for (const d of driversByTier().flagship) {
      expect(ENGINES[d].caps.isSql).toBe(true);
      expect(ENGINES[d].caps.canInserts).toBe(true);
      expect(ENGINES[d].columnTypes.length).toBeGreaterThan(10); // designer de tabela completo
      expect(ENGINES[d].caps.canCancel).toBe(true);
    }
  });
});
