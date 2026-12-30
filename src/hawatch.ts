// Vigia de alta disponibilidade (modo DBA): lógica pura. A cada checagem o vigia guarda
// um retrato (`HaSnapshot`) do cluster; comparar o retrato novo com o anterior gera os
// eventos (failover, nó caiu/voltou, atraso passou do limite…) que viram notificação.
// O histórico de atraso também nasce desses retratos.

import type { HaNode, LagUnit, Topo, TopoRole } from "./topoload";
import type { Notice } from "./topology";
import type { MessageKey } from "./i18n";

export interface HaSnapshot {
  at: number;
  ok: boolean;
  error?: string;
  cluster?: string;
  role?: TopoRole;
  nodes: HaNode[];
  lagUnit: LagUnit;
  notices: Notice[];
}

/** Limite de atraso por unidade; acima dele o nó entra em alerta. */
export type LagLimits = Record<LagUnit, number>;

export const DEFAULT_LIMITS: LagLimits = { bytes: 64 * 1024 * 1024, s: 60, tx: 1000 };

export type HaSeverity = "crit" | "warn" | "ok" | "info";
export type HaHealth = "ok" | "warn" | "crit" | "unknown";

export type HaEventKind =
  | "unreachable"
  | "reachable"
  | "failover"
  | "noPrimary"
  | "down"
  | "gone"
  | "recovered"
  | "lag"
  | "lagOk"
  | "notice"
  | "action";

export interface HaEventDraft {
  kind: HaEventKind;
  severity: HaSeverity;
  key: MessageKey;
  params?: Record<string, string>;
  node?: string;
}

export function snapshotOf(topo: Topo, at: number): HaSnapshot {
  return { at, ok: true, cluster: topo.cluster, role: topo.role, nodes: topo.nodes, lagUnit: topo.lagUnit, notices: topo.notices };
}

export function errorSnapshot(error: string, at: number, lagUnit: LagUnit = "bytes"): HaSnapshot {
  return { at, ok: false, error, nodes: [], lagUnit, notices: [] };
}

/** Nó primário/líder (o que recebe escrita); null quando não se vê nenhum. */
export function primaryOf(s: HaSnapshot | undefined): string | null {
  return s?.nodes.find((n) => n.role === "primary")?.name ?? null;
}

const overLimit = (n: HaNode, unit: LagUnit, limits: LagLimits) => n.lag != null && n.lag > limits[unit];

/** Semáforo do cluster: crítico (fora do ar / sem primário que existia), atenção (nó ruim,
 *  atraso alto, aviso), ok. `info` não pesa. */
export function healthOf(s: HaSnapshot | undefined, limits: LagLimits = DEFAULT_LIMITS): HaHealth {
  if (!s) return "unknown";
  if (!s.ok) return "crit";
  // Cluster sem primário (ou com o primário fora do normal) não aceita escrita.
  if (s.nodes.length > 1 && !s.nodes.some((n) => n.role === "primary" && n.healthy)) return "crit";
  if (s.nodes.some((n) => !n.healthy)) return "warn";
  if (s.nodes.some((n) => overLimit(n, s.lagUnit, limits))) return "warn";
  if (s.notices.some((x) => x.level === "warn")) return "warn";
  return "ok";
}

/** Maior atraso entre os nós (null se nenhum reporta). */
export function maxLag(s: HaSnapshot | undefined): number | null {
  const lags = (s?.nodes ?? []).map((n) => n.lag).filter((v): v is number => v != null);
  return lags.length ? Math.max(...lags) : null;
}

/**
 * Eventos entre retratos. `prev` = checagem anterior (para fora do ar/voltou);
 * `lastOk` = último retrato que deu certo (as mudanças de nó são medidas contra ele,
 * então um failover que aconteceu durante uma queda de rede também aparece).
 * Sem `lastOk` (primeira checagem) não há eventos de nó: o estado atual não é "mudança".
 */
export function diffSnapshots(
  prev: HaSnapshot | undefined,
  lastOk: HaSnapshot | undefined,
  next: HaSnapshot,
  limits: LagLimits = DEFAULT_LIMITS,
  formatLag: (v: number, unit: LagUnit) => string = (v) => String(v),
): HaEventDraft[] {
  const out: HaEventDraft[] = [];
  if (prev && prev.ok && !next.ok) {
    out.push({ kind: "unreachable", severity: "crit", key: "ha.ev.unreachable", params: { error: next.error ?? "" } });
  }
  if (prev && !prev.ok && next.ok) out.push({ kind: "reachable", severity: "ok", key: "ha.ev.reachable" });
  if (!next.ok || !lastOk) return out;

  const p0 = primaryOf(lastOk);
  const p1 = primaryOf(next);
  if (p0 && p1 && p0 !== p1) {
    out.push({ kind: "failover", severity: "crit", key: "ha.ev.failover", params: { from: p0, to: p1 }, node: p1 });
  } else if (p0 && !p1) {
    out.push({ kind: "noPrimary", severity: "crit", key: "ha.ev.noPrimary", params: { node: p0 } });
  }

  const before = new Map(lastOk.nodes.map((n) => [n.name, n]));
  const after = new Map(next.nodes.map((n) => [n.name, n]));
  for (const [name, a] of before) {
    const b = after.get(name);
    if (!b) {
      if (a.healthy) out.push({ kind: "gone", severity: "crit", key: "ha.ev.gone", params: { node: name }, node: name });
      continue;
    }
    if (a.healthy && !b.healthy) {
      out.push({ kind: "down", severity: "crit", key: "ha.ev.down", params: { node: name, state: b.state || "?" }, node: name });
    }
  }
  for (const [name, b] of after) {
    const a = before.get(name);
    if (b.healthy && a && !a.healthy) {
      out.push({ kind: "recovered", severity: "ok", key: "ha.ev.recovered", params: { node: name }, node: name });
    }
    if (a && a.healthy && !b.healthy) continue; // já avisado como «caiu»
    const unit = next.lagUnit;
    const wasOver = !!a && lastOk.lagUnit === unit && overLimit(a, unit, limits);
    const isOver = overLimit(b, unit, limits);
    if (isOver && !wasOver) {
      out.push({ kind: "lag", severity: "warn", key: "ha.ev.lag", params: { node: name, lag: formatLag(b.lag!, unit) }, node: name });
    } else if (!isOver && wasOver) {
      out.push({ kind: "lagOk", severity: "ok", key: "ha.ev.lagOk", params: { node: name }, node: name });
    }
  }

  const seen = new Set(lastOk.notices.map((n) => n.text));
  for (const n of next.notices) {
    if (n.level === "warn" && !seen.has(n.text)) out.push({ kind: "notice", severity: "warn", key: "ha.ev.notice", params: { text: n.text } });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Histórico de atraso

/** Pontos [instante, atraso] por nó, numa unidade só. */
export interface LagHistory {
  unit: LagUnit;
  series: Record<string, Array<[number, number]>>;
}

export const HISTORY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Pontos mais próximos que isso viram um só (a aba aberta e o vigia não duplicam). */
export const HISTORY_MIN_STEP_MS = 10_000;

/** Acrescenta os atrasos do retrato ao histórico (descarta o que passou de 24 h). */
export function appendHistory(h: LagHistory | undefined, s: HaSnapshot, maxAgeMs = HISTORY_MAX_AGE_MS): LagHistory {
  // Trocar de unidade (ex.: MySQL clássico → Group Replication) começa um histórico novo.
  const base: LagHistory = h && h.unit === s.lagUnit ? h : { unit: s.lagUnit, series: {} };
  if (!s.ok) return base;
  const cutoff = s.at - maxAgeMs;
  const series: LagHistory["series"] = {};
  for (const [name, pts] of Object.entries(base.series)) {
    const kept = pts.filter(([at]) => at >= cutoff);
    if (kept.length) series[name] = kept;
  }
  for (const n of s.nodes) {
    if (n.lag == null) continue;
    const pts = series[n.name] ?? [];
    const last = pts[pts.length - 1];
    if (last && s.at - last[0] < HISTORY_MIN_STEP_MS) continue;
    series[n.name] = [...pts, [s.at, n.lag]];
  }
  return { unit: base.unit, series };
}

/** Recorte da janela (ex.: última hora) para o gráfico. */
export function historyWindow(h: LagHistory | undefined, now: number, windowMs: number): LagHistory | undefined {
  if (!h) return undefined;
  const from = now - windowMs;
  const series: LagHistory["series"] = {};
  for (const [name, pts] of Object.entries(h.series)) {
    const kept = pts.filter(([at]) => at >= from);
    if (kept.length) series[name] = kept;
  }
  return { unit: h.unit, series };
}
