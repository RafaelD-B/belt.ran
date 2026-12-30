// Estado compartilhado do modo DBA de alta disponibilidade: quais clusters o vigia
// acompanha, o último retrato de cada um, o histórico de atraso e o registro de eventos.
// A aba Topologia, o painel de clusters, o selo da barra de status e o vigia leem daqui
// (useSyncExternalStore em hooks/useHaStore.ts).
//
// Persistência: `ha-watch.json` (o que vigiar + limites) e `ha-history.json` (eventos +
// histórico de atraso), no store durável do app.

import { readAppStore, writeAppStore, createSession } from "./api";
import { notify } from "./notify";
import { t } from "./i18n";
import {
  DEFAULT_LIMITS,
  appendHistory,
  diffSnapshots,
  type HaEventDraft,
  type HaSnapshot,
  type LagHistory,
  type LagLimits,
} from "./hawatch";
import { formatLag } from "./topoload";
import type { ConnectionProfile } from "./types";

export interface HaConfig {
  /** Ids dos perfis de conexão vigiados em segundo plano. */
  watched: string[];
  limits: LagLimits;
  /** Notificação do sistema nos eventos (o registro no app continua de qualquer jeito). */
  notify: boolean;
  /** Endereço (host:porta) de cada nó visto de uma conexão, lembrado das ações guiadas: `perfil/nó`. */
  nodeAddresses: Record<string, string>;
}

export interface HaEvent extends HaEventDraft {
  id: string;
  at: number;
  profileId: string;
  profileName: string;
  text: string;
}

export interface HaClusterStatus {
  last?: HaSnapshot;
  lastOk?: HaSnapshot;
  checking?: boolean;
}

export interface HaState {
  loaded: boolean;
  config: HaConfig;
  status: Record<string, HaClusterStatus>;
  events: HaEvent[];
  history: Record<string, LagHistory>;
  dashboardOpen: boolean;
  /** Pedido «abrir o Monitor já na Topologia» deste perfil (do painel de clusters). */
  topologyRequest: string | null;
}

export const MAX_EVENTS = 300;
const CONFIG_FILE = "ha-watch.json";
const HISTORY_FILE = "ha-history.json";
const HISTORY_SAVE_DELAY_MS = 30_000;

const initial = (): HaState => ({
  loaded: false,
  config: { watched: [], limits: { ...DEFAULT_LIMITS }, notify: true, nodeAddresses: {} },
  status: {},
  events: [],
  history: {},
  dashboardOpen: false,
  topologyRequest: null,
});

let state: HaState = initial();
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function set(next: Partial<HaState>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

export function getHaState(): HaState {
  return state;
}

export function subscribeHa(listener: () => void): () => void {
  listeners.add(listener);
  if (!state.loaded) void loadHaStore();
  return () => listeners.delete(listener);
}

/** Lê config + histórico do disco (uma vez). Fora do Tauri fica no padrão. */
export function loadHaStore(): Promise<void> {
  if (loading) return loading;
  loading = (async () => {
    let config = state.config;
    let events = state.events;
    let history = state.history;
    try {
      const raw = await readAppStore(CONFIG_FILE);
      if (raw) {
        const c = JSON.parse(raw) as Partial<HaConfig>;
        config = {
          watched: Array.isArray(c.watched) ? c.watched.filter((x) => typeof x === "string") : [],
          limits: { ...DEFAULT_LIMITS, ...(c.limits ?? {}) },
          notify: c.notify !== false,
          nodeAddresses: c.nodeAddresses && typeof c.nodeAddresses === "object" ? c.nodeAddresses : {},
        };
      }
      const rawH = await readAppStore(HISTORY_FILE);
      if (rawH) {
        const h = JSON.parse(rawH) as { events?: HaEvent[]; history?: Record<string, LagHistory> };
        if (Array.isArray(h.events)) events = h.events.slice(-MAX_EVENTS);
        if (h.history && typeof h.history === "object") history = h.history;
      }
    } catch {
      /* sem store (navegador/teste) ou arquivo corrompido: começa vazio */
    }
    set({ loaded: true, config, events, history });
  })();
  return loading;
}

function saveConfig() {
  void writeAppStore(CONFIG_FILE, JSON.stringify(state.config)).catch(() => {});
}

function scheduleHistorySave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void writeAppStore(HISTORY_FILE, JSON.stringify({ events: state.events, history: state.history })).catch(() => {});
  }, HISTORY_SAVE_DELAY_MS);
}

// ---- config ----

export function isWatched(profileId: string): boolean {
  return state.config.watched.includes(profileId);
}

export function setWatched(profileId: string, on: boolean) {
  const watched = state.config.watched.filter((id) => id !== profileId);
  if (on) watched.push(profileId);
  const status = { ...state.status };
  if (!on) delete status[profileId];
  set({ config: { ...state.config, watched }, status });
  saveConfig();
}

export function setLimits(limits: Partial<LagLimits>) {
  set({ config: { ...state.config, limits: { ...state.config.limits, ...limits } } });
  saveConfig();
}

export function setNodeAddress(profileId: string, node: string, address: string) {
  set({ config: { ...state.config, nodeAddresses: { ...state.config.nodeAddresses, [`${profileId}/${node}`]: address } } });
  saveConfig();
}

export function nodeAddress(profileId: string, node: string): string | undefined {
  return state.config.nodeAddresses[`${profileId}/${node}`];
}

export function setNotify(on: boolean) {
  set({ config: { ...state.config, notify: on } });
  saveConfig();
}

// ---- retratos, eventos, histórico ----

export function setChecking(profileId: string, checking: boolean) {
  set({ status: { ...state.status, [profileId]: { ...state.status[profileId], checking } } });
}

let seq = 0;
const eventId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`;

function pushEvents(profile: Pick<ConnectionProfile, "id" | "name">, drafts: HaEventDraft[], at: number): HaEvent[] {
  if (drafts.length === 0) return [];
  const events = drafts.map((d) => ({ ...d, id: eventId(), at, profileId: profile.id, profileName: profile.name, text: t(d.key, d.params) }));
  set({ events: [...state.events, ...events].slice(-MAX_EVENTS) });
  scheduleHistorySave();
  return events;
}

/**
 * Registra um retrato do cluster. Com `events` (o vigia), compara com o anterior e
 * notifica as mudanças; sem (a aba Topologia aberta num cluster não vigiado), só
 * alimenta o histórico de atraso.
 */
export function recordSnapshot(
  profile: Pick<ConnectionProfile, "id" | "name">,
  snap: HaSnapshot,
  opts: { events: boolean } = { events: false },
): HaEvent[] {
  const cur = state.status[profile.id] ?? {};
  let events: HaEvent[] = [];
  if (opts.events) {
    const drafts = diffSnapshots(cur.last, cur.lastOk, snap, state.config.limits, formatLag);
    events = pushEvents(profile, drafts, snap.at);
    if (state.config.notify) {
      for (const e of events) {
        if (e.severity !== "info") void notify(`${e.severity === "ok" ? "✓" : "⚠"} ${profile.name}`, e.text);
      }
    }
  }
  set({
    status: { ...state.status, [profile.id]: { last: snap, lastOk: snap.ok ? snap : cur.lastOk, checking: false } },
    history: snap.ok ? { ...state.history, [profile.id]: appendHistory(state.history[profile.id], snap) } : state.history,
  });
  scheduleHistorySave();
  return events;
}

/** Ação guiada executada (switchover, failover…): fica no registro como os demais eventos. */
export function recordAction(profile: Pick<ConnectionProfile, "id" | "name">, text: string, ok: boolean) {
  pushEvents(profile, [{ kind: "action", severity: ok ? "info" : "warn", key: "ha.ev.action", params: { text } }], Date.now());
}

export function clearEvents() {
  set({ events: [] });
  scheduleHistorySave();
}

// ---- painel de clusters ----

export function openHaDashboard() {
  set({ dashboardOpen: true });
}

export function closeHaDashboard() {
  set({ dashboardOpen: false });
}

// ---- ponte com o App (perfis + senha), para o vigia e as ações guiadas ----

interface HaEnv {
  profiles: ConnectionProfile[];
  resolveProfile: (p: ConnectionProfile) => Promise<ConnectionProfile>;
  openTopology: (p: ConnectionProfile) => void;
}

let env: HaEnv | null = null;

export function setHaEnv(next: HaEnv) {
  env = next;
}

export function haProfiles(): ConnectionProfile[] {
  return env?.profiles ?? [];
}

/** Abre uma sessão própria para um perfil salvo (ex.: o outro nó num failover do Always On). */
export async function haOpenSession(profile: ConnectionProfile): Promise<string> {
  if (!env) throw new Error(t("ha.act.noOther"));
  return createSession(await env.resolveProfile(profile));
}

export function haOpenTopology(profile: ConnectionProfile) {
  env?.openTopology(profile);
}

// Pedido «abrir o Monitor já na Topologia» (do painel de clusters). O MonitorView consome.
export function requestTopology(profileId: string) {
  set({ topologyRequest: profileId });
}

export function takeTopologyRequest(profileId: string): boolean {
  if (state.topologyRequest !== profileId) return false;
  set({ topologyRequest: null });
  return true;
}

/** Só para testes. */
export function resetHaStoreForTests() {
  state = { ...initial(), loaded: true };
  loading = Promise.resolve();
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
}
