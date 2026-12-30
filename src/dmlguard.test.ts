import { describe, expect, it } from "vitest";
import { dangerousStatements, isWriteSql } from "./dmlguard";

describe("isWriteSql (base da guarda de produção/somente-leitura)", () => {
  it("detecta escritas e DDL", () => {
    for (const sql of [
      "INSERT INTO t VALUES (1)",
      "update t set a=1 where id=2",
      "DELETE FROM t WHERE id=1",
      "TRUNCATE t",
      "DROP TABLE t",
      "ALTER TABLE t ADD c int",
      "create table t(id int)",
      "GRANT SELECT ON t TO u",
    ]) {
      expect(isWriteSql(sql), sql).toBe(true);
    }
  });

  it("não marca leituras como escrita", () => {
    for (const sql of [
      "SELECT * FROM t",
      "  select 1",
      "WITH x AS (SELECT 1) SELECT * FROM x",
      "EXPLAIN SELECT * FROM t",
      "SHOW TABLES",
    ]) {
      expect(isWriteSql(sql), sql).toBe(false);
    }
  });

  it("detecta escrita em scripts multi-statement", () => {
    expect(isWriteSql("SELECT 1; DELETE FROM t")).toBe(true);
  });

  it("ignora a palavra dentro de string/comentário", () => {
    expect(isWriteSql("SELECT 'delete me' FROM t")).toBe(false);
    expect(isWriteSql("-- drop table t\nSELECT 1")).toBe(false);
  });
});

describe("dangerousStatements (avisos de escrita sem escopo)", () => {
  it("avisa UPDATE/DELETE sem WHERE", () => {
    expect(dangerousStatements("UPDATE t SET a=1")).toHaveLength(1);
    expect(dangerousStatements("DELETE FROM t")).toHaveLength(1);
  });
  it("não avisa quando há WHERE", () => {
    expect(dangerousStatements("UPDATE t SET a=1 WHERE id=2")).toHaveLength(0);
    expect(dangerousStatements("DELETE FROM t WHERE id=1")).toHaveLength(0);
  });
  it("avisa TRUNCATE e DROP", () => {
    expect(dangerousStatements("TRUNCATE t").length).toBeGreaterThan(0);
    expect(dangerousStatements("DROP TABLE t").length).toBeGreaterThan(0);
  });
});
