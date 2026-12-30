import { describe, it, expect } from "vitest";
import { groupByTable, isSelfJoined, missingKey, originsFromSql, parseFromTables } from "./editorigin";

describe("parseFromTables", () => {
  it("lê tabelas e aliases de JOINs (com e sem AS, com schema)", () => {
    expect(
      parseFromTables("SELECT * FROM vendas.pedidos p INNER JOIN clientes AS c ON c.id = p.cliente_id LEFT JOIN itens ON itens.pedido_id = p.id WHERE p.id > 1"),
    ).toEqual([
      { schema: "vendas", table: "pedidos", alias: "p" },
      { table: "clientes", alias: "c" },
      { table: "itens", alias: "itens" },
    ]);
  });

  it("vírgula no FROM e identificadores delimitados", () => {
    expect(parseFromTables('SELECT 1 FROM "Pedidos" p, [dbo].[Clientes] c WHERE p.c = c.id')).toEqual([
      { table: "Pedidos", alias: "p" },
      { schema: "dbo", table: "Clientes", alias: "c" },
    ]);
  });

  it("tabela derivada, UNION ou não-SELECT: recusa", () => {
    expect(parseFromTables("SELECT * FROM (SELECT 1) x")).toBeNull();
    expect(parseFromTables("SELECT a FROM t UNION SELECT a FROM u")).toBeNull();
    expect(parseFromTables("UPDATE t SET a = 1")).toBeNull();
  });
});

describe("originsFromSql (fallback sem metadado do driver)", () => {
  const SQL = "SELECT p.id, p.total AS valor, c.id AS cliente, c.nome, upper(c.email), 1 FROM pedidos p JOIN clientes c ON c.id = p.cliente_id";

  it("alias.coluna resolve a tabela pelo alias; expressão e literal ficam null", () => {
    expect(originsFromSql(SQL, ["id", "valor", "cliente", "nome", "upper", "?column?"])).toEqual([
      { schema: null, table: "pedidos", column: "id" },
      { schema: null, table: "pedidos", column: "total" },
      { schema: null, table: "clientes", column: "id" },
      { schema: null, table: "clientes", column: "nome" },
      null,
      null,
    ]);
  });

  it("coluna sem alias com várias tabelas: não adivinha (null)", () => {
    expect(originsFromSql("SELECT id, c.nome FROM pedidos p JOIN clientes c ON c.id = p.cid", ["id", "nome"])).toEqual([
      null,
      { schema: null, table: "clientes", column: "nome" },
    ]);
  });

  it("`*` com JOIN não se alinha com as colunas: desiste", () => {
    expect(originsFromSql("SELECT * FROM a JOIN b ON a.id = b.id", ["id", "x", "id", "y"])).toBeNull();
    expect(originsFromSql("SELECT a.*, b.y FROM a JOIN b ON a.id = b.id", ["id", "x", "y"])).toBeNull();
  });

  it("`*` com uma tabela só: o resultado inteiro é dela", () => {
    expect(originsFromSql("SELECT * FROM s.t", ["a", "b"])).toEqual([
      { schema: "s", table: "t", column: "a" },
      { schema: "s", table: "t", column: "b" },
    ]);
  });

  it("vírgula dentro de função não quebra a lista do SELECT", () => {
    expect(originsFromSql("SELECT coalesce(a.x, 'a,b'), a.id FROM a", ["coalesce", "id"])).toEqual([
      null,
      { schema: null, table: "a", column: "id" },
    ]);
  });
});

describe("groupByTable / missingKey / isSelfJoined", () => {
  const o = (table: string, column: string) => ({ schema: "public", table, column });

  it("um grupo por tabela, com a coluna física na posição do resultado", () => {
    const g = groupByTable([o("pedidos", "id"), o("clientes", "id"), o("clientes", "nome"), null]);
    expect(g).toEqual([
      { schema: "public", table: "pedidos", columns: ["id", null, null, null] },
      { schema: "public", table: "clientes", columns: [null, "id", "nome", null] },
    ]);
  });

  it("a mesma coluna física duas vezes: só a 1ª aparição é editável", () => {
    expect(groupByTable([o("t", "id"), o("t", "id")])[0].columns).toEqual(["id", null]);
  });

  it("missingKey compara sem caixa", () => {
    expect(missingKey(["ID", null, "nome"], ["id"])).toEqual([]);
    expect(missingKey(["nome"], ["id", "seq"])).toEqual(["id", "seq"]);
  });

  it("self-join: a tabela aparece duas vezes no FROM", () => {
    const sql = "SELECT e.id, e.nome, g.nome FROM funcionarios e JOIN funcionarios g ON g.id = e.gerente_id";
    expect(isSelfJoined(sql, { schema: null, table: "funcionarios" })).toBe(true);
    expect(isSelfJoined("SELECT 1 FROM a JOIN b ON a.id = b.id", { schema: null, table: "a" })).toBe(false);
  });
});
