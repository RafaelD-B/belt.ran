import { describe, it, expect } from "vitest";
import { defaultColWidths, clampColW, colSignature, fitColWidths, looksNumeric, DEFAULT_COL_W, MAX_FIT_W, MIN_COL_W } from "./gridcols";

describe("gridcols", () => {
  it("largura fixa por padrão (não adapta ao conteúdo)", () => {
    const w = defaultColWidths(4);
    expect(w).toEqual([DEFAULT_COL_W, DEFAULT_COL_W, DEFAULT_COL_W, DEFAULT_COL_W]);
    expect(defaultColWidths(0)).toEqual([]);
  });

  it("redimensionar respeita o piso mínimo", () => {
    expect(clampColW(180, 40)).toBe(220);
    expect(clampColW(180, -1000)).toBe(MIN_COL_W); // não encolhe abaixo do mínimo
  });

  it("assinatura muda quando as colunas mudam", () => {
    expect(colSignature(["a", "b"])).toBe(colSignature(["a", "b"]));
    expect(colSignature(["a", "b"])).not.toBe(colSignature(["a", "c"]));
    expect(colSignature(["a", "b"])).not.toBe(colSignature(["a", "b", "c"]));
  });

  it("largura pelo conteúdo: id estreito, texto mais largo, teto para texto longo", () => {
    const rows = [
      ["1", "Ana Lima", "x".repeat(500)],
      ["2", "Bruno Costa", null],
    ];
    const [id, name, long] = fitColWidths(["id", "name", "notes"], rows);
    expect(id).toBe(MIN_COL_W);
    expect(name).toBeGreaterThan(id);
    expect(long).toBe(MAX_FIT_W);
  });

  it("cabeçalho longo define a largura mínima da coluna", () => {
    const [w] = fitColWidths(["customer_lifetime_value"], [["1"]]);
    expect(w).toBeGreaterThan(fitColWidths(["v"], [["1"]])[0]);
  });

  it("só a primeira linha de um valor multilinha conta", () => {
    const [w] = fitColWidths(["c"], [["abc\n" + "y".repeat(300)]]);
    expect(w).toBeLessThan(MAX_FIT_W);
  });

  it("detecta coluna numérica sem tipo pelos valores", () => {
    const rows = [["1", "1250.5", "a"], [null, "-3e2", "2"], ["3", null, "b"]];
    expect(looksNumeric(rows, 0)).toBe(true);
    expect(looksNumeric(rows, 1)).toBe(true);
    expect(looksNumeric(rows, 2)).toBe(false);
    expect(looksNumeric([[null]], 0)).toBe(false);
  });
});

describe("fitColWidths com o tipo no cabeçalho", () => {
  it("a largura conta o tipo ao lado do nome (não corta «varchar»)", () => {
    const rows = [["Celulares"]];
    const [semTipo] = fitColWidths(["categoria"], rows);
    const [comTipo] = fitColWidths(["categoria"], rows, { types: ["varchar"] });
    expect(comTipo - semTipo).toBeGreaterThanOrEqual(Math.ceil(7 * 0.92 + 1) * 7.3 - 1);
  });
});
