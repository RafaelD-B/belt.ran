import { describe, expect, it } from "vitest";
import { resultViewFor } from "./resultview";
import type { QueryOutcome } from "./types";

const outcome = (sets: Array<{ cols: number; rows: number; affected?: number | null }>): QueryOutcome =>
  ({
    result_sets: sets.map((s) => ({
      columns: Array.from({ length: s.cols }, (_, i) => ({ name: `c${i}`, type_name: "" })),
      rows: Array.from({ length: s.rows }, () => []),
      truncated: false,
      affected_rows: s.affected ?? null,
    })),
    elapsed_ms: 1,
    messages: [],
    reconnected: false,
  }) as unknown as QueryOutcome;

describe("resultViewFor", () => {
  it("SELECT com linhas → grid", () => {
    expect(resultViewFor(outcome([{ cols: 2, rows: 3 }]))).toBe("results");
  });
  it("SELECT com 0 linhas (colunas presentes) → mensagens", () => {
    expect(resultViewFor(outcome([{ cols: 2, rows: 0 }]))).toBe("messages");
  });
  it("INSERT/UPDATE sem colunas (só affected) → mensagens", () => {
    expect(resultViewFor(outcome([{ cols: 0, rows: 0, affected: 5 }]))).toBe("messages");
  });
  it("DDL sem result set → mensagens", () => {
    expect(resultViewFor(outcome([]))).toBe("messages");
  });
  it("multi-statement: basta um conjunto com linhas → grid", () => {
    expect(resultViewFor(outcome([{ cols: 0, rows: 0, affected: 1 }, { cols: 3, rows: 2 }]))).toBe("results");
  });
});

import { firstDataSet, hasExportable } from "./resultview";

describe("resultado ativo e exportação com vários result sets", () => {
  const rs = (cols: number) => ({
    columns: Array.from({ length: cols }, (_, i) => ({ name: `c${i}`, type_name: "" })),
    rows: [],
    truncated: false,
    affected_rows: null,
  });
  const out = (...cols: number[]) => ({ result_sets: cols.map(rs) });

  it("INSERT na frente: o resultado ativo é o 1º que tem colunas", () => {
    expect(firstDataSet(out(0, 3))).toBe(1);
    expect(firstDataSet(out(0, 0, 2, 5))).toBe(2);
    expect(firstDataSet(out(4, 0))).toBe(0);
  });

  it("nenhum com colunas: 0 (não quebra)", () => {
    expect(firstDataSet(out(0, 0))).toBe(0);
    expect(firstDataSet(out())).toBe(0);
  });

  it("o botão Exportar aparece se QUALQUER resultado tem colunas — não só o ativo", () => {
    expect(hasExportable(out(0, 3))).toBe(true); // o ativo (0) não tem colunas: era o bug
    expect(hasExportable(out(2))).toBe(true);
    expect(hasExportable(out(0, 0))).toBe(false);
    expect(hasExportable(out())).toBe(false);
    expect(hasExportable(null)).toBe(false);
  });
});
