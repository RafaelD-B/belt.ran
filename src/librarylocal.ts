// Estado PESSOAL da biblioteca em pasta: o que é de cada pessoa e não vai para
// o arquivo (nem para o Git do time) — favorito, parâmetros (:nome), histórico
// de versões do app e cor de pasta. Indexado pelo `id` do item / caminho da pasta.

import type { QueryVersion } from "./savedqueries";

export interface LocalItem {
  starred?: boolean;
  params?: Record<string, string>;
  /** Versões, mais recente primeiro (como `SavedQuery.versions`). */
  versions?: QueryVersion[];
}

export interface LibraryLocal {
  items: Record<string, LocalItem>;
  /** Cor por caminho relativo da pasta (ex.: "Relatórios/Mensal"). */
  folderColors: Record<string, string>;
}

export const LOCAL_KEY = "beltran.library.local";

export function emptyLocal(): LibraryLocal {
  return { items: {}, folderColors: {} };
}

export function loadLocal(): LibraryLocal {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? "null");
    if (!raw || typeof raw !== "object") return emptyLocal();
    return {
      items: raw.items && typeof raw.items === "object" ? raw.items : {},
      folderColors: raw.folderColors && typeof raw.folderColors === "object" ? raw.folderColors : {},
    };
  } catch {
    return emptyLocal();
  }
}

export function saveLocal(l: LibraryLocal): void {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(l));
}

/** Aplica `fn` ao item `id` (criando-o vazio se preciso) e devolve o novo estado. */
export function patchLocalItem(l: LibraryLocal, id: string, fn: (it: LocalItem) => LocalItem): LibraryLocal {
  return { ...l, items: { ...l.items, [id]: fn(l.items[id] ?? {}) } };
}
