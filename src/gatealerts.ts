// Alertas de comportamento estranho de um agente num Gate, calculados da auditoria (puro).
// Regras: (0) isca tocada / instrução injetada nos dados; (1) bloqueios seguidos; (2) perto do limite por hora; (3) rajada.

import type { AgentAuditEntry } from "./agentaudit";
import type { Gate } from "./gates";

export type GateAlertKind = "tripwire" | "injection" | "blockedStreak" | "nearLimit" | "burst";

export interface GateAlert {
  gateId: string;
  kind: GateAlertKind;
  /** Número que ilustra o alerta (bloqueios seguidos, % do limite, chamadas na janela). */
  n: number;
}

export const ALERT_STREAK = 3;
export const ALERT_STREAK_WINDOW_MS = 15 * 60_000;
export const ALERT_NEAR_LIMIT = 0.9;
export const ALERT_BURST_CALLS = 60;
export const ALERT_BURST_WINDOW_MS = 5 * 60_000;
export const ALERT_SECURITY_WINDOW_MS = 24 * 3_600_000;
const HOUR = 3_600_000;

/** Quantas vezes a marca (`tripwire`, `injection:N`…) aparece nas entradas — `injection:N` soma os N. */
function flagCount(entries: AgentAuditEntry[], name: string): number {
  let n = 0;
  for (const e of entries) {
    for (const f of e.flags ?? []) {
      if (f === name) n += 1;
      else if (f.startsWith(`${name}:`)) n += Number(f.slice(name.length + 1)) || 1;
    }
  }
  return n;
}

/** Alertas ativos agora, no máximo um por tipo e por Gate (mais grave primeiro: bloqueios, limite, rajada). */
export function gateAlerts(entries: AgentAuditEntry[], gates: Pick<Gate, "id" | "maxQueriesPerHour" | "maxRowsPerHour">[], now: number): GateAlert[] {
  const out: GateAlert[] = [];
  for (const g of gates) {
    const mine = entries.filter((e) => e.connection_id === g.id).sort((a, b) => b.ts - a.ts); // mais nova primeiro

    // 0) sinais de segurança (24 h): a isca foi tocada, ou os dados trouxeram «instruções para uma IA»
    const recent = mine.filter((e) => now - e.ts <= ALERT_SECURITY_WINDOW_MS);
    const trip = flagCount(recent, "tripwire");
    if (trip > 0) out.push({ gateId: g.id, kind: "tripwire", n: trip });
    const inj = flagCount(recent, "injection");
    if (inj > 0) out.push({ gateId: g.id, kind: "injection", n: inj });

    // 1) as últimas chamadas seguidas foram todas BLOQUEADAS (recentes)
    let streak = 0;
    for (const e of mine) {
      if (now - e.ts > ALERT_STREAK_WINDOW_MS) break;
      if (e.status !== "blocked") break;
      streak += 1;
    }
    if (streak >= ALERT_STREAK) out.push({ gateId: g.id, kind: "blockedStreak", n: streak });

    // 2) perto do limite por hora (só chamadas que contam: bloqueadas não entram no uso)
    const hour = mine.filter((e) => now - e.ts <= HOUR && e.status !== "blocked");
    const q = g.maxQueriesPerHour ? hour.length / g.maxQueriesPerHour : 0;
    const r = g.maxRowsPerHour ? hour.reduce((s, e) => s + (e.rows ?? 0), 0) / g.maxRowsPerHour : 0;
    const worst = Math.max(q, r);
    if (worst >= ALERT_NEAR_LIMIT) out.push({ gateId: g.id, kind: "nearLimit", n: Math.round(worst * 100) });

    // 3) rajada
    const burst = mine.filter((e) => now - e.ts <= ALERT_BURST_WINDOW_MS).length;
    if (burst >= ALERT_BURST_CALLS) out.push({ gateId: g.id, kind: "burst", n: burst });
  }
  return out;
}
