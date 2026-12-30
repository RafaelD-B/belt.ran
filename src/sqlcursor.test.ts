import { describe, it, expect } from "vitest";
import { statementAtOffset, findBindVars, applyBindVars } from "./sqlcursor";

describe("statementAtOffset", () => {
  it("retorna o statement que contém o cursor", () => {
    const sql = "SELECT 1; SELECT 2;";
    expect(statementAtOffset(sql, 3)).toBe("SELECT 1");
    expect(statementAtOffset(sql, 13)).toBe("SELECT 2");
  });

  it("não trata ';' dentro de string como separador", () => {
    const sql = "SELECT ';' ; SELECT 2";
    expect(statementAtOffset(sql, 2)).toBe("SELECT ';'");
    expect(statementAtOffset(sql, 16)).toBe("SELECT 2");
  });

  it("cursor em espaço vazio cai no statement não-vazio anterior", () => {
    const sql = "SELECT 1;   ";
    expect(statementAtOffset(sql, 11)).toBe("SELECT 1");
  });

  it("retorna null quando não há statement", () => {
    expect(statementAtOffset("   ", 1)).toBeNull();
    expect(statementAtOffset("", 0)).toBeNull();
  });

  it("statement único sem ';'", () => {
    expect(statementAtOffset("SELECT now()", 4)).toBe("SELECT now()");
  });
});

describe("findBindVars", () => {
  it("detecta :nome", () => {
    expect(findBindVars("SELECT * FROM t WHERE id = :id AND name = :name")).toEqual([
      "id",
      "name",
    ]);
  });

  it("ignora o cast :: do Postgres", () => {
    expect(findBindVars("SELECT a::text FROM t WHERE x = :val")).toEqual(["val"]);
  });

  it("deduplica", () => {
    expect(findBindVars(":x AND :x OR :x")).toEqual(["x"]);
  });

  it("sem binds → vazio", () => {
    expect(findBindVars("SELECT 1")).toEqual([]);
  });
});

describe("applyBindVars", () => {
  it("substitui por literal escapado", () => {
    expect(applyBindVars("WHERE id = :id", { id: "5" })).toBe("WHERE id = '5'");
  });

  it("valor vazio vira NULL", () => {
    expect(applyBindVars("WHERE id = :id", { id: "" })).toBe("WHERE id = NULL");
  });

  it("escapa aspas simples", () => {
    expect(applyBindVars("WHERE name = :n", { n: "O'Brien" })).toBe(
      "WHERE name = 'O''Brien'",
    );
  });

  it("não toca no cast :: e mantém binds desconhecidos", () => {
    expect(applyBindVars("a::text = :v", { v: "1" })).toBe("a::text = '1'");
    expect(applyBindVars("= :x", {})).toBe("= :x");
  });

  it("cross-engine: quote=false usa valor cru (engines de comando) — F6", () => {
    // Um mesmo :n vira literal no bloco SQL ('5') e valor cru no de comando (5).
    expect(applyBindVars("SET counter :n", { n: "5" }, false)).toBe("SET counter 5");
    expect(applyBindVars("WHERE id = :n", { n: "5" }, true)).toBe("WHERE id = '5'");
    // Sem aspas SQL mesmo com aspas no valor (o engine de comando decide o parsing).
    expect(applyBindVars("SET k :v", { v: "a'b" }, false)).toBe("SET k a'b");
  });
});

import { spaceMysqlLineComments } from "./sqlcursor";

describe("spaceMysqlLineComments", () => {
  it("insere espaço em comentário colado no início da linha", () => {
    expect(spaceMysqlLineComments("--nota\nSELECT 1")).toBe("-- nota\nSELECT 1");
  });
  it("preserva comentário que já tem espaço", () => {
    expect(spaceMysqlLineComments("-- nota\nSELECT 1")).toBe("-- nota\nSELECT 1");
  });
  it("respeita indentação", () => {
    expect(spaceMysqlLineComments("  --x")).toBe("  -- x");
  });
  it("NÃO mexe em subtração dupla no meio da expressão (5--3)", () => {
    expect(spaceMysqlLineComments("SELECT 5--3")).toBe("SELECT 5--3");
  });
  it("não altera linha sem comentário", () => {
    expect(spaceMysqlLineComments("SELECT * FROM t")).toBe("SELECT * FROM t");
  });
});

import { statementBounds } from "./sqlcursor";

describe("statementAtOffset — split sem ponto e vírgula", () => {
  const sql = "select * from information_schema.tables\nselect * from information_schema.collations";
  it("cursor na 2ª linha roda só o 2º select", () => {
    const off = sql.indexOf("collations");
    expect(statementAtOffset(sql, off)).toBe("select * from information_schema.collations");
  });
  it("cursor na 1ª linha roda só o 1º select", () => {
    expect(statementAtOffset(sql, 5)).toBe("select * from information_schema.tables");
  });
  it("ponto e vírgula continua separando", () => {
    const s = "select 1;\nselect 2";
    expect(statementAtOffset(s, s.indexOf("2"))).toBe("select 2");
  });
  it("NÃO quebra statement multilinha (from/where em nova linha)", () => {
    const s = "select *\nfrom users\nwhere id = 1";
    expect(statementBounds(s).length).toBe(1);
  });
  it("NÃO quebra UNION", () => {
    const s = "select 1\nunion\nselect 2";
    expect(statementBounds(s).length).toBe(1);
  });
  it("NÃO quebra CTE (with … select)", () => {
    const s = "with x as (\n  select 1\n)\nselect * from x";
    expect(statementBounds(s).length).toBe(1);
  });
  it("NÃO quebra em ';' dentro de string", () => {
    const s = "select ';' as a\nselect 2";
    expect(statementBounds(s).length).toBe(2);
  });
  it("quebra dois inserts sem ';'", () => {
    const s = "insert into t values (1)\ninsert into t values (2)";
    expect(statementBounds(s).length).toBe(2);
  });
});
