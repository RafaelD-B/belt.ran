import { describe, expect, it } from "vitest";
import { buildInserts, sqlLiteral } from "./backup";

describe("sqlLiteral", () => {
  it("null vira NULL", () => expect(sqlLiteral("postgres", null)).toBe("NULL"));
  it("string vazia fica entre aspas", () => expect(sqlLiteral("postgres", "")).toBe("''"));
  it("dobra aspas simples", () => expect(sqlLiteral("postgres", "d'água")).toBe("'d''água'"));
  it("postgres não escapa a contrabarra", () => expect(sqlLiteral("postgres", "a\\b")).toBe("'a\\b'"));
  it("mysql escapa a contrabarra", () => expect(sqlLiteral("mysql", "a\\b")).toBe("'a\\\\b'"));
  it("mysql também dobra aspas", () => expect(sqlLiteral("mysql", "it's")).toBe("'it''s'"));
  it("a string 'NULL' continua texto", () => expect(sqlLiteral("postgres", "NULL")).toBe("'NULL'"));
  it("mantém quebras de linha", () => expect(sqlLiteral("postgres", "a\nb")).toBe("'a\nb'"));
});

describe("buildInserts", () => {
  const cols = ['"id"', '"nome"'];
  it("sem linhas, nenhum statement", () => expect(buildInserts("postgres", "t", cols, [])).toEqual([]));
  it("uma linha", () => {
    expect(buildInserts("postgres", '"s"."t"', cols, [["1", "Ana"]])).toEqual([
      `INSERT INTO "s"."t" ("id", "nome") VALUES\n('1', 'Ana');`,
    ]);
  });
  it("NULL sem aspas", () => {
    expect(buildInserts("postgres", "t", cols, [["1", null]])[0]).toContain("('1', NULL)");
  });
  it("100 linhas cabem em um statement", () => {
    const rows = Array.from({ length: 100 }, (_, i) => [String(i), "x"]);
    expect(buildInserts("postgres", "t", cols, rows)).toHaveLength(1);
  });
  it("101 linhas viram dois statements", () => {
    const rows = Array.from({ length: 101 }, (_, i) => [String(i), "x"]);
    const s = buildInserts("postgres", "t", cols, rows);
    expect(s).toHaveLength(2);
    expect(s[1].split("\n")).toHaveLength(2); // cabeçalho + 1 linha
  });
  it("250 linhas = 3 lotes", () => {
    const rows = Array.from({ length: 250 }, (_, i) => [String(i), "x"]);
    expect(buildInserts("mysql", "t", cols, rows)).toHaveLength(3);
  });
  it("todo statement termina com ponto e vírgula", () => {
    const rows = Array.from({ length: 150 }, (_, i) => [String(i), "x"]);
    for (const s of buildInserts("postgres", "t", cols, rows)) expect(s.endsWith(";")).toBe(true);
  });
  it("valores com aspas não quebram o statement", () => {
    expect(buildInserts("postgres", "t", cols, [["1", "o'neil"]])[0]).toContain("'o''neil'");
  });
});
