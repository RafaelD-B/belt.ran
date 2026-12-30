import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

const execute = vi.fn();
const getPrimaryKey = vi.fn();
vi.mock("../api", () => ({ execute: (...a: unknown[]) => execute(...a), describeColumns: async () => null }));
vi.mock("../catalog", () => ({
  getPrimaryKey: (...a: unknown[]) => getPrimaryKey(...a),
  completionCatalogFor: () => null,
}));

import { useGridEdit } from "./useGridEdit";
import { t } from "../i18n";
import { setLang } from "../i18n";
import type { QueryOutcome, QueryTab } from "../types";

const set = (col: string, v: string) => ({
  columns: [{ name: col, type_name: "text" }],
  rows: [[v]],
  truncated: false,
  affected_rows: null,
});
const outcome = (...sets: ReturnType<typeof set>[]): QueryOutcome => ({ result_sets: sets, elapsed_ms: 1, messages: [], reconnected: false });

const SCRIPT = "SELECT * FROM clientes;\nSELECT * FROM pedidos;";

const mkTab = (over: Partial<QueryTab>): QueryTab =>
  ({
    id: "t1", kind: "query", title: "q", profileId: "pg", sessionId: "s1",
    sql: SCRIPT, ranSql: SCRIPT, executing: false,
    outcome: outcome(set("id", "c1"), set("id", "p1")),
    error: null, activeResultSet: 1, maxRows: 1000, runSeq: 0, source: null, plan: null, stream: null,
    color: null, groupId: null, autocommit: true, txnActive: false, ...over,
  }) as QueryTab;

function setup(tab: QueryTab) {
  const patchTab = vi.fn();
  const askConfirm = vi.fn(async () => true);
  const { result } = renderHook(() =>
    useGridEdit({
      tabs: [tab],
      activeTabId: "t1",
      profiles: [{ id: "pg", name: "pg", driver: "postgres", database: "loja" } as never],
      explorerSessions: {},
      patchTab,
      newTab: vi.fn(),
      askConfirm,
      askPick: vi.fn(async () => 0),
    }),
  );
  return { result, patchTab, askConfirm };
}

afterEach(cleanup);
beforeEach(() => {
  setLang("pt");
  execute.mockReset();
  getPrimaryKey.mockReset();
  getPrimaryKey.mockResolvedValue(["id"]);
});

describe("useGridEdit — vários SELECTs no texto", () => {
  it("o relato: o resultado ativo é o 2º → a edição é de `pedidos`, não de `clientes`", async () => {
    const s = setup(mkTab({ activeResultSet: 1 }));
    await act(() => s.result.current.enableGridEdit());
    expect(getPrimaryKey).toHaveBeenCalledWith("s1", "postgres", "public", "pedidos");
    expect(s.patchTab).toHaveBeenCalledWith("t1", {
      source: { namespace: "public", table: "pedidos", pk: ["id"], sql: "SELECT * FROM pedidos", resultSet: 1 },
    });
  });

  it("o 1º resultado continua indo para `clientes`", async () => {
    const s = setup(mkTab({ activeResultSet: 0 }));
    await act(() => s.result.current.enableGridEdit());
    expect(s.patchTab.mock.calls[0][1].source).toMatchObject({ table: "clientes", resultSet: 0 });
  });

  it("depois de aplicar, recarrega SÓ o SELECT editado e mantém os outros resultados e o resultado ativo", async () => {
    const source = { namespace: "public", table: "pedidos", pk: ["id"], sql: "SELECT * FROM pedidos", resultSet: 1 };
    const s = setup(mkTab({ source, activeResultSet: 1 }));
    execute.mockResolvedValueOnce(outcome()).mockResolvedValueOnce(outcome(set("id", "p1-NOVO")));
    await act(() => s.result.current.applyEdits([{ pk: [{ col: "id", value: "p1" }], set: [{ col: "id", value: "p2" }] }], [], []));
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[0][1]).toMatch(/UPDATE "public"\."pedidos"/);
    expect(execute.mock.calls[1][1]).toBe("SELECT * FROM pedidos"); // não o script inteiro (não reexecuta `clientes`)
    const patch = s.patchTab.mock.calls[s.patchTab.mock.calls.length - 1][1];
    expect(patch.activeResultSet).toBe(1);
    expect(patch.outcome.result_sets).toHaveLength(2);
    expect(patch.outcome.result_sets[0].rows[0][0]).toBe("c1"); // o outro resultado não foi tocado
    expect(patch.outcome.result_sets[1].rows[0][0]).toBe("p1-NOVO");
  });

  it("aba aberta pelo explorer (sem `source.sql`): recarrega o SELECT da aba, como antes", async () => {
    const source = { namespace: "public", table: "pedidos", pk: ["id"] };
    const s = setup(mkTab({ source, sql: "SELECT * FROM pedidos LIMIT 100", ranSql: undefined, activeResultSet: 0, outcome: outcome(set("id", "p1")) }));
    execute.mockResolvedValueOnce(outcome()).mockResolvedValueOnce(outcome(set("id", "p9")));
    await act(() => s.result.current.applyEdits([{ pk: [{ col: "id", value: "p1" }], set: [{ col: "id", value: "p2" }] }], [], []));
    expect(execute.mock.calls[1][1]).toBe("SELECT * FROM pedidos LIMIT 100");
    expect(s.patchTab.mock.calls[s.patchTab.mock.calls.length - 1][1].activeResultSet).toBe(0);
  });

  it("não dá para saber qual comando gerou o resultado: avisa em vez de editar a tabela errada", async () => {
    const s = setup(mkTab({ ranSql: "SELECT * FROM a; SELECT * FROM b; SELECT * FROM c;", outcome: outcome(set("id", "x")), activeResultSet: 0 }));
    await act(() => s.result.current.enableGridEdit());
    expect(getPrimaryKey).not.toHaveBeenCalled();
    expect(s.askConfirm).toHaveBeenCalledWith(t("edit.title"), t("edit.ambiguous"), expect.anything());
    expect(s.patchTab).not.toHaveBeenCalled();
  });

  it("sem `ranSql` (aba restaurada), usa o texto da aba com o mesmo critério", async () => {
    const s = setup(mkTab({ ranSql: undefined, activeResultSet: 1 }));
    await act(() => s.result.current.enableGridEdit());
    expect(s.patchTab.mock.calls[0][1].source).toMatchObject({ table: "pedidos" });
  });
});
