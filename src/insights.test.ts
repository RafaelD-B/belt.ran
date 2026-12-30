import { describe, it, expect } from "vitest";
import {
  pushSample,
  evaluateSample,
  reconcileAlerts,
  dismissAlert,
  diffAlerts,
  defaultRules,
  type Sample,
  type Alert,
} from "./insights";

const rules = defaultRules();
const sample = (metrics: Record<string, number>, over: Partial<Sample> = {}): Sample => ({
  at: 1000,
  metrics,
  ...over,
});

describe("pushSample", () => {
  it("ring buffer mantém o tamanho máximo, descartando a mais antiga", () => {
    let h: Sample[] = [];
    for (let i = 0; i < 5; i++) h = pushSample(h, sample({ x: i }, { at: i }), 3);
    expect(h).toHaveLength(3);
    expect(h.map((s) => s.at)).toEqual([2, 3, 4]); // as 3 mais recentes
  });
});

describe("evaluateSample", () => {
  it("amostra com falha não dispara regras", () => {
    const s = sample({ slowMs: 9999, blocks: 5, connPct: 0.99 }, { failed: true });
    expect(evaluateSample(s, rules)).toEqual([]);
  });

  it("dispara a regra ao cruzar o limite (e não dispara dentro do limite) — as 3 métricas", () => {
    // table-driven sobre as 3 regras padrão
    for (const r of rules) {
      const breach = r.op === ">" ? r.threshold + 1 : r.threshold; // > usa +1; >= usa o próprio limite
      const withinVal = r.threshold - 1;
      expect(evaluateSample(sample({ [r.metric]: breach }), rules)).toContain(r.id);
      expect(evaluateSample(sample({ [r.metric]: withinVal }), rules)).not.toContain(r.id);
    }
  });
});

describe("reconcileAlerts — ciclo de vida", () => {
  it("abre alerta para regra recém-disparada", () => {
    const next = reconcileAlerts([], ["slow-query"], rules, 2000);
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ ruleId: "slow-query", resolvedAt: null });
  });

  it("não reabre alerta para condição contínua (mesma regra segue aberta)", () => {
    const first = reconcileAlerts([], ["slow-query"], rules, 2000);
    const second = reconcileAlerts(first, ["slow-query"], rules, 3000);
    // ainda um único alerta aberto, o mesmo (não duplicou)
    expect(second.filter((a) => a.resolvedAt == null)).toHaveLength(1);
    expect(second[0].id).toBe(first[0].id);
  });

  it("resolve o alerta quando a condição some", () => {
    const first = reconcileAlerts([], ["slow-query"], rules, 2000);
    const gone = reconcileAlerts(first, [], rules, 4000);
    expect(gone[0].resolvedAt).toBe(4000);
    expect(gone.filter((a) => a.resolvedAt == null)).toHaveLength(0);
  });
});

describe("dismissAlert", () => {
  it("descartar remove o alerta do feed", () => {
    const list: Alert[] = reconcileAlerts([], ["blocks"], rules, 2000);
    const id = list[0].id;
    expect(dismissAlert(list, id)).toHaveLength(0);
  });
});

describe("diffAlerts — transições para notificação", () => {
  it("detecta alertas recém-abertos", () => {
    const next = reconcileAlerts([], ["slow-query"], rules, 2000);
    const { opened, resolved } = diffAlerts([], next);
    expect(opened.map((a) => a.ruleId)).toEqual(["slow-query"]);
    expect(resolved).toHaveLength(0);
    // já aberto → não conta como recém-aberto de novo
    const stay = reconcileAlerts(next, ["slow-query"], rules, 3000);
    expect(diffAlerts(next, stay).opened).toHaveLength(0);
  });

  it("detecta alertas recém-resolvidos (query longa terminou)", () => {
    const open = reconcileAlerts([], ["slow-query"], rules, 2000);
    const gone = reconcileAlerts(open, [], rules, 4000);
    const { opened, resolved } = diffAlerts(open, gone);
    expect(resolved.map((a) => a.ruleId)).toEqual(["slow-query"]);
    expect(opened).toHaveLength(0);
  });
});
