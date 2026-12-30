import { describe, it, expect } from "vitest";
import { fuzzyMatch, fuzzyRank } from "./fuzzy";

describe("fuzzyMatch", () => {
  it("casa subsequência em ordem", () => {
    const m = fuzzyMatch("nab", "Nova aba de consulta");
    expect(m).not.toBeNull();
    expect(m!.positions.length).toBe(3);
  });

  it("retorna null quando não é subsequência", () => {
    expect(fuzzyMatch("xyz", "Nova aba")).toBeNull();
  });

  it("query vazia casa tudo com score 0", () => {
    expect(fuzzyMatch("", "qualquer")).toEqual({ score: 0, positions: [] });
  });

  it("é case-insensitive", () => {
    expect(fuzzyMatch("NOVA", "nova aba")).not.toBeNull();
  });

  it("premia casamento consecutivo sobre espalhado", () => {
    const consec = fuzzyMatch("abc", "abcdef")!;
    const spread = fuzzyMatch("abc", "axbxc")!;
    expect(consec.score).toBeGreaterThan(spread.score);
  });

  it("premia início de palavra", () => {
    // "sc" casando início de duas palavras vence casamento no meio
    const boundary = fuzzyMatch("sc", "Salvar Consulta")!;
    const middle = fuzzyMatch("sc", "escala")!;
    expect(boundary.score).toBeGreaterThan(middle.score);
  });

  it("as posições apontam para os caracteres certos", () => {
    const m = fuzzyMatch("ab", "Nova aba")!;
    for (const p of m.positions) {
      expect("ab").toContain("Nova aba"[p].toLowerCase());
    }
  });

  it("não casa quando a query é maior que o texto", () => {
    expect(fuzzyMatch("abcdef", "abc")).toBeNull();
  });
});

describe("fuzzyRank", () => {
  const items = ["Nova aba", "Fechar aba", "Exportar CSV", "Executar"];

  it("sem query preserva a ordem original", () => {
    const r = fuzzyRank("", items, (s) => s);
    expect(r.map((x) => x.item)).toEqual(items);
  });

  it("ordena por relevância", () => {
    const r = fuzzyRank("exe", items, (s) => s);
    expect(r[0].item).toBe("Executar");
  });

  it("filtra os que não casam", () => {
    const r = fuzzyRank("aba", items, (s) => s);
    expect(r.every((x) => x.item.toLowerCase().includes("aba"))).toBe(true);
    expect(r.length).toBe(2);
  });

  it("empate é estável (mantém ordem de entrada)", () => {
    const r = fuzzyRank("a", ["alfa", "aval"], (s) => s);
    expect(r.map((x) => x.item)).toEqual(["alfa", "aval"]);
  });
});
