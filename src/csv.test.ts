import { describe, expect, it } from "vitest";
import { inferTypes, normalizeCell, parseCsv, sanitizeIdent, sqlType } from "./csv";

describe("parseCsv", () => {
  it("detecta vírgula e faz split simples", () => {
    const { rows, delimiter } = parseCsv("a,b,c\n1,2,3");
    expect(delimiter).toBe(",");
    expect(rows).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("detecta TAB", () => {
    const { delimiter } = parseCsv("a\tb\n1\t2");
    expect(delimiter).toBe("\t");
  });

  it("respeita aspas com vírgula interna", () => {
    const { rows } = parseCsv('nome,obs\n"Silva, João",ok');
    expect(rows[1]).toEqual(["Silva, João", "ok"]);
  });
});

describe("inferTypes", () => {
  it("infere inteiro, decimal e texto", () => {
    const t = inferTypes(
      [
        ["1", "1.5", "abc"],
        ["2", "2.0", "def"],
      ],
      3,
    );
    expect(t[0]).toBe("integer");
    expect(t[1]).toBe("double");
    expect(t[2]).toBe("text");
  });
});

describe("normalizeCell", () => {
  it("vazio vira NULL", () => {
    expect(normalizeCell("", "text")).toBeNull();
    expect(normalizeCell(undefined, "integer")).toBeNull();
  });
  it("mantém números", () => {
    expect(normalizeCell("42", "integer")).toBe("42");
  });
});

describe("sanitizeIdent / sqlType", () => {
  it("saneia identificadores inválidos", () => {
    expect(sanitizeIdent("Nome da Coluna!", 0)).toMatch(/^[a-z0-9_]+$/i);
    expect(sanitizeIdent("", 2)).toBe("coluna_3");
  });
  it("mapeia tipos por driver", () => {
    expect(sqlType("postgres", "integer").toLowerCase()).toContain("int");
    expect(sqlType("mysql", "text").toLowerCase()).toMatch(/text|varchar/);
  });
});
