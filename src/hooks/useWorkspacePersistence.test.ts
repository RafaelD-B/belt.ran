import { describe, it, expect } from "vitest";
import { switchLive, type LiveWorkspaceState } from "../workspace";
import type { QueryTab } from "../types";

// Aba VIVA (conectada): o que importa aqui é o sessionId sobreviver ao alternar.
const liveTab = (id: string, sessionId: string | null): QueryTab =>
  ({
    id,
    kind: "query",
    title: id,
    profileId: "p1",
    sessionId,
    sql: "",
    executing: false,
    outcome: null,
    error: null,
    activeResultSet: 0,
    maxRows: 10000,
    runSeq: 0,
    source: null,
    plan: null,
    stream: null,
    color: null,
    groupId: null,
    autocommit: true,
    txnActive: false,
  }) as QueryTab;

describe("workspaces — alternar não encerra sessões", () => {
  it("volta ao workspace já aberto com as abas VIVAS (sessionId preservado)", () => {
    const wsA = "A";
    const wsB = "B";
    // B já foi aberto nesta sessão: tem uma aba conectada (sessionId "sessB").
    const stash: Record<string, LiveWorkspaceState> = {
      [wsB]: { tabs: [liveTab("b1", "sessB")], groups: [], activeTabId: "b1" },
    };
    // Estamos em A, com uma aba conectada (sessB não deve ser tocada).
    const current: LiveWorkspaceState = {
      tabs: [liveTab("a1", "sessA")],
      groups: [],
      activeTabId: "a1",
    };
    const out = switchLive(stash, wsA, current, wsB, undefined, new Set(["p1"]));
    // O alvo volta com a MESMA aba viva (mesma referência), sessão intacta.
    expect(out.restore.tabs[0].sessionId).toBe("sessB");
    expect(out.restore.tabs[0]).toBe(stash[wsB].tabs[0]);
    // O atual (A) foi guardado no stash com sua sessão viva.
    expect(out.stash[wsA].tabs[0].sessionId).toBe("sessA");
  });

  it("workspace nunca aberto nesta sessão restaura do salvo (desconectado) na 1ª vez", () => {
    const out = switchLive(
      {},
      "A",
      { tabs: [liveTab("a1", "sessA")], groups: [], activeTabId: "a1" },
      "C",
      { tabs: [{ id: "c1", title: "C1", profileId: "p1" }], activeTabId: "c1" },
      new Set(["p1"]),
    );
    // 1ª abertura: vem do salvo, desconectada (sessionId null) — esperado.
    expect(out.restore.tabs[0].id).toBe("c1");
    expect(out.restore.tabs[0].sessionId).toBeNull();
    // A continua vivo no stash.
    expect(out.stash["A"].tabs[0].sessionId).toBe("sessA");
  });
});
