// Busca global de objetos (estilo ⌘P): varre os catálogos em cache de todas as
// conexões e casa nomes de tabela (e colunas). Lógica PURA e testável — o modal
// só monta as entradas (id + rótulo + catálogo) e renderiza os hits.

import type { CompletionCatalog } from "./catalog";

export interface SearchEntry {
  /** Chave do catálogo (profileId, ou "real::banco" para PG por banco). */
  id: string;
  /** Rótulo da conexão exibido no resultado. */
  connLabel: string;
  catalog: CompletionCatalog;
}

export interface ObjectHit {
  id: string;
  connLabel: string;
  ns: string;
  table: string;
  /** Preenchido quando o casamento foi numa COLUNA. */
  column?: string;
  score: number;
}

function scoreName(name: string, q: string): number {
  const n = name.toLowerCase();
  if (n === q) return 100;
  if (n.startsWith(q)) return 70;
  if (n.includes(q)) return 40;
  return 0;
}

/** Casa `query` contra tabelas (e colunas) de todos os catálogos. */
export function searchObjects(entries: SearchEntry[], query: string, limit = 40): ObjectHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: ObjectHit[] = [];
  for (const { id, connLabel, catalog } of entries) {
    for (const [ns, tables] of catalog.tables) {
      for (const table of tables) {
        // melhor score entre "tabela" e "schema.tabela"
        const s = Math.max(scoreName(table, q), scoreName(`${ns}.${table}`, q));
        if (s > 0) hits.push({ id, connLabel, ns, table, score: s });
      }
    }
    // Colunas (só com 2+ chars, para não explodir). Score baixo → abaixo das tabelas.
    if (q.length >= 2) {
      for (const [key, cols] of catalog.columns) {
        const dot = key.indexOf(".");
        const ns = key.slice(0, dot);
        const table = key.slice(dot + 1);
        for (const c of cols) {
          if (c.name.toLowerCase().includes(q)) {
            hits.push({ id, connLabel, ns, table, column: c.name, score: c.name.toLowerCase() === q ? 30 : 15 });
          }
        }
      }
    }
  }
  hits.sort((a, b) => b.score - a.score || a.table.localeCompare(b.table));
  return hits.slice(0, limit);
}
