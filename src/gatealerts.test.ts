import { describe, expect, it } from "vitest";
import type { AgentAuditEntry } from "./agentaudit";
import { ALERT_BURST_CALLS, gateAlerts } from "./gatealerts";

const NOW = 10_000_000_000;
const MIN = 60_000;
const e = (agoMin: number, status: AgentAuditEntry["status"] = "ok", over: Partial<AgentAuditEntry> = {}): AgentAuditEntry => ({
  ts: NOW - agoMin * MIN, tool: "query", connection: "c", connection_id: "g1", driver: "postgres", query: "select 1", status, elapsed_ms: 1, ...over,
});
const gate = (over = {}) => ({ id: "g1", ...over });

describe("gateAlerts — bloqueios seguidos", () => {
  it("3 bloqueios seguidos recentes alertam", () => {
    const a = gateAlerts([e(1, "blocked"), e(2, "blocked"), e(3, "blocked")], [gate()], NOW);
    expect(a).toEqual([{ gateId: "g1", kind: "blockedStreak", n: 3 }]);
  });
  it("2 bloqueios não alertam", () => expect(gateAlerts([e(1, "blocked"), e(2, "blocked")], [gate()], NOW)).toEqual([]));
  it("uma chamada ok no meio quebra a sequência", () => {
    expect(gateAlerts([e(1, "blocked"), e(2, "ok"), e(3, "blocked"), e(4, "blocked")], [gate()], NOW)).toEqual([]);
  });
  it("conta só a sequência mais recente", () => {
    const a = gateAlerts([e(1, "blocked"), e(2, "blocked"), e(3, "blocked"), e(4, "blocked"), e(5, "ok")], [gate()], NOW);
    expect(a[0].n).toBe(4);
  });
  it("bloqueios antigos (fora da janela de 15 min) não alertam", () => {
    expect(gateAlerts([e(20, "blocked"), e(21, "blocked"), e(22, "blocked")], [gate()], NOW)).toEqual([]);
  });
  it("erros não são bloqueios", () => expect(gateAlerts([e(1, "error"), e(2, "error"), e(3, "error")], [gate()], NOW)).toEqual([]));
  it("só olha as chamadas do próprio Gate", () => {
    expect(gateAlerts([e(1, "blocked", { connection_id: "g2" }), e(2, "blocked", { connection_id: "g2" }), e(3, "blocked", { connection_id: "g2" })], [gate()], NOW)).toEqual([]);
  });
});

describe("gateAlerts — perto do limite por hora", () => {
  const many = (n: number, rows = 0) => Array.from({ length: n }, (_, i) => e(i % 50, "ok", { rows }));
  it("90% do limite de chamadas alerta", () => {
    const a = gateAlerts(many(9), [gate({ maxQueriesPerHour: 10 })], NOW);
    expect(a).toContainEqual({ gateId: "g1", kind: "nearLimit", n: 90 });
  });
  it("abaixo de 90% não alerta", () => expect(gateAlerts(many(8), [gate({ maxQueriesPerHour: 10 })], NOW)).toEqual([]));
  it("sem limite configurado nunca alerta por limite", () => expect(gateAlerts(many(500), [gate()], NOW).some((x) => x.kind === "nearLimit")).toBe(false));
  it("limite de linhas também conta", () => {
    const a = gateAlerts([e(1, "ok", { rows: 950 })], [gate({ maxRowsPerHour: 1000 })], NOW);
    expect(a[0]).toMatchObject({ kind: "nearLimit", n: 95 });
  });
  it("usa o pior dos dois limites", () => {
    const a = gateAlerts([e(1, "ok", { rows: 100 })], [gate({ maxQueriesPerHour: 1, maxRowsPerHour: 100_000 })], NOW);
    expect(a[0].n).toBe(100);
  });
  it("chamadas bloqueadas não entram no uso", () => {
    const blocked = Array.from({ length: 20 }, (_, i) => e(30 + i / 100, "blocked"));
    expect(gateAlerts(blocked, [gate({ maxQueriesPerHour: 10 })], NOW).some((x) => x.kind === "nearLimit")).toBe(false);
  });
  it("chamadas de mais de uma hora atrás não contam", () => {
    expect(gateAlerts([e(61, "ok"), e(62, "ok")], [gate({ maxQueriesPerHour: 2 })], NOW)).toEqual([]);
  });
});

describe("gateAlerts — rajada", () => {
  it(`${ALERT_BURST_CALLS} chamadas em 5 min alertam`, () => {
    const burst = Array.from({ length: ALERT_BURST_CALLS }, (_, i) => e(i / ALERT_BURST_CALLS * 4));
    expect(gateAlerts(burst, [gate()], NOW)).toContainEqual({ gateId: "g1", kind: "burst", n: ALERT_BURST_CALLS });
  });
  it("uma a menos não alerta", () => {
    const burst = Array.from({ length: ALERT_BURST_CALLS - 1 }, (_, i) => e(i / ALERT_BURST_CALLS * 4));
    expect(gateAlerts(burst, [gate()], NOW)).toEqual([]);
  });
  it("o mesmo volume espalhado em uma hora não é rajada", () => {
    const spread = Array.from({ length: ALERT_BURST_CALLS }, (_, i) => e(i));
    expect(gateAlerts(spread, [gate()], NOW).some((x) => x.kind === "burst")).toBe(false);
  });
});

describe("gateAlerts — vários Gates", () => {
  it("cada Gate tem os seus alertas", () => {
    const a = gateAlerts(
      [e(1, "blocked"), e(2, "blocked"), e(3, "blocked"), e(1, "ok", { connection_id: "g2" })],
      [gate(), { id: "g2" }],
      NOW,
    );
    expect(a.map((x) => x.gateId)).toEqual(["g1"]);
  });
  it("sem atividade, sem alertas", () => expect(gateAlerts([], [gate(), { id: "g2" }], NOW)).toEqual([]));
});

describe("alertas de segurança (isca e instrução injetada)", () => {
  const e = (ts: number, flags: string[], status: "ok" | "blocked" = "ok") =>
    ({ ts, connection: "g", connection_id: "g1", tool: "query", driver: "postgres", query: "x", status, elapsed_ms: 1, flags }) as never;
  const now = 10_000_000_000;
  it("isca tocada e instrução nos dados geram alerta (24 h), somando os N", () => {
    const entries = [e(now - 1000, ["tripwire"], "blocked"), e(now - 2000, ["injection:2"]), e(now - 3000, ["injection:1", "truncated:3"])];
    const a = gateAlerts(entries, [{ id: "g1" }], now);
    expect(a.find((x) => x.kind === "tripwire")?.n).toBe(1);
    expect(a.find((x) => x.kind === "injection")?.n).toBe(3);
  });
  it("não alerta sem marca nem fora da janela de 24 h", () => {
    expect(gateAlerts([e(now - 1000, [])], [{ id: "g1" }], now)).toEqual([]);
    expect(gateAlerts([e(now - 25 * 3_600_000, ["tripwire"])], [{ id: "g1" }], now)).toEqual([]);
  });
});
