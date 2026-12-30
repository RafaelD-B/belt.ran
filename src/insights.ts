import type { MessageKey } from "./i18n";
// Motor puro do monitor de insights/alertas (sem React, sem SQL) — testável.
// A UI amostra métricas em intervalo (via as queries do MONITOR), empurra no
// ring buffer e concilia os alertas com as regras. Nada aqui roda queries.

export interface Sample {
  /** epoch ms da coleta. */
  at: number;
  /** métrica → valor (ex.: { connPct: 0.9, slowMs: 8200, blocks: 1 }). */
  metrics: Record<string, number>;
  /** a coleta falhou (banco fora/erro) — não avalia regras. */
  failed?: boolean;
  /** contexto para o detalhe do alerta (ex.: texto da query lenta). */
  context?: Record<string, string>;
}

export type Op = ">" | ">=" | "<" | "<=" | "==";
export type Severity = "info" | "warn" | "crit";

export interface AlertRule {
  id: string;
  metric: string;
  op: Op;
  threshold: number;
  /** Chave i18n do rótulo (traduzida ao exibir). */
  label: MessageKey;
  severity: Severity;
}

export interface Alert {
  /** único: `${ruleId}@${openedAt}`. */
  id: string;
  ruleId: string;
  label: MessageKey;
  severity: Severity;
  openedAt: number;
  /** null enquanto aberto; epoch ms quando a condição some. */
  resolvedAt: number | null;
  detail: string;
}

export const DEFAULT_MAX_SAMPLES = 360; // ~1 h a 10 s

/** Regras de atenção padrão do V1. Limites default (open question 1 do plano). */
export function defaultRules(): AlertRule[] {
  return [
    { id: "slow-query", metric: "slowMs", op: ">", threshold: 5000, label: "insights.rule.slowQuery", severity: "warn" },
    { id: "blocks", metric: "blocks", op: ">", threshold: 0, label: "insights.rule.blocks", severity: "crit" },
    { id: "high-conns", metric: "connPct", op: ">=", threshold: 0.8, label: "insights.rule.highConns", severity: "warn" },
  ];
}

/** Anexa uma amostra, mantendo no máximo `max` (descarta a mais antiga). */
export function pushSample(history: Sample[], sample: Sample, max = DEFAULT_MAX_SAMPLES): Sample[] {
  const next = [...history, sample];
  return next.length > max ? next.slice(next.length - max) : next;
}

function cmp(v: number, op: Op, t: number): boolean {
  switch (op) {
    case ">": return v > t;
    case ">=": return v >= t;
    case "<": return v < t;
    case "<=": return v <= t;
    case "==": return v === t;
  }
}

/** IDs das regras violadas por esta amostra. Amostra com falha não dispara nada. */
export function evaluateSample(sample: Sample, rules: readonly AlertRule[]): string[] {
  if (sample.failed) return [];
  const out: string[] = [];
  for (const r of rules) {
    const v = sample.metrics[r.metric];
    if (v == null) continue;
    if (cmp(v, r.op, r.threshold)) out.push(r.id);
  }
  return out;
}

/**
 * Concilia os alertas com as regras disparadas nesta amostra:
 * - regra recém-disparada → abre um alerta (um por regra, sem duplicar)
 * - regra que continua disparada → mantém o alerta aberto (não reabre → sem spam)
 * - regra que parou de disparar → marca o alerta como resolvido
 * Alertas resolvidos permanecem na lista (o feed mostra o histórico recente).
 * Função pura: não muta os alertas recebidos.
 */
export function reconcileAlerts(
  open: Alert[],
  firedIds: string[],
  rules: readonly AlertRule[],
  at: number,
  detailFor: (ruleId: string) => string = () => "",
): Alert[] {
  const fired = new Set(firedIds);
  const result: Alert[] = open.map((a) =>
    a.resolvedAt == null && !fired.has(a.ruleId) ? { ...a, resolvedAt: at } : a,
  );
  const stillOpen = new Set(result.filter((a) => a.resolvedAt == null).map((a) => a.ruleId));
  for (const id of firedIds) {
    if (stillOpen.has(id)) continue; // já aberto → não reabre
    const rule = rules.find((r) => r.id === id);
    if (!rule) continue;
    result.push({
      id: `${id}@${at}`,
      ruleId: id,
      label: rule.label,
      severity: rule.severity,
      openedAt: at,
      resolvedAt: null,
      detail: detailFor(id),
    });
    stillOpen.add(id);
  }
  return result;
}

/** Remove um alerta do feed pelo id. */
export function dismissAlert(list: Alert[], id: string): Alert[] {
  return list.filter((a) => a.id !== id);
}

/**
 * Transições entre duas reconciliações, para decidir o que notificar:
 * - `opened`: alertas que passaram a existir abertos (id novo e não resolvido)
 * - `resolved`: alertas que estavam abertos e agora estão resolvidos
 *   (um alerta "consulta lenta" aqui significa que a query longa terminou).
 * Pura: só compara as duas listas por id.
 */
export function diffAlerts(prev: Alert[], next: Alert[]): { opened: Alert[]; resolved: Alert[] } {
  const prevById = new Map(prev.map((a) => [a.id, a]));
  const opened: Alert[] = [];
  const resolved: Alert[] = [];
  for (const a of next) {
    const before = prevById.get(a.id);
    if (a.resolvedAt == null) {
      if (!before) opened.push(a);
    } else if (before && before.resolvedAt == null) {
      resolved.push(a);
    }
  }
  return { opened, resolved };
}
