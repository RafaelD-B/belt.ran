import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const createSession = vi.fn();
const closeSession = vi.fn();
vi.mock("../api", () => ({
  createSession: (...a: unknown[]) => createSession(...a),
  closeSession: (...a: unknown[]) => closeSession(...a),
}));

import { useTabConnect } from "./useTabConnect";
import type { ConnectionProfile, QueryTab } from "../types";

const profile = { id: "p1", name: "erp-prod", driver: "postgres", host: "h", port: 5432, user: "u" } as ConnectionProfile;
const tab = { id: "t1", profileId: "p1", sessionId: null } as QueryTab;

/** Promessa que o teste resolve/rejeita quando quiser (conexão lenta). */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup() {
  const state: Partial<QueryTab> = {};
  const patchTab = vi.fn((_id: string, patch: Partial<QueryTab>) => Object.assign(state, patch));
  const pendingRunRef = { current: new Map<string, "statement" | "script">([["t1", "statement"]]) };
  const syncExplorerForTab = vi.fn().mockResolvedValue(undefined);
  const ensureCatalog = vi.fn();
  const hook = renderHook(() =>
    useTabConnect({
      tabs: [tab],
      profiles: [profile],
      patchTab,
      resolveProfile: async (p) => p,
      ensureCatalog,
      syncExplorerForTab,
      pendingRunRef,
    }),
  );
  return { hook, state, patchTab, pendingRunRef, syncExplorerForTab };
}

beforeEach(() => {
  createSession.mockReset();
  closeSession.mockReset();
});

describe("useTabConnect", () => {
  it("marca «conectando» durante a tentativa e aplica a sessão ao terminar", async () => {
    const d = deferred<string>();
    createSession.mockReturnValue(d.promise);
    const { hook, state, syncExplorerForTab } = setup();

    let done!: Promise<void>;
    act(() => {
      done = hook.result.current.reconnectTab("t1");
    });
    await vi.waitFor(() => expect(state.connecting).toMatchObject({ name: "erp-prod" }));
    expect(state.sessionId).toBeUndefined();

    await act(async () => {
      d.resolve("s1");
      await done;
    });
    expect(state).toMatchObject({ sessionId: "s1", connecting: null });
    expect(syncExplorerForTab).toHaveBeenCalledWith(profile);
  });

  it("falha: mostra o erro, sai de «conectando» e descarta a execução pendente", async () => {
    createSession.mockRejectedValue("timed out connecting to h:5432 after 20 s");
    const { hook, state, pendingRunRef } = setup();
    await act(async () => {
      await hook.result.current.reconnectTab("t1");
    });
    expect(state.error).toMatch(/timed out/);
    expect(state.connecting).toBeNull();
    expect(pendingRunRef.current.has("t1")).toBe(false);
  });

  it("cancelar: volta a desconectada e a sessão que chegar tarde é fechada, não aplicada", async () => {
    const d = deferred<string>();
    createSession.mockReturnValue(d.promise);
    const { hook, state, pendingRunRef } = setup();

    let done!: Promise<void>;
    act(() => {
      done = hook.result.current.reconnectTab("t1");
    });
    await vi.waitFor(() => expect(state.connecting).toBeTruthy());

    act(() => hook.result.current.cancelConnect("t1"));
    expect(state.connecting).toBeNull();
    expect(pendingRunRef.current.has("t1")).toBe(false); // nada roda depois

    await act(async () => {
      d.resolve("tarde");
      await done;
    });
    expect(closeSession).toHaveBeenCalledWith("tarde");
    expect(state.sessionId).toBeUndefined();
  });

  it("cancelar: erro que chegar depois não aparece na aba", async () => {
    const d = deferred<string>();
    createSession.mockReturnValue(d.promise);
    const { hook, state } = setup();
    let done!: Promise<void>;
    act(() => {
      done = hook.result.current.reconnectTab("t1");
    });
    await vi.waitFor(() => expect(state.connecting).toBeTruthy());
    act(() => hook.result.current.cancelConnect("t1"));
    await act(async () => {
      d.reject("boom");
      await done;
    });
    expect(state.error).toBeNull(); // continua sem erro: o que veio depois do cancelar é ignorado
  });

  it("uma nova tentativa substitui a anterior (só a mais recente vale)", async () => {
    const d1 = deferred<string>();
    const d2 = deferred<string>();
    createSession.mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise);
    const { hook, state } = setup();

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = hook.result.current.reconnectTab("t1");
    });
    act(() => {
      second = hook.result.current.reconnectTab("t1");
    });
    await act(async () => {
      d2.resolve("nova");
      await second;
    });
    await act(async () => {
      d1.resolve("velha");
      await first;
    });
    expect(state.sessionId).toBe("nova");
    expect(closeSession).toHaveBeenCalledWith("velha");
  });

  it("openSession funciona para aba que ainda não está em `tabs` (aba recém-criada)", async () => {
    createSession.mockResolvedValue("s9");
    const { hook, state } = setup();
    await act(async () => {
      await hook.result.current.openSession("nova-aba", profile);
    });
    expect(state.sessionId).toBe("s9");
  });
});
