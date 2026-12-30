import { describe, expect, it } from "vitest";
import { isAutoTitle, mainObjectOf, tabDisplayTitle } from "./tabtitle";

describe("mainObjectOf", () => {
  it("pega a tabela do FROM/UPDATE/INTO, sem schema nem aspas", () => {
    expect(mainObjectOf("SELECT * FROM `demo_loja`.`auditoria_precos` LIMIT 1000;")).toBe("auditoria_precos");
    expect(mainObjectOf('select * from "public"."pedidos" p join clientes c on 1=1')).toBe("pedidos");
    expect(mainObjectOf("UPDATE dbo.[Pedidos] SET x = 1")).toBe("Pedidos");
    expect(mainObjectOf("insert into itens_pedido values (1)")).toBe("itens_pedido");
    expect(mainObjectOf("SELECT COUNT(1) FROM DemoCDC.dbo.Pedidos p")).toBe("Pedidos");
  });

  it("Mongo: a coleção; sem tabela: null", () => {
    expect(mainObjectOf("use teste;\ndb.clientes.find({})")).toBe("clientes");
    expect(mainObjectOf("SELECT 1")).toBeNull();
    expect(mainObjectOf("select * from (select 1) x")).toBeNull();
    expect(mainObjectOf("-- veja from esquecida\nselect now()")).toBeNull();
  });
});

describe("tabDisplayTitle", () => {
  const base = { kind: "query" as const, title: "Consulta 9", sql: "", source: null };
  it("nome automático vira o objeto; nome dado à mão fica", () => {
    expect(isAutoTitle("Query 28")).toBe(true);
    expect(isAutoTitle("relatório mensal")).toBe(false);
    expect(tabDisplayTitle({ ...base, sql: "select * from vendas" })).toBe("vendas");
    expect(tabDisplayTitle({ ...base, title: "relatório", sql: "select * from vendas" })).toBe("relatório");
    expect(tabDisplayTitle({ ...base, sql: "select 1" })).toBe("Consulta 9");
  });

  it("aba aberta pela árvore usa a tabela de origem", () => {
    expect(tabDisplayTitle({ ...base, sql: "select * from x", source: { namespace: "s", table: "produtos", pk: [] } })).toBe("produtos");
  });
});

describe("nomes repetidos", () => {
  it("abas no mesmo objeto ganham o número da aba; nome único fica limpo", () => {
    const a = { id: "a", kind: "query" as const, title: "Query 29", sql: "db.clientes.find({})", source: null };
    const b = { id: "b", kind: "query" as const, title: "Query 31", sql: "db.clientes.find({})", source: null };
    const c = { id: "c", kind: "query" as const, title: "Query 32", sql: "select * from cargos", source: null };
    const all = [a, b, c];
    expect(tabDisplayTitle(a, all)).toBe("clientes · 29");
    expect(tabDisplayTitle(b, all)).toBe("clientes · 31");
    expect(tabDisplayTitle(c, all)).toBe("cargos");
  });
});
