/**
 * Medição leve de tempos (conexão, catálogo) para diagnosticar lentidão em
 * banco remoto sem adivinhar. Guarda as últimas medidas em memória; no console
 * do app: `__beltranPerf()` lista, `__beltranPerf.resumo()` agrega por rótulo.
 */

export interface PerfEntry {
  label: string;
  ms: number;
  /** Contexto livre (ex.: engine, host) — nunca senha/credencial. */
  info?: string;
  at: number;
}

const MAX = 300;
const entries: PerfEntry[] = [];

export function perfRecord(label: string, ms: number, info?: string): void {
  entries.push({ label, ms: Math.round(ms), info, at: Date.now() });
  if (entries.length > MAX) entries.shift();
}

/** Mede uma operação assíncrona (grava também quando ela falha). */
export async function perfTime<T>(label: string, fn: () => Promise<T>, info?: string): Promise<T> {
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    perfRecord(label, performance.now() - t0, info);
  }
}

export function perfEntries(): readonly PerfEntry[] {
  return entries;
}

/** Por rótulo: quantas medidas, média, p95 e máximo (ms). */
export function perfSummary(): Record<string, { n: number; avg: number; p95: number; max: number }> {
  const by = new Map<string, number[]>();
  for (const e of entries) by.set(e.label, [...(by.get(e.label) ?? []), e.ms]);
  const out: Record<string, { n: number; avg: number; p95: number; max: number }> = {};
  for (const [label, xs] of by) {
    const s = [...xs].sort((a, b) => a - b);
    out[label] = {
      n: s.length,
      avg: Math.round(s.reduce((a, b) => a + b, 0) / s.length),
      p95: s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)],
      max: s[s.length - 1],
    };
  }
  return out;
}

// Atalho no console da janela (DevTools): __beltranPerf() e __beltranPerf.resumo().
if (typeof window !== "undefined") {
  const fn = () => entries.slice();
  fn.resumo = perfSummary;
  (window as unknown as { __beltranPerf: typeof fn }).__beltranPerf = fn;
}
