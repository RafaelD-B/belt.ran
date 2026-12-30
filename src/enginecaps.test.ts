import { describe, expect, it } from "vitest";
import { engineCaps, sameFamily } from "./enginecaps";

describe("sameFamily (filtro de reconexão)", () => {
  it("MySQL e Doris são a mesma família", () => {
    expect(sameFamily("mysql", "doris")).toBe(true);
    expect(sameFamily("doris", "mysql")).toBe(true);
  });
  it("paradigmas diferentes não são compatíveis", () => {
    expect(sameFamily("kafka", "sqlserver")).toBe(false);
    expect(sameFamily("kafka", "mysql")).toBe(false);
    expect(sameFamily("mongodb", "postgres")).toBe(false);
    expect(sameFamily("postgres", "mysql")).toBe(false);
  });
  it("mesmo driver é compatível", () => {
    expect(sameFamily("postgres", "postgres")).toBe(true);
    expect(sameFamily("kafka", "kafka")).toBe(true);
  });
});

describe("engineCaps", () => {
  it("SQL relacional: plano + inserts + comparar", () => {
    for (const d of ["postgres", "mysql", "sqlite", "doris", "clickhouse"] as const) {
      const c = engineCaps(d);
      expect(c.hasPlan, d).toBe(true);
      expect(c.canInserts, d).toBe(true);
      expect(c.canCompare, d).toBe(true);
    }
  });

  it("SQL Server: tem plano (showplan XML) e é relacional", () => {
    const c = engineCaps("sqlserver");
    expect(c.hasPlan).toBe(true);
    expect(c.canInserts).toBe(true);
  });

  it("MongoDB: sem plano, sem INSERTs SQL, comparável", () => {
    const c = engineCaps("mongodb");
    expect(c.hasPlan).toBe(false);
    expect(c.canInserts).toBe(false);
    expect(c.canCompare).toBe(true);
  });

  it("Kafka: nada de plano/inserts/comparar/SQL/transação", () => {
    const c = engineCaps("kafka");
    expect(c.hasPlan).toBe(false);
    expect(c.canInserts).toBe(false);
    expect(c.canCompare).toBe(false);
    expect(c.isSql).toBe(false);
    expect(c.hasTransactions).toBe(false);
  });

  it("Mongo não é SQL nem tem transação (no belt.ran); ClickHouse/Doris SQL sem transação", () => {
    expect(engineCaps("mongodb").isSql).toBe(false);
    expect(engineCaps("mongodb").hasTransactions).toBe(false);
    expect(engineCaps("clickhouse").isSql).toBe(true);
    expect(engineCaps("clickhouse").hasTransactions).toBe(false);
    expect(engineCaps("doris").hasTransactions).toBe(false);
    expect(engineCaps("postgres").hasTransactions).toBe(true);
  });

  it("canCancel: todos os 11 engines cancelam de verdade (F1 completo)", () => {
    // Cancelamento real em cada engine: pg_cancel, KILL QUERY, SPID, query_id,
    // interrupt (SQLite), Redis (CLIENT UNBLOCK/KILL), MongoDB (killOp via
    // $currentOp pelo comment) e DynamoDB/MCP/Kafka (abortam o request in-flight).
    for (const d of [
      "postgres", "mysql", "doris", "sqlserver", "clickhouse", "sqlite",
      "redis", "dynamodb", "mcp", "mongodb", "kafka",
    ] as const) {
      expect(engineCaps(d).canCancel, d).toBe(true);
    }
  });
});
