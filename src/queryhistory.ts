// Janela «Consultas» → aba Histórico: recortes, busca e agrupamento por dia. Puro/testável.

import type { HistoryEntry } from "./history";

export type HistoryView = { kind: "all" } | { kind: "errors" } | { kind: "conn"; profileId: string };

/** Entradas do recorte + busca (no SQL e no nome da conexão). */
export function filterHistory(entries: readonly HistoryEntry[], view: HistoryView, search: string): HistoryEntry[] {
  const q = search.trim().toLowerCase();
  return entries.filter((h) => {
    if (view.kind === "errors" && !h.error) return false;
    if (view.kind === "conn" && h.profileId !== view.profileId) return false;
    return !q || h.sql.toLowerCase().includes(q) || h.profileName.toLowerCase().includes(q);
  });
}

/** Conexões presentes no histórico, com contagem — a mais usada primeiro. */
export function historyConnections(entries: readonly HistoryEntry[]): { profileId: string; name: string; count: number }[] {
  const m = new Map<string, { profileId: string; name: string; count: number }>();
  for (const h of entries) {
    const c = m.get(h.profileId) ?? { profileId: h.profileId, name: h.profileName, count: 0 };
    c.count++;
    m.set(h.profileId, c);
  }
  return [...m.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export type DayKey = "today" | "yesterday" | string; // string = AAAA-MM-DD (data local)

const localDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Agrupa por dia local (Hoje, Ontem, depois a data), mantendo a ordem de entrada. */
export function groupByDay(entries: readonly HistoryEntry[], now = new Date()): { day: DayKey; items: HistoryEntry[] }[] {
  const today = localDay(now);
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  const yesterday = localDay(y);
  const out: { day: DayKey; items: HistoryEntry[] }[] = [];
  // Mais recente primeiro — um dia nunca aparece duas vezes, mesmo com entradas fora de ordem.
  const sorted = [...entries].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  for (const h of sorted) {
    const d = localDay(new Date(h.at));
    const day: DayKey = d === today ? "today" : d === yesterday ? "yesterday" : d;
    const last = out[out.length - 1];
    if (last && last.day === day) last.items.push(h);
    else out.push({ day, items: [h] });
  }
  return out;
}

/** SQL numa linha só, para a lista. */
export const oneLine = (sql: string) => sql.replace(/\s+/g, " ").trim();
