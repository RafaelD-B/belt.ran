// Histórico de consultas executadas.
//
// No app, mora num SQLite do próprio belt.ran (`history.db`, ver src-tauri/src/history.rs): sem
// teto de tamanho e sobrevive a reinstalar. A tela trabalha com as MEM_LIMIT mais recentes em
// memória (busca e filtros instantâneos); gravar é fire-and-forget. Fora do Tauri (testes, `npm run
// dev`) cai no localStorage, como antes. Na primeira abertura com o SQLite, o que estava no
// localStorage é importado e a chave antiga é apagada.

import { invoke, isTauri } from "@tauri-apps/api/core";

const HISTORY_KEY = "beltran.history";
/** Teto do modo localStorage (sem SQLite). */
const LOCAL_MAX = 200;
/** Quantas das mais recentes ficam carregadas na tela. */
export const MEM_LIMIT = 5000;

export interface HistoryEntry {
  id: string;
  profileId: string;
  profileName: string;
  sql: string;
  at: string; // ISO
  elapsedMs?: number;
  rows?: number;
  error?: string;
}

export interface HistoryStats {
  count: number;
  oldest: string | null;
}

let useDb = false;
let cache: HistoryEntry[] | null = null;

function readLocal(): HistoryEntry[] {
  try {
    const v = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function writeLocal(list: HistoryEntry[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch {
    /* armazenamento cheio/indisponível: fica só em memória */
  }
}

const warn = (e: unknown) => console.warn("beltran: history —", e);

export function loadHistory(): HistoryEntry[] {
  if (useDb && cache) return cache;
  return readLocal();
}

/**
 * Liga o SQLite (no app) e devolve a lista inicial. Migra o localStorage antigo uma única vez.
 * Sem Tauri, ou se o banco falhar, continua no localStorage.
 */
export async function initHistory(): Promise<HistoryEntry[]> {
  if (!isTauri()) return readLocal();
  try {
    let list = await invoke<HistoryEntry[] | null>("history_list", { limit: MEM_LIMIT });
    if (!Array.isArray(list)) return readLocal(); // backend sem o banco: segue no localStorage
    const legacy = readLocal();
    if (legacy.length > 0) {
      await invoke("history_import", { entries: legacy });
      localStorage.removeItem(HISTORY_KEY);
      list = await invoke<HistoryEntry[]>("history_list", { limit: MEM_LIMIT });
    }
    useDb = true;
    cache = list;
    return list;
  } catch (e) {
    warn(e);
    return readLocal();
  }
}

/** Grava uma execução e devolve a lista nova (a mais recente primeiro). */
export function addHistory(entry: Omit<HistoryEntry, "id" | "at">): HistoryEntry[] {
  const full: HistoryEntry = { ...entry, id: crypto.randomUUID(), at: new Date().toISOString() };
  if (useDb && cache) {
    cache = [full, ...cache].slice(0, MEM_LIMIT);
    invoke("history_add", { entry: full }).catch(warn);
    return cache;
  }
  const next = [full, ...readLocal()].slice(0, LOCAL_MAX);
  writeLocal(next);
  return next;
}

export async function clearHistory(): Promise<HistoryEntry[]> {
  if (useDb) {
    await invoke("history_clear");
    cache = [];
    return [];
  }
  localStorage.removeItem(HISTORY_KEY);
  return [];
}

/** Apaga as execuções anteriores a `before`. Devolve a lista nova e quantas saíram. */
export async function deleteHistoryBefore(before: Date): Promise<{ list: HistoryEntry[]; removed: number }> {
  const iso = before.toISOString();
  if (useDb && cache) {
    const removed = await invoke<number>("history_delete_before", { before: iso });
    cache = cache.filter((h) => h.at >= iso);
    return { list: cache, removed };
  }
  const all = readLocal();
  const list = all.filter((h) => h.at >= iso);
  writeLocal(list);
  return { list, removed: all.length - list.length };
}

/** Total guardado e a execução mais antiga (no SQLite pode haver mais do que o carregado). */
export async function historyStats(): Promise<HistoryStats> {
  if (useDb) {
    try {
      const s = await invoke<HistoryStats | null>("history_stats");
      if (s) return s;
    } catch (e) {
      warn(e);
    }
  }
  const list = loadHistory();
  return { count: list.length, oldest: list.length ? list[list.length - 1].at : null };
}
