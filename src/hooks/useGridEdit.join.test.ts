import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../api", () => ({ execute: vi.fn(), describeColumns: async () => null }));
vi.mock("../catalog", () => ({ getPrimaryKey: vi.fn(), completionCatalogFor: () => null }));

import { resolveEditTarget, type ResolveDeps } from "./useGridEdit";
import { setLang, t } from "../i18n";
import type { ColumnOrigin } from "../editorigin";

const o = (table: string, column: string): ColumnOrigin => ({ schema: "public", table, column });
const PKS: Record<string, string[]> = { pedidos: ["id"], clientes: ["id"], itens: ["pedido_id", "seq"], log: [] };

function deps(over: Partial<ResolveDeps>): ResolveDeps {
  return {
    driver: "postgres",
    statement: "SELECT p.id, p.total, c.nome FROM pedidos p JOIN clientes c ON c.id = p.cliente_id",
    resultColumns: ["id", "total", "nome"],
    describe: async () => null,
    primaryKey: async (_ns, table) => PKS[table] ?? [],
    defaultNamespace: () => "public",
    pick: vi.fn(async () => 0),
    ...over,
  };
}

beforeEach(() => setLang("pt"));

describe("resolveEditTarget — SELECT com JOIN", () => {
  it("o relato: só `pedidos` tem a PK no resultado → alvo é `pedidos`, e `nome` (de clientes) fica só leitura", async () => {
    const d = deps({ describe: async () => [o("pedidos", "id"), o("pedidos", "total"), o("clientes", "nome")] });
    const r = await resolveEditTarget(d);
    expect(r).toEqual({
      kind: "ok",
      source: { namespace: "public", table: "pedidos", pk: ["id"], columns: ["id", "total", null], joined: true },
    });
    expect(d.pick).not.toHaveBeenCalled();
  });

  it("`id` repetido: a PK de `clientes` é casada pela coluna DA TABELA, não pelo rótulo do resultado", async () => {
    const d = deps({
      statement: "SELECT p.id, c.id, c.nome FROM pedidos p JOIN clientes c ON c.id = p.cliente_id",
      resultColumns: ["id", "id", "nome"],
      describe: async () => [o("pedidos", "id"), o("clientes", "id"), o("clientes", "nome")],
      pick: vi.fn(async () => 1),
    });
    const r = await resolveEditTarget(d);
    expect(d.pick).toHaveBeenCalledWith(2, ["public.pedidos", "public.clientes"]);
    expect(r).toMatchObject({ kind: "ok", source: { table: "clientes", columns: [null, "id", "nome"], joined: true } });
  });

  it("alias (`AS`) numa tabela única vira mapa por posição, sem JOIN", async () => {
    const r = await resolveEditTarget(
      deps({
        statement: "SELECT id AS codigo, total AS valor FROM pedidos",
        resultColumns: ["codigo", "valor"],
        describe: async () => [o("pedidos", "id"), o("pedidos", "total")],
      }),
    );
    expect(r).toEqual({ kind: "ok", source: { namespace: "public", table: "pedidos", pk: ["id"], columns: ["id", "total"] } });
  });

  it("nenhuma tabela com a PK completa: explica o que falta, não edita", async () => {
    const r = await resolveEditTarget(
      deps({
        statement: "SELECT p.total, i.qtd FROM pedidos p JOIN itens i ON i.pedido_id = p.id",
        resultColumns: ["total", "qtd"],
        describe: async () => [o("pedidos", "total"), o("itens", "qtd")],
      }),
    );
    expect(r.kind).toBe("error");
    const msg = (r as { message: string }).message;
    expect(msg).toContain(t("edit.missingKey", { table: "public.pedidos", cols: "id" }));
    expect(msg).toContain(t("edit.missingKey", { table: "public.itens", cols: "pedido_id, seq" }));
  });

  it("tabela sem PK num JOIN não vira alvo (sem o 'todas as colunas como chave' da tabela única)", async () => {
    const r = await resolveEditTarget(
      deps({
        statement: "SELECT l.msg, p.total FROM log l JOIN pedidos p ON p.id = l.pid",
        resultColumns: ["msg", "total"],
        describe: async () => [o("log", "msg"), o("pedidos", "total")],
      }),
    );
    expect(r.kind).toBe("error");
    expect((r as { message: string }).message).toContain(t("edit.noPk", { table: "public.log" }));
  });

  it("self-join: o metadado não diz de qual alias veio a coluna → recusa", async () => {
    const r = await resolveEditTarget(
      deps({
        statement: "SELECT e.id, e.nome, g.nome FROM clientes e JOIN clientes g ON g.id = e.indicado_por",
        resultColumns: ["id", "nome", "nome"],
        describe: async () => [o("clientes", "id"), o("clientes", "nome"), o("clientes", "nome")],
      }),
    );
    expect(r.kind).toBe("error");
    expect((r as { message: string }).message).toContain(t("edit.selfJoin", { table: "public.clientes" }));
  });

  it("usuário cancela a escolha da tabela: nada muda", async () => {
    const r = await resolveEditTarget(
      deps({
        statement: "SELECT p.id, c.id FROM pedidos p JOIN clientes c ON c.id = p.cliente_id",
        resultColumns: ["id", "id"],
        describe: async () => [o("pedidos", "id"), o("clientes", "id")],
        pick: async () => null,
      }),
    );
    expect(r).toEqual({ kind: "cancelled" });
  });

  it("sem metadado (driver não informa ou falha): cai no parse de `alias.coluna`", async () => {
    const r = await resolveEditTarget(deps({ describe: async () => { throw new Error("prepare falhou"); } }));
    expect(r).toMatchObject({ kind: "ok", source: { table: "pedidos", columns: ["id", "total", null], joined: true } });
  });

  it("metadado com nº de colunas diferente do resultado: ignora e usa o parse", async () => {
    const r = await resolveEditTarget(deps({ describe: async () => [o("clientes", "id")] }));
    expect(r).toMatchObject({ kind: "ok", source: { table: "pedidos" } });
  });

  it("JOIN com `*` e sem metadado: não adivinha", async () => {
    const r = await resolveEditTarget(
      deps({ statement: "SELECT * FROM pedidos p JOIN clientes c ON c.id = p.cliente_id", resultColumns: ["id", "id"] }),
    );
    expect(r).toEqual({ kind: "error", message: t("edit.joinUnknownOrigin") });
  });
});

describe("resolveEditTarget — tabela única (comportamento de antes preservado)", () => {
  it("SELECT * sem metadado: mapa por nome, PK do catálogo", async () => {
    const r = await resolveEditTarget(deps({ statement: "SELECT * FROM pedidos", resultColumns: ["id", "total"] }));
    expect(r).toEqual({ kind: "ok", source: { namespace: "public", table: "pedidos", pk: ["id"] } });
  });

  it("sem PK (ClickHouse): a chave são todas as colunas", async () => {
    const r = await resolveEditTarget(
      deps({ driver: "clickhouse", statement: "SELECT * FROM log", resultColumns: ["ts", "msg"], defaultNamespace: () => "default" }),
    );
    expect(r).toEqual({ kind: "ok", source: { namespace: "default", table: "log", pk: ["ts", "msg"] } });
  });

  it("view: o metadado aponta a tabela base, mas o alvo continua o escrito no SQL", async () => {
    const r = await resolveEditTarget(
      deps({
        statement: "SELECT * FROM v_pedidos",
        resultColumns: ["id", "total"],
        describe: async () => [o("pedidos", "id"), o("pedidos", "total")],
        primaryKey: async () => [],
      }),
    );
    expect(r).toEqual({ kind: "ok", source: { namespace: "public", table: "v_pedidos", pk: ["id", "total"] } });
  });
});
