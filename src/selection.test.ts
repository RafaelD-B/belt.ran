import { describe, it, expect } from "vitest";
import { selectionToTsv, selectionColumns } from "./components/ResultsGrid";

// grade 3x3; célula (2,2) é NULL para checar o tratamento
const grid: (string | null)[][] = [
  ["a", "b", "c"],
  ["d", "e", "f"],
  ["g", "h", null],
];
const valueAt = (r: number, c: number) => grid[r][c];
const ident = [0, 1, 2];

describe("selectionToTsv", () => {
  it("null → vazio", () => {
    expect(selectionToTsv(null, ident, 3, valueAt)).toBe("");
  });

  it("célula única", () => {
    expect(selectionToTsv({ kind: "cell", row: 1, col: 1 }, ident, 3, valueAt)).toBe("e");
  });

  it("NULL vira string vazia", () => {
    expect(selectionToTsv({ kind: "cell", row: 2, col: 2 }, ident, 3, valueAt)).toBe("");
  });

  it("faixa retangular (âncora↔focus) em TSV", () => {
    const sel = { kind: "cell" as const, row: 0, col: 0, focus: { row: 1, col: 1 } };
    expect(selectionToTsv(sel, ident, 3, valueAt)).toBe("a\tb\nd\te");
  });

  it("faixa é normalizada mesmo com âncora depois do focus", () => {
    const sel = { kind: "cell" as const, row: 1, col: 1, focus: { row: 0, col: 0 } };
    expect(selectionToTsv(sel, ident, 3, valueAt)).toBe("a\tb\nd\te");
  });

  it("linha inteira", () => {
    expect(selectionToTsv({ kind: "row", row: 2 }, ident, 3, valueAt)).toBe("g\th\t");
  });

  it("conjunto aditivo agrupa por linha na ordem visual", () => {
    const sel = { kind: "cells" as const, anchor: { row: 0, col: 0 }, keys: new Set(["1:2", "0:0"]) };
    expect(selectionToTsv(sel, ident, 3, valueAt)).toBe("a\nf");
  });

  it("respeita a ordem visual (order != identidade)", () => {
    // display: [2,0,1]; faixa da linha crua 2 (display 0) até a 0 (display 1)
    const order = [2, 0, 1];
    const sel = { kind: "cell" as const, row: 2, col: 0, focus: { row: 0, col: 0 } };
    expect(selectionToTsv(sel, order, 3, valueAt)).toBe("g\na");
  });
});

describe("selectionColumns (cabeçalho da cópia)", () => {
  it("célula única → só a coluna dela", () => {
    expect(selectionColumns({ kind: "cell", row: 1, col: 1 }, 3)).toEqual([1]);
  });

  it("faixa retangular → intervalo de colunas ordenado", () => {
    const sel = { kind: "cell" as const, row: 0, col: 2, focus: { row: 1, col: 0 } };
    expect(selectionColumns(sel, 3)).toEqual([0, 1, 2]);
  });

  it("linha inteira → todas as colunas", () => {
    expect(selectionColumns({ kind: "row", row: 0 }, 3)).toEqual([0, 1, 2]);
  });

  it("conjunto aditivo → colunas únicas ordenadas", () => {
    const sel = { kind: "cells" as const, anchor: { row: 0, col: 0 }, keys: new Set(["1:2", "0:0", "2:2"]) };
    expect(selectionColumns(sel, 3)).toEqual([0, 2]);
  });
});
