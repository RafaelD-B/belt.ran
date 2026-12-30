import { describe, expect, it } from "vitest";
import { statementStartLines } from "./rungutter";

describe("statementStartLines", () => {
  it("SQL: uma marca por comando, na 1ª linha de código (pula comentário e linha em branco)", () => {
    const sql = "-- relatório\nSELECT *\nFROM a;\n\nSELECT 1;\nupdate b set x = 1";
    expect(statementStartLines(sql, "sql")).toEqual([2, 5, 6]);
  });

  it("MongoDB: uma marca por comando do script (o `use` não ganha ▶)", () => {
    expect(statementStartLines("use t;\ndb.a.find({\n x: 1\n})\ndb.b.find({})", "mongo-shell")).toEqual([2, 5]);
  });

  it("outras linguagens (MCP): sem marca", () => {
    expect(statementStartLines("tools", "mcp-dsl")).toEqual([]);
  });
});
