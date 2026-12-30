import { describe, it, expect } from "vitest";
import { splitDelimiterBatches } from "./sqlsplit";

describe("splitDelimiterBatches", () => {
  it("sem DELIMITER: mantém o script inteiro num lote só", () => {
    const sql = "SELECT 1; SELECT 2";
    expect(splitDelimiterBatches(sql)).toEqual([sql]);
  });

  it("divide em lotes respeitando o delimitador customizado", () => {
    const sql = [
      "DELIMITER $$",
      "CREATE PROCEDURE p()",
      "BEGIN",
      "  SELECT 1;",
      "END$$",
      "DELIMITER ;",
      "SELECT 2;",
    ].join("\n");
    const b = splitDelimiterBatches(sql);
    expect(b).toHaveLength(2);
    expect(b[0]).toContain("CREATE PROCEDURE");
    expect(b[0]).toContain("END");
    expect(b[0]).not.toContain("$$"); // delimitador removido do lote
    expect(b[0]).toContain("SELECT 1;"); // ';' interno preservado
    expect(b[1].replace(/;$/, "").trim()).toBe("SELECT 2");
  });

  it("descarta lotes vazios", () => {
    const sql = ["DELIMITER $$", "SELECT 1$$", "DELIMITER ;"].join("\n");
    const b = splitDelimiterBatches(sql);
    expect(b).toEqual(["SELECT 1"]);
  });
});
