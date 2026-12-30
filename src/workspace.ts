// Serialização/restauração do workspace (abas + grupos) — lógica PURA, testável.
// O hook useWorkspacePersistence só orquestra os efeitos (localStorage + arquivo
// durável) em cima disto. Perder trabalho salvo é dos piores bugs, então o que
// decide o que é gravado e o que é restaurado mora aqui, coberto por testes.

import type { QueryTab, TabGroup } from "./types";
import { t } from "./i18n";

/** Aba como salva no workspace (só o essencial; volta sempre DESCONECTADA). */
export interface SavedTab {
  id: string;
  kind?: "query" | "notebook";
  title: string;
  profileId: string;
  sql?: string;
  maxRows?: number;
  color?: string | null;
  groupId?: string | null;
  database?: string;
  /** Células do notebook (só texto — resultados não são persistidos). */
  cells?: {
    id: string;
    kind: "md" | "sql" | "chart";
    text: string;
    chart?: { label: number; value: number; type: "bar" | "line" | "pie" };
    /** Conexão própria da célula (notebook híbrido). Ausente = herda a do caderno. */
    profileId?: string;
  }[];
  /** Vínculo com um Doc salvo na biblioteca. */
  docId?: string;
  docName?: string;
  docEmoji?: string;
  docParams?: Record<string, string>;
}

export interface WorkspaceFile {
  activeTabId?: string | null;
  groups?: TabGroup[];
  tabs?: SavedTab[];
}

/** Um workspace nomeado: o payload de UM contexto (o WorkspaceFile) + id/nome. */
export interface Workspace extends WorkspaceFile {
  id: string;
  name: string;
}

/** Formato persistido em `beltran.workspace` (v2): a coleção nomeada + o atual. */
export interface WorkspacesFile {
  version: 2;
  workspaces: Workspace[];
  currentId: string;
}

/** Um workspace vazio "Padrão". */
export function defaultWorkspace(): Workspace {
  return { id: crypto.randomUUID(), name: t("ws.default"), activeTabId: null, groups: [], tabs: [] };
}

function isV2(raw: unknown): raw is WorkspacesFile {
  return (
    typeof raw === "object" &&
    raw !== null &&
    (raw as { version?: unknown }).version === 2 &&
    Array.isArray((raw as { workspaces?: unknown }).workspaces)
  );
}

/**
 * Normaliza o valor salvo de `beltran.workspace` para a coleção v2, migrando:
 * - v2 → devolve como está, só garantindo um `currentId` válido (idempotente);
 * - v1 (um `WorkspaceFile` sem `version`, com abas/grupos/aba ativa) → embrulha
 *   num único workspace `name:"Padrão"`, SEM perder nada;
 * - null/vazio → um "Padrão" vazio.
 */
export function migrateWorkspaces(raw: unknown): WorkspacesFile {
  if (isV2(raw)) {
    if (raw.workspaces.length === 0) {
      const ws = defaultWorkspace();
      return { version: 2, workspaces: [ws], currentId: ws.id };
    }
    const currentId = raw.workspaces.some((w) => w.id === raw.currentId)
      ? raw.currentId
      : raw.workspaces[0].id;
    return { version: 2, workspaces: raw.workspaces, currentId };
  }
  const v1 = (raw ?? null) as WorkspaceFile | null;
  if (v1 && (v1.tabs?.length || v1.groups?.length || v1.activeTabId)) {
    const ws: Workspace = {
      id: crypto.randomUUID(),
      name: t("ws.default"),
      activeTabId: v1.activeTabId ?? null,
      groups: v1.groups ?? [],
      tabs: v1.tabs ?? [],
    };
    return { version: 2, workspaces: [ws], currentId: ws.id };
  }
  const ws = defaultWorkspace();
  return { version: 2, workspaces: [ws], currentId: ws.id };
}

/** O workspace atual da coleção (fallback: o primeiro). */
export function currentWorkspace(file: WorkspacesFile): Workspace {
  return file.workspaces.find((w) => w.id === file.currentId) ?? file.workspaces[0];
}

/** Cria um workspace vazio nomeado e o torna o atual. */
export function createWorkspace(file: WorkspacesFile, name: string): WorkspacesFile {
  const ws: Workspace = { id: crypto.randomUUID(), name, activeTabId: null, groups: [], tabs: [] };
  return { ...file, workspaces: [...file.workspaces, ws], currentId: ws.id };
}

/** Renomeia um workspace (não toca nas abas). */
export function renameWorkspace(file: WorkspacesFile, id: string, name: string): WorkspacesFile {
  return { ...file, workspaces: file.workspaces.map((w) => (w.id === id ? { ...w, name } : w)) };
}

/** Muda só o `currentId` (as abas de cada workspace ficam intactas). */
export function setCurrent(file: WorkspacesFile, id: string): WorkspacesFile {
  return file.workspaces.some((w) => w.id === id) ? { ...file, currentId: id } : file;
}

/** Grava o payload (abas/grupos/aba ativa) no workspace ATUAL, sem tocar nos outros. */
export function saveIntoCurrent(file: WorkspacesFile, payload: WorkspaceFile): WorkspacesFile {
  return {
    ...file,
    workspaces: file.workspaces.map((w) =>
      w.id === file.currentId
        ? { ...w, activeTabId: payload.activeTabId, groups: payload.groups, tabs: payload.tabs }
        : w,
    ),
  };
}

/** Estado VIVO de um workspace em memória (abas conectadas, sem serializar). */
export interface LiveWorkspaceState {
  tabs: QueryTab[];
  groups: TabGroup[];
  activeTabId: string | null;
}

/**
 * Alterna de workspace preservando as abas VIVAS: faz stash do estado atual e
 * devolve o estado do alvo — do stash (intacto, sessões preservadas) se já foi
 * aberto nesta sessão; senão restaura do salvo (`restoreWorkspace`, desconectado)
 * só na 1ª vez. PURO: não encerra nenhuma sessão (nada de `closeSession`).
 */
export function switchLive(
  stash: Record<string, LiveWorkspaceState>,
  currentId: string,
  current: LiveWorkspaceState,
  targetId: string,
  targetSaved: WorkspaceFile | undefined,
  profileIds: Set<string>,
): { stash: Record<string, LiveWorkspaceState>; restore: LiveWorkspaceState } {
  const nextStash = { ...stash, [currentId]: current };
  const stashed = nextStash[targetId];
  if (stashed) return { stash: nextStash, restore: stashed };
  const res = restoreWorkspace(targetSaved ?? null, profileIds);
  return { stash: nextStash, restore: res ?? { tabs: [], groups: [], activeTabId: null } };
}

/** Remove um workspace; se era o atual, reaponta pra outro (ou recria "Padrão"). */
export function removeWorkspace(file: WorkspacesFile, id: string): WorkspacesFile {
  const remaining = file.workspaces.filter((w) => w.id !== id);
  if (remaining.length === 0) {
    const ws = defaultWorkspace();
    return { version: 2, workspaces: [ws], currentId: ws.id };
  }
  const currentId = id === file.currentId ? remaining[0].id : file.currentId;
  return { ...file, workspaces: remaining, currentId };
}

/** Monta uma QueryTab restaurada — desconectada (a 1ª conexão é explícita). */
export function buildRestoredTab(t: SavedTab): QueryTab {
  return {
    id: t.id,
    kind: t.kind ?? "query",
    title: t.title,
    profileId: t.profileId,
    sessionId: null,
    sql: t.sql ?? "",
    cells:
      t.kind === "notebook"
        ? (t.cells ?? []).map((c) => ({ ...c, outcome: null, error: null }))
        : undefined,
    docId: t.docId,
    docName: t.docName,
    docEmoji: t.docEmoji,
    docParams: t.docParams,
    executing: false,
    outcome: null,
    error: null,
    activeResultSet: 0,
    maxRows: t.maxRows ?? 10_000,
    runSeq: 0,
    source: null,
    plan: null,
    stream: null,
    color: t.color ?? null,
    groupId: t.groupId ?? null,
    autocommit: true,
    txnActive: false,
    database: t.database,
  } as QueryTab;
}

/** Payload salvo: só abas de query, sem estado de conexão/execução. */
export function workspacePayload(tabs: QueryTab[], activeTabId: string | null, groups: TabGroup[]) {
  return {
    activeTabId,
    groups,
    tabs: tabs
      .filter((t) => t.kind === "query" || t.kind === "notebook")
      .map((t) => ({
        id: t.id,
        kind: t.kind as "query" | "notebook",
        title: t.title,
        profileId: t.profileId,
        sql: t.sql,
        maxRows: t.maxRows,
        color: t.color,
        groupId: t.groupId,
        database: t.database,
        // Notebook: salva só o texto das células (resultados ficam de fora).
        cells:
          t.kind === "notebook"
            ? (t.cells ?? []).map((c) => ({
                id: c.id,
                kind: c.kind,
                text: c.text,
                chart: c.chart,
                // Notebook híbrido: preserva a conexão própria da célula.
                ...(c.profileId ? { profileId: c.profileId } : {}),
              }))
            : undefined,
        docId: t.docId,
        docName: t.docName,
        docEmoji: t.docEmoji,
        docParams: t.docParams,
      })),
  };
}

/**
 * Reconstrói o workspace a partir do arquivo salvo, descartando abas cujo perfil
 * não existe mais e escolhendo uma aba ativa VÁLIDA (a salva, se ainda existe;
 * senão a última). `null` quando não há nada restaurável.
 */
export function restoreWorkspace(
  wsFile: WorkspaceFile | null,
  profileIds: Set<string>,
): { tabs: QueryTab[]; groups: TabGroup[]; activeTabId: string | null } | null {
  if (!wsFile?.tabs?.length) return null;
  const restored = wsFile.tabs.filter((t) => profileIds.has(t.profileId)).map(buildRestoredTab);
  if (!restored.length) return null;
  const groups = Array.isArray(wsFile.groups) ? wsFile.groups : [];
  const activeTabId = restored.some((t) => t.id === wsFile.activeTabId)
    ? wsFile.activeTabId ?? null
    : restored[restored.length - 1].id;
  return { tabs: restored, groups, activeTabId };
}
