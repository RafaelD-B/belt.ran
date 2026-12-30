import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

const execute = vi.fn();
vi.mock("../api", () => ({ execute: (...a: unknown[]) => execute(...a), describeColumns: async () => null }));

import { useGridEdit } from "./useGridEdit";
import { setLang } from "../i18n";
import type { QueryTab } from "../types";

const tab = {
  id: "t1",
  kind: "query",
  title: "eventos",
  profileId: "ch",
  sessionId: "s1",
  sql: "SELECT * FROM `analytics`.`t` LIMIT 1000",
  executing: false,
  outcome: null,
  error: null,
  activeResultSet: 0,
  maxRows: 1000,
  runSeq: 0,
  source: { namespace: "analytics", table: "t", pk: ["id", "name"] },
  plan: null,
  stream: null,
  color: null,
  groupId: null,
  autocommit: true,
  txnActive: false,
} as QueryTab;

const rs = (v: string) => ({ result_sets: [{ columns: [{ name: "c", type_name: "" }], rows: [[v]], truncated: false, affected_rows: null }], elapsed_ms: 1, messages: [], reconnected: false });

function setup(confirm: boolean) {
  const patchTab = vi.fn();
  const askConfirm = vi.fn(async () => confirm);
  const { result } = renderHook(() =>
    useGridEdit({
      tabs: [tab],
      activeTabId: "t1",
      profiles: [{ id: "ch", name: "analytics", driver: "clickhouse" } as never],
      explorerSessions: {},
      patchTab,
      newTab: vi.fn(),
      askConfirm,
      askPick: vi.fn(async () => 0),
    }),
  );
  return { result, patchTab, askConfirm };
}

const update = [{ pk: [{ col: "id", value: "2" }, { col: "name", value: "Bruno" }], set: [{ col: "name", value: "B2" }] }];

afterEach(cleanup);
beforeEach(() => {
  setLang("pt");
  execute.mockReset();
});

describe("useGridEdit — ClickHouse", () => {
  it("cancelar a confirmação não executa nada", async () => {
    const s = setup(false);
    await act(() => s.result.current.applyEdits(update, [], []));
    expect(s.askConfirm).toHaveBeenCalledWith("Aplicar no ClickHouse", expect.stringContaining("1 mudanças"), { confirmLabel: "Aplicar" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("linha que casa com mais de uma linha da tabela: nada é gravado", async () => {
    execute.mockResolvedValueOnce(rs("2"));
    const s = setup(true);
    await act(() => s.result.current.applyEdits(update, [], []));
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][1]).toBe("SELECT count() FROM `analytics`.`t` WHERE `id` = '2' AND `name` = 'Bruno'");
    const last = s.patchTab.mock.calls[s.patchTab.mock.calls.length - 1][1];
    expect(last.error).toMatch(/^Nada foi aplicado: uma linha editada corresponde a 2 linhas/);
  });

  it("linha única: um statement por vez (mutação síncrona) e recarrega", async () => {
    execute.mockResolvedValueOnce(rs("1")).mockResolvedValueOnce(rs("1")).mockResolvedValue(rs("ok"));
    const s = setup(true);
    await act(() => s.result.current.applyEdits(update, [[{ col: "id", value: "9" }]], []));
    const sqls = execute.mock.calls.map((c) => c[1]);
    expect(sqls).toEqual([
      "SELECT count() FROM `analytics`.`t` WHERE `id` = '2' AND `name` = 'Bruno'",
      "SELECT count() FROM `analytics`.`t` WHERE `id` = '9'",
      "ALTER TABLE `analytics`.`t` UPDATE `name` = 'B2' WHERE `id` = '2' AND `name` = 'Bruno' SETTINGS mutations_sync = 2;",
      "DELETE FROM `analytics`.`t` WHERE `id` = '9';",
      tab.sql,
    ]);
    expect(sqls.some((q) => /BEGIN|START TRANSACTION|COMMIT/.test(q))).toBe(false);
  });

  it("erro no meio para e diz quantas mudanças ficaram", async () => {
    execute
      .mockResolvedValueOnce(rs("1"))
      .mockResolvedValueOnce(rs("1"))
      .mockResolvedValueOnce(rs("ok"))
      .mockRejectedValueOnce(new Error("DELETE query is not supported"));
    const s = setup(true);
    await act(() => s.result.current.applyEdits(update, [[{ col: "id", value: "9" }]], []));
    const last = s.patchTab.mock.calls[s.patchTab.mock.calls.length - 1][1];
    expect(last.error).toMatch(/^1 de 2 mudanças aplicadas; parou no erro/);
    expect(last.error).toContain("DELETE query is not supported");
  });
});
