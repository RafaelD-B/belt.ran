import { describe, it, expect, vi, beforeEach } from "vitest";

const notify = vi.fn(async (_title: string, _body: string) => {});
vi.mock("./notify", () => ({ notify: (title: string, body: string) => notify(title, body), ensureNotifyPermission: async () => true }));
vi.mock("./api", () => ({ readAppStore: async () => "", writeAppStore: async () => {}, createSession: async () => "s1" }));

import { getHaState, recordSnapshot, recordAction, resetHaStoreForTests, setNotify, setWatched, requestTopology, takeTopologyRequest, MAX_EVENTS } from "./hastore";
import { errorSnapshot, type HaSnapshot } from "./hawatch";
import type { HaNode } from "./topoload";

const p = { id: "p1", name: "prod" };
const node = (name: string, role: HaNode["role"]): HaNode => ({ name, role, state: "ok", healthy: true, lag: 0, local: false });
const snap = (at: number, primary: string): HaSnapshot => ({
  at,
  ok: true,
  nodes: [node("a", primary === "a" ? "primary" : "replica"), node("b", primary === "b" ? "primary" : "replica")],
  lagUnit: "bytes",
  notices: [],
});

beforeEach(() => {
  resetHaStoreForTests();
  notify.mockClear();
});

describe("hastore", () => {
  it("vigia: failover vira evento + notificação; a aba aberta (sem events) só alimenta o histórico", () => {
    recordSnapshot(p, snap(0, "a"), { events: true });
    expect(getHaState().events).toEqual([]);
    const ev = recordSnapshot(p, snap(30_000, "b"), { events: true });
    expect(ev.map((e) => e.kind)).toEqual(["failover"]);
    expect(getHaState().events[0]).toEqual(expect.objectContaining({ profileId: "p1", profileName: "prod", severity: "crit" }));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toContain("prod");

    recordSnapshot(p, snap(60_000, "a"));
    expect(getHaState().events).toHaveLength(1);
    expect(getHaState().history.p1.series.b.length).toBe(3);
  });

  it("queda: lastOk fica no último retrato bom", () => {
    recordSnapshot(p, snap(0, "a"), { events: true });
    recordSnapshot(p, errorSnapshot("refused", 30_000), { events: true });
    const st = getHaState().status.p1;
    expect(st.last!.ok).toBe(false);
    expect(st.lastOk!.at).toBe(0);
    expect(getHaState().events.map((e) => e.kind)).toEqual(["unreachable"]);
  });

  it("notificações podem ser desligadas; o registro continua", () => {
    setNotify(false);
    recordSnapshot(p, snap(0, "a"), { events: true });
    recordSnapshot(p, snap(30_000, "b"), { events: true });
    expect(notify).not.toHaveBeenCalled();
    expect(getHaState().events).toHaveLength(1);
  });

  it("vigiar/parar de vigiar; parar limpa o status", () => {
    setWatched("p1", true);
    setWatched("p1", true);
    expect(getHaState().config.watched).toEqual(["p1"]);
    recordSnapshot(p, snap(0, "a"));
    setWatched("p1", false);
    expect(getHaState().config.watched).toEqual([]);
    expect(getHaState().status.p1).toBeUndefined();
  });

  it("registro de ações e teto de eventos", () => {
    for (let i = 0; i < MAX_EVENTS + 5; i++) recordAction(p, `ação ${i}`, true);
    expect(getHaState().events).toHaveLength(MAX_EVENTS);
    expect(getHaState().events[getHaState().events.length - 1].text).toContain(`ação ${MAX_EVENTS + 4}`);
  });

  it("pedido de abrir a Topologia é consumido uma vez, só pelo perfil certo", () => {
    requestTopology("p1");
    expect(takeTopologyRequest("p2")).toBe(false);
    expect(takeTopologyRequest("p1")).toBe(true);
    expect(takeTopologyRequest("p1")).toBe(false);
  });
});
