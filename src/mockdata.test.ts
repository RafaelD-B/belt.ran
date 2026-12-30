import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { generateInserts } from "./mockdata";
import { setLang } from "./i18n";

// Frases conferidas em pt-BR.
beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));

const cols = [
  { name: "id", dataType: "integer", nullable: false },
  { name: "nome", dataType: "varchar", nullable: false },
  { name: "email", dataType: "text", nullable: true },
  { name: "ativo", dataType: "boolean", nullable: false },
];

describe("generateInserts", () => {
  it("gera INSERT com a contagem pedida", () => {
    const sql = generateInserts("postgres", '"public"."t"', cols, 5);
    expect(sql).toContain("INSERT INTO");
    expect(sql).toContain('"public"."t"');
    // 5 tuplas de valores
    expect(sql.match(/\(\d+, /g)?.length).toBe(5);
  });

  it("id é sequencial", () => {
    const sql = generateInserts("postgres", "t", cols, 3);
    expect(sql).toContain("(1, ");
    expect(sql).toContain("(2, ");
    expect(sql).toContain("(3, ");
  });

  it("boolean respeita o dialeto", () => {
    const pg = generateInserts("postgres", "t", cols, 20);
    expect(pg).toMatch(/TRUE|FALSE/);
    const my = generateInserts("mysql", "t", cols, 20);
    // MySQL usa 0/1, não TRUE/FALSE
    expect(my).not.toMatch(/TRUE|FALSE/);
  });

  it("cabeçalho de aviso presente", () => {
    expect(generateInserts("postgres", "t", cols, 1)).toContain("Revise antes de executar");
  });
});
