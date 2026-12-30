import { describe, it, expect } from "vitest";
import { profileColumnQueries } from "./profile";

describe("profileColumnQueries", () => {
  it("postgres: aspas duplas + LIMIT", () => {
    const q = profileColumnQueries("postgres", "public", "pedidos", "status");
    expect(q.stats).toContain('COUNT(DISTINCT "status")');
    expect(q.stats).toContain('FROM "public"."pedidos"');
    expect(q.top).toContain("ORDER BY freq DESC LIMIT 12");
  });

  it("sqlserver: colchetes + TOP", () => {
    const q = profileColumnQueries("sqlserver", "dbo", "Orders", "Status");
    expect(q.stats).toContain("COUNT(DISTINCT [Status])");
    expect(q.stats).toContain("FROM [dbo].[Orders]");
    expect(q.top).toContain("SELECT TOP 12 [Status]");
    expect(q.top).not.toContain("LIMIT");
  });

  it("mysql: crases", () => {
    const q = profileColumnQueries("mysql", "loja", "clientes", "cidade");
    expect(q.stats).toContain("COUNT(DISTINCT `cidade`)");
    expect(q.stats).toContain("FROM `loja`.`clientes`");
  });

  it("escapa aspas no nome da coluna", () => {
    const q = profileColumnQueries("postgres", "public", "t", 'a"b');
    expect(q.stats).toContain('"a""b"');
  });
});
