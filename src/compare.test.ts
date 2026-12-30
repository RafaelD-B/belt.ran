import { describe, it, expect } from "vitest";
import { compareResultSets } from "./compare";
import type { ResultSet } from "./types";

function rs(rows: (string | null)[][]): ResultSet {
  return {
    columns: [
      { name: "id", type_name: "int" },
      { name: "nome", type_name: "text" },
    ],
    rows,
    truncated: false,
    affected_rows: null,
  };
}

describe("compareResultSets", () => {
  it("classifica igual / alterado / só-esquerda / só-direita", () => {
    const a = rs([
      ["1", "Ana"],
      ["2", "Bia"],
      ["3", "Cae"],
    ]);
    const b = rs([
      ["1", "Ana"], // igual
      ["2", "Beatriz"], // alterado
      ["4", "Dan"], // só na direita
    ]);
    const r = compareResultSets(a, b, 0);
    expect(r.summary).toEqual({ same: 1, changed: 1, onlyLeft: 1, onlyRight: 1 });

    const byKey = Object.fromEntries(r.rows.map((row) => [row.key, row]));
    expect(byKey["1"].status).toBe("same");
    expect(byKey["2"].status).toBe("changed");
    expect([...byKey["2"].changed]).toEqual([1]); // só a coluna nome difere
    expect(byKey["3"].status).toBe("onlyLeft");
    expect(byKey["4"].status).toBe("onlyRight");
  });

  it("trata NULL como valor comparável", () => {
    const a = rs([["1", null]]);
    const b = rs([["1", "x"]]);
    const r = compareResultSets(a, b, 0);
    expect(r.rows[0].status).toBe("changed");
    expect([...r.rows[0].changed]).toEqual([1]);
  });

  it("sem diferenças → tudo same", () => {
    const a = rs([["1", "Ana"]]);
    const r = compareResultSets(a, a, 0);
    expect(r.summary).toEqual({ same: 1, changed: 0, onlyLeft: 0, onlyRight: 0 });
  });
});
