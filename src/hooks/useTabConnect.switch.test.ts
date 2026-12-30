import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

const createSession = vi.fn();
const closeSession = vi.fn();
const execute = vi.fn();
vi.mock("../api", () => ({
  createSession: (...a: unknown[]) => createSession(...a),
  closeSession: (...a: unknown[]) => closeSession(...a),
  execute: (...a: unknown[]) => execute(...a),
}));

import { useTabConnect } from "./useTabConnect";
import { setLang, t } from "../i18n";
import type { ConnectionProfile, QueryTab } from "../types";

const profile = { id: "pg", name: "pg", driver: "postgres", host: "h", port: 5432, user: "u", password: "", database: "a", tls: "disable" } as ConnectionProfile;
const mkTab = (over: Partial<QueryTab> = {}): QueryTab =>
  ({ id: "t1", kind: "query", profileId: "pg", sessionId: "old", database: "a", currentDb: "a", executing: false, txnActive: false, connecting: null, ...over }) as QueryTab;
const probeOf = (db: string) => ({ result_sets: [{ columns: [], rows: [[db]], truncated: false, affected_rows: null }], elapsed_ms: 1, messages: [], reconnected: false });

function setup(tab: QueryTab) {
  const patchTab = vi.fn();
  const confirm = vi.fn(async () => true);
  const { result } = renderHook(() =>
    useTabConnect({
      tabs: [tab],
      profiles: [profile],
      patchTab,
      resolveProfile: async (p) => ({ ...p, password: "pw" }),
      ensureCatalog: vi.fn(),
      syncExplorerForTab: vi.fn(async () => {}),
      pendingRunRef: { current: new Map() },
    }),
  );
  return { result, patchTab, confirm };
}
const patches = (patchTab: ReturnType<typeof vi.fn>) => patchTab.mock.calls.map((c) => c[1] as Partial<QueryTab>);
const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(cleanup);
beforeEach(() => {
  setLang("pt");
  createSession.mockReset();
  closeSession.mockReset();
  execute.mockReset();
  execute.mockResolvedValue(probeOf("b"));
});

describe("useTabConnect — trocar de banco", () => {
  it("abre a sessão NO banco escolhido, fecha a antiga e mostra o banco que o servidor confirmou", async () => {
    createSession.mockResolvedValue("new");
    const s = setup(mkTab());
    await act(() => s.result.current.switchDatabase("t1", "b", s.confirm));
    await act(flush);
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ database: "b", password: "pw" }));
    expect(closeSession).toHaveBeenCalledWith("old"); // não vaza uma conexão por troca
    expect(execute).toHaveBeenCalledWith("new", "SELECT current_database()", 1);
    const p = patches(s.patchTab);
    expect(p.find((x) => x.sessionId === "new")).toMatchObject({ connecting: null, currentDb: undefined });
    expect(p.find((x) => x.currentDb === "b")).toBeTruthy();
    // enquanto conectava, a aba estava `connecting` (o Executar espera por isso)
    expect(p[0]).toMatchObject({ database: "b", connecting: expect.objectContaining({ name: "pg" }) });
  });

  it("a troca falha (banco inexistente): a sessão antiga continua viva e nada é fechado", async () => {
    createSession.mockRejectedValue(new Error('database "zzz" does not exist'));
    const s = setup(mkTab());
    await act(() => s.result.current.switchDatabase("t1", "zzz", s.confirm));
    expect(closeSession).not.toHaveBeenCalled();
    const p = patches(s.patchTab);
    expect(p.some((x) => "sessionId" in x)).toBe(false);
    expect(p[p.length - 1]).toMatchObject({ connecting: null, error: expect.stringContaining("zzz") });
  });

  it("sonda de uma sessão que já foi trocada de novo não vale (rótulo não volta ao banco anterior)", async () => {
    let release: (v: unknown) => void = () => {};
    execute.mockImplementationOnce(() => new Promise((r) => (release = r))); // sonda lenta da 1ª troca
    createSession.mockResolvedValueOnce("s-b").mockResolvedValueOnce("s-c");
    execute.mockResolvedValue(probeOf("c"));
    const s = setup(mkTab());
    await act(async () => {
      await s.result.current.reconnectTab("t1", undefined, "b");
      await s.result.current.reconnectTab("t1", undefined, "c");
    });
    await act(async () => {
      release(probeOf("b")); // a sonda antiga responde por último
      await flush();
    });
    const dbs = patches(s.patchTab).filter((x) => x.currentDb).map((x) => x.currentDb);
    expect(dbs).toEqual(["c"]);
  });

  it("SQL Server pergunta DB_NAME(); engines sem troca de banco não sondam", async () => {
    createSession.mockResolvedValue("n");
    const ms = { ...profile, driver: "sqlserver" } as ConnectionProfile;
    const patchTab = vi.fn();
    const { result } = renderHook(() =>
      useTabConnect({ tabs: [mkTab()], profiles: [ms], patchTab, resolveProfile: async (p) => p, ensureCatalog: vi.fn(), syncExplorerForTab: vi.fn(async () => {}), pendingRunRef: { current: new Map() } }),
    );
    await act(() => result.current.reconnectTab("t1", undefined, "x"));
    expect(execute).toHaveBeenCalledWith("n", "SELECT DB_NAME()", 1);
    execute.mockClear();
    const my = { ...profile, driver: "mysql" } as ConnectionProfile;
    const r2 = renderHook(() =>
      useTabConnect({ tabs: [mkTab()], profiles: [my], patchTab: vi.fn(), resolveProfile: async (p) => p, ensureCatalog: vi.fn(), syncExplorerForTab: vi.fn(async () => {}), pendingRunRef: { current: new Map() } }),
    );
    await act(() => r2.result.current.reconnectTab("t1"));
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("useTabConnect — switchDatabase: proteções", () => {
  it("o mesmo banco que já está em uso não reconecta (compara com o banco REAL, não o pedido)", async () => {
    const s = setup(mkTab({ database: undefined, currentDb: "loja" }));
    await act(() => s.result.current.switchDatabase("t1", "loja", s.confirm));
    expect(createSession).not.toHaveBeenCalled();
  });

  it("query rodando: recusa e explica (ela terminaria no banco antigo)", async () => {
    const s = setup(mkTab({ executing: true }));
    await act(() => s.result.current.switchDatabase("t1", "b", s.confirm));
    expect(createSession).not.toHaveBeenCalled();
    expect(patches(s.patchTab)[0]).toMatchObject({ error: t("tab.err.switchWhileRunning"), resultView: "messages" });
  });

  it("já está conectando: ignora o segundo pedido", async () => {
    const s = setup(mkTab({ connecting: { since: 1, name: "pg" } }));
    await act(() => s.result.current.switchDatabase("t1", "b", s.confirm));
    expect(createSession).not.toHaveBeenCalled();
  });

  it("transação aberta: pergunta; recusar mantém tudo, aceitar troca", async () => {
    createSession.mockResolvedValue("new");
    const s = setup(mkTab({ txnActive: true }));
    s.confirm.mockResolvedValueOnce(false);
    await act(() => s.result.current.switchDatabase("t1", "b", s.confirm));
    expect(s.confirm).toHaveBeenCalledWith(t("ctx.switchDb.title"), t("ctx.switchDb.txn"), expect.objectContaining({ danger: true }));
    expect(createSession).not.toHaveBeenCalled();
    s.confirm.mockResolvedValueOnce(true);
    await act(() => s.result.current.switchDatabase("t1", "b", s.confirm));
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(patches(s.patchTab).find((x) => x.sessionId === "new")).toMatchObject({ txnActive: false });
  });
});
