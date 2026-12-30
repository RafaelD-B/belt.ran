import { describe, it, expect } from "vitest";
import {
  appendHistory,
  diffSnapshots,
  errorSnapshot,
  healthOf,
  historyWindow,
  maxLag,
  primaryOf,
  DEFAULT_LIMITS,
  HISTORY_MAX_AGE_MS,
  type HaSnapshot,
} from "./hawatch";
import type { HaNode } from "./topoload";

const node = (name: string, role: HaNode["role"], extra: Partial<HaNode> = {}): HaNode => ({
  name,
  role,
  state: "ok",
  healthy: true,
  lag: role === "primary" ? null : 0,
  local: false,
  ...extra,
});

const snap = (at: number, nodes: HaNode[], extra: Partial<HaSnapshot> = {}): HaSnapshot => ({
  at,
  ok: true,
  nodes,
  lagUnit: "bytes",
  notices: [],
  ...extra,
});

const kinds = (prev: HaSnapshot | undefined, lastOk: HaSnapshot | undefined, next: HaSnapshot) =>
  diffSnapshots(prev, lastOk, next).map((e) => [e.kind, e.node ?? null]);

describe("diffSnapshots", () => {
  const base = snap(1, [node("a", "primary"), node("b", "replica"), node("c", "replica")]);

  it("primeira checagem não gera eventos de nó (estado atual não é mudança)", () => {
    expect(kinds(undefined, undefined, base)).toEqual([]);
  });

  it("failover: o primário mudou", () => {
    const next = snap(2, [node("a", "replica"), node("b", "primary"), node("c", "replica")]);
    expect(kinds(base, base, next)).toEqual([["failover", "b"]]);
    expect(diffSnapshots(base, base, next)[0].params).toEqual({ from: "a", to: "b" });
  });

  it("nó caiu, sumiu e voltou", () => {
    const down = snap(2, [node("a", "primary"), node("b", "replica", { healthy: false, state: "RECOVERING" })]);
    expect(kinds(base, base, down)).toEqual([
      ["down", "b"],
      ["gone", "c"],
    ]);
    const back = snap(3, [node("a", "primary"), node("b", "replica"), node("c", "replica")]);
    expect(kinds(down, down, back)).toEqual([["recovered", "b"]]);
  });

  it("sem primário visível depois de ter tido um", () => {
    const next = snap(2, [node("b", "replica"), node("c", "replica")]);
    expect(kinds(base, base, next)[0]).toEqual(["noPrimary", null]);
  });

  it("atraso cruzando o limite (para cima e de volta), sem repetir enquanto continua alto", () => {
    const big = DEFAULT_LIMITS.bytes + 1;
    const high = snap(2, [node("a", "primary"), node("b", "replica", { lag: big }), node("c", "replica")]);
    expect(kinds(base, base, high)).toEqual([["lag", "b"]]);
    const stillHigh = snap(3, high.nodes);
    expect(kinds(high, high, stillHigh)).toEqual([]);
    expect(kinds(stillHigh, stillHigh, base)).toEqual([["lagOk", "b"]]);
  });

  it("fora do ar e de volta; mudanças durante a queda são medidas contra o último retrato bom", () => {
    const err = errorSnapshot("connection refused", 2);
    expect(kinds(base, base, err)).toEqual([["unreachable", null]]);
    const after = snap(3, [node("a", "replica"), node("b", "primary"), node("c", "replica")]);
    expect(kinds(err, base, after)).toEqual([
      ["reachable", null],
      ["failover", "b"],
    ]);
  });

  it("aviso novo (ex.: backup) vira evento; info e avisos repetidos não", () => {
    const next = snap(2, base.nodes, {
      notices: [
        { level: "warn", text: "loja: sem backup" },
        { level: "info", text: "arquivamento off" },
      ],
    });
    expect(kinds(base, base, next)).toEqual([["notice", null]]);
    expect(kinds(next, next, snap(3, base.nodes, { notices: next.notices }))).toEqual([]);
  });
});

describe("healthOf", () => {
  it("semáforo do cluster", () => {
    expect(healthOf(undefined)).toBe("unknown");
    expect(healthOf(errorSnapshot("x", 1))).toBe("crit");
    expect(healthOf(snap(1, [node("a", "primary"), node("b", "replica")]))).toBe("ok");
    expect(healthOf(snap(1, [node("a", "primary"), node("b", "replica", { healthy: false })]))).toBe("warn");
    expect(healthOf(snap(1, [node("a", "primary", { healthy: false }), node("b", "replica")]))).toBe("crit");
    expect(healthOf(snap(1, [node("a", "replica"), node("b", "replica")]))).toBe("crit");
    expect(healthOf(snap(1, [node("a", "primary"), node("b", "replica", { lag: DEFAULT_LIMITS.bytes * 2 })]))).toBe("warn");
    // nó isolado (réplica vista de si mesma) não é "sem primário"
    expect(healthOf(snap(1, [node("me", "replica", { local: true })]))).toBe("ok");
    expect(healthOf(snap(1, [node("a", "primary")], { notices: [{ level: "info", text: "x" }] }))).toBe("ok");
    expect(healthOf(snap(1, [node("a", "primary")], { notices: [{ level: "warn", text: "x" }] }))).toBe("warn");
  });

  it("primaryOf / maxLag", () => {
    const s = snap(1, [node("a", "primary"), node("b", "replica", { lag: 10 }), node("c", "replica", { lag: 30 })]);
    expect(primaryOf(s)).toBe("a");
    expect(maxLag(s)).toBe(30);
    expect(maxLag(snap(1, [node("a", "primary")]))).toBeNull();
  });
});

describe("histórico de atraso", () => {
  it("acumula por nó, junta pontos próximos e descarta o que passou de 24 h", () => {
    let h = appendHistory(undefined, snap(0, [node("a", "primary"), node("b", "replica", { lag: 5 })]));
    h = appendHistory(h, snap(5_000, [node("b", "replica", { lag: 6 })])); // < 10 s: ignorado
    h = appendHistory(h, snap(30_000, [node("b", "replica", { lag: 7 })]));
    expect(h.series).toEqual({ b: [[0, 5], [30_000, 7]] });
    h = appendHistory(h, snap(HISTORY_MAX_AGE_MS + 20_000, [node("b", "replica", { lag: 8 })]));
    expect(h.series.b).toEqual([[30_000, 7], [HISTORY_MAX_AGE_MS + 20_000, 8]]);
  });

  it("trocar de unidade começa do zero; erro não acrescenta ponto", () => {
    const h = appendHistory(undefined, snap(0, [node("b", "replica", { lag: 5 })]));
    expect(appendHistory(h, errorSnapshot("x", 60_000))).toBe(h);
    const tx = appendHistory(h, snap(60_000, [node("b", "replica", { lag: 2 })], { lagUnit: "tx" }));
    expect(tx).toEqual({ unit: "tx", series: { b: [[60_000, 2]] } });
  });

  it("janela do gráfico", () => {
    const h = { unit: "s" as const, series: { b: [[0, 1], [50, 2], [100, 3]] as Array<[number, number]> } };
    expect(historyWindow(h, 100, 60)!.series.b).toEqual([[50, 2], [100, 3]]);
    expect(historyWindow(undefined, 100, 60)).toBeUndefined();
  });
});
