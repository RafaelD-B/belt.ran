import { describe, expect, it } from "vitest";
import type { DriverKind } from "./types";
import { newUserTemplate } from "./usertemplates";

const ALL: DriverKind[] = [
  "postgres",
  "mysql",
  "sqlserver",
  "sqlite",
  "clickhouse",
  "doris",
  "mongodb",
  "kafka",
];

describe("newUserTemplate — cada engine cria acesso do seu jeito", () => {
  it("todas as engines retornam um template não-vazio", () => {
    for (const d of ALL) {
      expect(newUserTemplate(d), d).toBeTruthy();
    }
  });

  it("SQL Server usa CREATE LOGIN + CREATE USER FOR LOGIN (não sintaxe MySQL)", () => {
    const t = newUserTemplate("sqlserver");
    expect(t).toContain("CREATE LOGIN");
    expect(t).toContain("FOR LOGIN");
    expect(t).not.toContain("FLUSH PRIVILEGES");
    expect(t).not.toContain("@'%'");
  });

  it("ClickHouse usa IDENTIFIED WITH sha256_password", () => {
    expect(newUserTemplate("clickhouse")).toContain("sha256_password");
  });

  it("Doris usa privilégios _PRIV no catálogo internal", () => {
    const t = newUserTemplate("doris");
    expect(t).toContain("SELECT_PRIV");
    expect(t).toContain("internal.");
  });

  it("MongoDB usa db.createUser com roles (mongosh, não SQL)", () => {
    const t = newUserTemplate("mongodb");
    expect(t).toContain("db.createUser");
    expect(t).toContain("readWrite");
    expect(t).not.toContain("CREATE USER");
  });

  it("Kafka NÃO gera SQL: explica principals/ACLs via CLI do broker", () => {
    const t = newUserTemplate("kafka");
    expect(t).not.toContain("CREATE USER");
    expect(t).not.toContain("CREATE ROLE");
    expect(t).toContain("ACL");
    expect(t).toMatch(/rpk|kafka-acls|kafka-configs/);
    // é um guia comentado (# …), não um script executável
    expect(t.trimStart().startsWith("#")).toBe(true);
  });

  it("Postgres e MySQL mantêm seus dialetos", () => {
    expect(newUserTemplate("postgres")).toContain("CREATE ROLE");
    expect(newUserTemplate("mysql")).toContain("FLUSH PRIVILEGES");
  });
});
