// Acesso à biblioteca de consultas no banco interno do app (`beltran.db`, src-tauri/src/library.rs).
// O hook useQueryLibrary fala só com esta interface: no app são comandos Tauri; nos testes e no
// navegador (sem backend) é `memoryLibraryDb`, guardado no localStorage.

import { invoke, isTauri } from "@tauri-apps/api/core";
import type { QueryFolder, SavedQuery } from "./savedqueries";

export interface LibrarySnapshot {
  queries: SavedQuery[];
  folders: QueryFolder[];
  agentDocs: boolean;
}

export interface LibraryDb {
  load(): Promise<LibrarySnapshot>;
  upsert(query: SavedQuery): Promise<void>;
  remove(id: string): Promise<void>;
  upsertFolder(folder: QueryFolder): Promise<void>;
  /** Apaga a pasta e as subpastas; as consultas de dentro vão para a raiz. */
  deleteFolder(id: string): Promise<void>;
  /** Ordem manual: posição = índice na lista. */
  reorder(ids: string[]): Promise<void>;
  /** Importação em lote; ids existentes ficam. Devolve quantas consultas entraram. */
  importAll(folders: QueryFolder[], queries: SavedQuery[]): Promise<number>;
  setAgentDocs(on: boolean): Promise<void>;
}

export const tauriLibraryDb: LibraryDb = {
  load: () => invoke<LibrarySnapshot>("library_load"),
  upsert: (query) => invoke("library_upsert", { query }),
  remove: (id) => invoke("library_delete", { id }),
  upsertFolder: (folder) => invoke("library_upsert_folder", { folder }),
  deleteFolder: (id) => invoke("library_delete_folder", { id }),
  reorder: (ids) => invoke("library_reorder", { ids }),
  importAll: (folders, queries) => invoke<number>("library_import", { folders, queries }),
  setAgentDocs: (on) => invoke("library_set_agent_docs", { on }),
};

const MEM_KEY = "beltran.library.db";

/** Mesma semântica do banco, num objeto (testes, `npm run dev`, QA). */
export function memoryLibraryDb(storage: Pick<Storage, "getItem" | "setItem"> | null = safeStorage()): LibraryDb {
  let state: LibrarySnapshot = { queries: [], folders: [], agentDocs: false };
  try {
    const raw = storage?.getItem(MEM_KEY);
    if (raw) state = { ...state, ...JSON.parse(raw) };
  } catch {
    /* começa vazio */
  }
  const save = () => {
    try {
      storage?.setItem(MEM_KEY, JSON.stringify(state));
    } catch {
      /* só em memória */
    }
  };
  const descendants = (id: string): Set<string> => {
    const out = new Set([id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const f of state.folders) if (f.parentId && out.has(f.parentId) && !out.has(f.id)) (out.add(f.id), (grew = true));
    }
    return out;
  };
  return {
    load: async () => structuredClone(state),
    upsert: async (q) => {
      const i = state.queries.findIndex((x) => x.id === q.id);
      state.queries = i < 0 ? [...state.queries, q] : state.queries.map((x) => (x.id === q.id ? q : x));
      save();
    },
    remove: async (id) => {
      state.queries = state.queries.filter((q) => q.id !== id);
      save();
    },
    upsertFolder: async (f) => {
      const i = state.folders.findIndex((x) => x.id === f.id);
      state.folders = i < 0 ? [...state.folders, f] : state.folders.map((x) => (x.id === f.id ? f : x));
      save();
    },
    deleteFolder: async (id) => {
      const gone = descendants(id);
      state.folders = state.folders.filter((f) => !gone.has(f.id));
      state.queries = state.queries.map((q) => (q.folderId && gone.has(q.folderId) ? { ...q, folderId: null } : q));
      save();
    },
    reorder: async (ids) => {
      const pos = new Map(ids.map((id, i) => [id, i]));
      state.queries = [...state.queries].sort((a, b) => (pos.get(a.id) ?? 0) - (pos.get(b.id) ?? 0));
      save();
    },
    importAll: async (folders, queries) => {
      const fids = new Set(state.folders.map((f) => f.id));
      for (const f of folders) if (!fids.has(f.id)) (state.folders.push(f), fids.add(f.id));
      const qids = new Set(state.queries.map((q) => q.id));
      let n = 0;
      for (const q of queries) {
        if (qids.has(q.id)) continue;
        state.queries.push({ ...q, folderId: q.folderId && fids.has(q.folderId) ? q.folderId : null });
        qids.add(q.id);
        n++;
      }
      save();
      return n;
    },
    setAgentDocs: async (on) => {
      state.agentDocs = on;
      save();
    },
  };
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** O banco do app quando há backend Tauri; senão o de memória. */
export function defaultLibraryDb(): LibraryDb {
  return isTauri() ? tauriLibraryDb : memoryLibraryDb();
}
