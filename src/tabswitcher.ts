// Lógica pura do switcher de abas (ordenação por uso recente + filtro fuzzy).
// Sem React — testável isolado. O componente TabSwitcher só orquestra isto.

import { fuzzyMatch } from "./fuzzy";
import type { QueryTab } from "./types";

/** Uma aba no switcher, já com o nome da conexão resolvido (para busca/exibição). */
export interface SwitcherEntry {
  tab: QueryTab;
  /** Nome da conexão da aba (para exibir e buscar). */
  conn: string;
}

/**
 * Ordena as abas para o switcher por uso recente, com a **aba anterior no topo**
 * (estilo Ctrl+Tab de IDE: ⌘E + Enter volta pra aba anterior).
 *
 * `mru` são os ids das abas do mais recente ao mais antigo — `mru[0]` é a aba
 * atual, `mru[1]` a anterior. Abas fora do `mru` entram ao final, na ordem dada.
 */
export function orderForSwitcher(tabs: QueryTab[], mru: string[]): QueryTab[] {
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const recency: QueryTab[] = [];
  for (const id of mru) {
    const t = byId.get(id);
    if (t) {
      recency.push(t);
      byId.delete(id);
    }
  }
  // Abas nunca ativadas (sem entrada no mru) preservam a ordem original.
  for (const t of tabs) if (byId.has(t.id)) recency.push(t);
  // Anterior no topo: troca as duas primeiras (atual ↔ anterior).
  if (recency.length >= 2) {
    [recency[0], recency[1]] = [recency[1], recency[0]];
  }
  return recency;
}

/**
 * Filtra as entradas por correspondência fuzzy no título da aba **ou** no nome
 * da conexão, ordenando pelo melhor score. Query vazia devolve tudo na ordem dada.
 */
export function filterTabs(entries: SwitcherEntry[], query: string): SwitcherEntry[] {
  const q = query.trim();
  if (!q) return entries;
  const scored: Array<{ entry: SwitcherEntry; score: number }> = [];
  for (const entry of entries) {
    const t = fuzzyMatch(q, entry.tab.title);
    const c = fuzzyMatch(q, entry.conn);
    const best = Math.max(t?.score ?? -Infinity, c?.score ?? -Infinity);
    if (Number.isFinite(best)) scored.push({ entry, score: best });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.entry);
}
