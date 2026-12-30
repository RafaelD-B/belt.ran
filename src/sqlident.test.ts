import { describe, it, expect } from "vitest";
import { qualifiedName, quote } from "./sqlident";

describe("qualifiedName", () => {
  it("dobra o delimitador embutido por engine (F-03)", () => {
    // Postgres / aspas duplas
    expect(qualifiedName("postgres", "s", 'a"b')).toBe('"s"."a""b"');
    // MySQL & família / crase
    expect(qualifiedName("mysql", "s", "a`b")).toBe("`s`.`a``b`");
    expect(qualifiedName("clickhouse", "db", "a`b")).toBe("`db`.`a``b`");
    // SQL Server / colchete — só o `]` precisa dobrar
    expect(qualifiedName("sqlserver", "s", "a]b")).toBe("[s].[a]]b]");
  });

  it("caminho feliz: nome comum sai no formato de sempre", () => {
    expect(qualifiedName("postgres", "public", "users")).toBe('"public"."users"');
    expect(qualifiedName("mysql", "app", "orders")).toBe("`app`.`orders`");
    expect(qualifiedName("sqlserver", "dbo", "Users")).toBe("[dbo].[Users]");
    // engines sem schema retornam só o nome
    expect(qualifiedName("redis", "", "chave:1")).toBe("chave:1");
    expect(qualifiedName("mongodb", "db", "col")).toBe("col");
  });

  it("quote dobra a aspa simples de literais", () => {
    expect(quote("O'Brien")).toBe("'O''Brien'");
  });
});
