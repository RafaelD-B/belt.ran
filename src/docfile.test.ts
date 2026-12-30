import { describe, it, expect } from "vitest";
import { docToMarkdown, markdownToCells, type FileCell } from "./docfile";

describe("doc ↔ markdown", () => {
  it("serializa e volta (round-trip) preservando blocos", () => {
    const cells: FileCell[] = [
      { kind: "md", text: "# Título\n\nUm texto com @vendas.pedidos." },
      { kind: "sql", text: "SELECT 1;" },
      { kind: "chart", text: "SELECT canal, receita FROM x", chart: { label: 0, value: 1, type: "pie" } },
    ];
    const md = docToMarkdown(cells);
    expect(md).toContain("```sql");
    expect(md).toContain("```chart");
    expect(md).toContain("-- chart: label=0 value=1 type=pie");

    const back = markdownToCells(md);
    expect(back).toHaveLength(3);
    expect(back[0].kind).toBe("md");
    expect(back[1]).toMatchObject({ kind: "sql", text: "SELECT 1;" });
    expect(back[2]).toMatchObject({ kind: "chart", chart: { label: 0, value: 1, type: "pie" } });
  });

  it("markdown sem cercas vira um bloco de texto", () => {
    const back = markdownToCells("só um texto\ncom duas linhas");
    expect(back).toEqual([{ kind: "md", text: "só um texto\ncom duas linhas" }]);
  });

  it("chart sem config ainda importa como gráfico", () => {
    const back = markdownToCells("```chart\nSELECT a, b\n```");
    expect(back[0]).toMatchObject({ kind: "chart", text: "SELECT a, b" });
    expect(back[0].chart).toBeUndefined();
  });

  it("cross-engine: conexão por bloco (conn=) sobrevive ao round-trip .md (F5.2)", () => {
    const cells: FileCell[] = [
      { kind: "sql", text: "SELECT 1", profileId: "pg-prod" },
      { kind: "sql", text: "GET user:1", profileId: "redis-cache" },
      { kind: "sql", text: "SELECT 2" }, // sem conexão própria: herda
    ];
    const md = docToMarkdown(cells);
    expect(md).toContain("```sql conn=pg-prod");
    expect(md).toContain("```sql conn=redis-cache");

    const back = markdownToCells(md);
    expect(back[0]).toMatchObject({ kind: "sql", text: "SELECT 1", profileId: "pg-prod" });
    expect(back[1]).toMatchObject({ kind: "sql", text: "GET user:1", profileId: "redis-cache" });
    expect(back[2].profileId).toBeUndefined();
  });

  it("sql sem conn continua sem info na cerca", () => {
    expect(docToMarkdown([{ kind: "sql", text: "SELECT 1" }])).toContain("```sql\n");
  });
});
