import React, { useCallback, useEffect, useRef, useState } from "react";
import Editor, { OnMount } from "@monaco-editor/react";
import { EDITOR_FONT_FAMILY } from "./editorfont";
import { StatusZoom } from "./components/StatusZoom";
import {
  cancelQuery,
  closeSession,
  createSession,
  execute,
  keychainDelete,
  readTextFile,
  streamNext,
  streamStop,
} from "./api";
import {
  completionCatalogFor,
  getDefinition,
  getPrimaryKey,
  listColumns,
  listForeignKeys,
  qualifiedName,
  selectTopQuery,
} from "./catalog";
import { generateInserts } from "./mockdata";
import { useFirstRunSeed } from "./hooks/useFirstRunSeed";
import type { CategoryKey, DbObject } from "./catalog";
import { explainRaw } from "./explain";
import type { PlanMode } from "./explain";
import { PlanView, StatsPanel } from "./components/PlanView";
import { ChartView } from "./components/ChartView";
import { registerSqlCompletion, setAutosuggestHistory, setCompletionProfile, revalidateAll } from "./completion";
import { editorLanguageFor, registerEditorLanguages } from "./editorlang";
import { registerRunGutter } from "./rungutter";
import { registerJoinHighlight } from "./sqlhighlight";
import { exportResultSet, exportResultSets, resultSetsToTsv, toTsv } from "./export";
import { ResultDiffView, type DiffSide } from "./components/ResultDiffView";
import type { ExportFormat } from "./export";
import { useHistory } from "./hooks/useHistory";
import type { HistoryEntry } from "./history";
import { currentSql } from "./savedqueries";
import { explainConnError } from "./dberror";
import { compareResultSets } from "./compare";
import type { CompareResult } from "./compare";
import { open, save } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { PhysicalSize } from "@tauri-apps/api/dpi";
import {
  applyUiZoom,
  loadEditorFont,
  loadUiZoom,
  saveEditorFont,
  saveUiZoom,
  stepEditorFont,
  stepUiZoom,
  UI_ZOOM,
} from "./zoom";
import { AiPanel } from "./components/AiPanel";
import { AI_ENABLED } from "./features";
import { MessagesPane } from "./components/MessagesPane";
import { explainQueryError, locateError } from "./queryError";
import { idleStreamsToStop, IDLE_STREAM_MS } from "./streamidle";
import { sessionSpec } from "./sessionopts";
import { QueriesButtons } from "./components/QueriesButtons";
import type { QueriesTab } from "./components/QueriesWindow";
import { NOTEBOOKS_ENABLED } from "./features";
import { GatesSidebar } from "./components/GatesSidebar";
import { LowerPanelResizer } from "./components/LowerPanelResizer";
import { SettingsMenu } from "./components/SettingsMenu";
import { selectResultSetPatch } from "./sqltable";
import { hasExportable } from "./resultview";
import { VerticalTabs } from "./components/VerticalTabs";
import { TabBar } from "./components/TabBar";
import { QueryToolbar } from "./components/QueryToolbar";
import { ResultsToolbar } from "./components/ResultsToolbar";
import { engineCaps, sameFamily } from "./enginecaps";
import { AltResultView, GRID_VIEWS, type GridView } from "./components/ResultViews";
import { Chevron, ChevronDownIcon, EngineIcon, PlugIcon, SettingsIcon, SidebarIcon } from "./components/Icons";
import { useTabGroups } from "./hooks/useTabGroups";
import { useTabReorder } from "./hooks/useTabReorder";
import { useQueryLibrary } from "./hooks/useQueryLibrary";
import { useDocFiles } from "./hooks/useDocFiles";
import { useGridEdit } from "./hooks/useGridEdit";
import { UpdateBanner } from "./components/UpdateBanner";
import { RunningDog } from "./components/RunningDog";
import { useAppUpdate } from "./hooks/useAppUpdate";
import { useDialogs } from "./hooks/useDialogs";
import { useDetachedGrids } from "./hooks/useDetachedGrids";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { useConnections } from "./hooks/useConnections";
import { useQueryRunner } from "./hooks/useQueryRunner";
import { useTabConnect } from "./hooks/useTabConnect";
import { ConnectingNotice } from "./components/ConnectingNotice";
import { runTargetFor } from "./runtarget";
import {
  PROFILES_KEY,
  WORKSPACE_KEY,
  useWorkspacePersistence,
  buildRestoredTab,
} from "./hooks/useWorkspacePersistence";
import type { SavedTab } from "./hooks/useWorkspacePersistence";
import {
  migrateWorkspaces,
  currentWorkspace,
  createWorkspace as createWs,
  renameWorkspace as renameWs,
  removeWorkspace as removeWs,
  switchLive,
  saveIntoCurrent,
  workspacePayload,
  restoreWorkspace,
  type Workspace,
  type LiveWorkspaceState,
} from "./workspace";
import { listNamespaces, listDatabases } from "./catalog";
import type { DbUser } from "./catalog";
import { ENGINES } from "./engines";
import type { MenuItem, MenuState } from "./components/ContextMenu";
import { MonitorView } from "./components/MonitorView";
import { AgentActivityView } from "./components/AgentActivityView";
import { NotebookView } from "./components/NotebookView";
import { AppModals } from "./components/AppModals";
import { AboutModal } from "./components/AboutModal";
import { ObjectExplorer } from "./components/ObjectExplorer";
import { ResultsGrid } from "./components/ResultsGrid";
import { format as formatSql } from "sql-formatter";
import { SplitHandle, usePersistedSize } from "./components/Split";
import { usePaneLayout } from "./hooks/usePaneLayout";
import type { PaletteAction } from "./components/CommandPalette";
import {
  applyTheme,
  defineMonacoThemes,
  loadTheme,
  monacoThemeFor,
  THEMES,
} from "./theme";
import type { ThemeName } from "./theme";
import { loadDbaMode } from "./dbamode";
import { getLang, onLangChange, setLang, t, tn, tx } from "./i18n";
import { t as tr } from "./i18n";
import { kbd } from "./platform";
import type { Lang } from "./i18n";
import type { ConnectionProfile, DriverKind, QueryTab, TabGroup } from "./types";
import { HaCenter, HaBadge } from "./components/HaCenter";
import { openHaDashboard } from "./hastore";
import "./App.css";

const MAX_ROWS_OPTIONS = [1_000, 10_000, 100_000];
const TAB_COLORS = [
  "#4d9fff",
  "#57c9a5",
  "#c792ea",
  "#e0a05c",
  "#e05c5c",
  "#ffd23e",
  "#5cc4e0",
  "#9a8cff",
];

function loadProfiles(): ConnectionProfile[] {
  try {
    return JSON.parse(localStorage.getItem(PROFILES_KEY) ?? "[]");
  } catch {
    return [];
  }
}

let tabCounter = 0;

interface InitialWorkspace {
  tabs: QueryTab[];
  activeTabId: string | null;
  groups: TabGroup[];
  workspaces: Workspace[];
  currentId: string;
}

/**
 * Restaura o workspace (abas + grupos) do localStorage de forma SÍNCRONA, para
 * os inicializadores de estado — sem efeito no boot, o que elimina a corrida com
 * a persistência (que apagava o workspace). As abas restauram DESCONECTADAS
 * (sessionId: null): a 1ª conexão a cada banco continua sendo explícita.
 */
function loadInitialWorkspace(): InitialWorkspace {
  // Migra o valor salvo para a coleção v2 (v1 vira um "Padrão"); trabalha sobre
  // o workspace ATUAL. Os demais workspaces ficam salvos (restauram ao alternar).
  const file = migrateWorkspaces(
    (() => {
      try {
        return JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? "null");
      } catch {
        return null;
      }
    })(),
  );
  const cur = currentWorkspace(file);
  const base = { workspaces: file.workspaces, currentId: file.currentId };
  const empty: InitialWorkspace = { tabs: [], activeTabId: null, groups: [], ...base };
  try {
    const ws = cur;
    const groups: TabGroup[] = Array.isArray(ws.groups) ? ws.groups : [];
    if (!ws.tabs?.length) return { ...empty, groups };
    const profs = loadProfiles();
    const profileIds = new Set(profs.map((p) => p.id));
    const nameOf = new Map(profs.map((p) => [p.id, p.name]));
    // Migração: abas restauradas com o nome AUTOMÁTICO antigo (`<conexão> · N`,
    // `<conexão> ▸ <db> · N`, `Monitor · <conexão>`, `Notebook · <conexão>`)
    // são renomeadas para o padrão genérico. Nomes dados à mão são preservados.
    const isLegacyAuto = (t: QueryTab): boolean => {
      const n = nameOf.get(t.profileId) ?? "";
      if (t.kind === "monitor") return t.title === `Monitor · ${n}`;
      if (t.kind === "notebook") return !t.docName && t.title === `Notebook · ${n}`;
      return t.title.startsWith(n) && / · \d+$/.test(t.title);
    };
    let seq = 0;
    const tabs: QueryTab[] = (ws.tabs as SavedTab[])
      .filter((t) => profileIds.has(t.profileId))
      .map(buildRestoredTab)
      .map((t) => {
        seq += 1;
        if (!isLegacyAuto(t)) return t;
        const word = t.kind === "monitor" ? "Monitor" : t.kind === "notebook" ? tr("tab.notebook") : tr("tab.query");
        return { ...t, title: `${word} ${seq}` };
      });
    tabCounter = tabs.length;
    const activeTabId = tabs.some((t) => t.id === ws.activeTabId)
      ? ws.activeTabId ?? null
      : tabs.length
        ? tabs[tabs.length - 1].id
        : null;
    return { tabs, activeTabId, groups, ...base };
  } catch {
    return empty;
  }
}

export default function App() {
  const [profiles, setProfiles] = useState<ConnectionProfile[]>(loadProfiles);
  // Restaura o workspace uma única vez, de forma síncrona (sem efeito → sem
  // corrida com a persistência).
  const initialWsRef = useRef<InitialWorkspace | null>(null);
  if (!initialWsRef.current) initialWsRef.current = loadInitialWorkspace();
  const initialWs = initialWsRef.current;
  const [tabs, setTabs] = useState<QueryTab[]>(initialWs.tabs);
  const tabsRef = useRef<QueryTab[]>(tabs);
  tabsRef.current = tabs;
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null);
  const revalidateEditors = useCallback(() => {
    const m = monacoRef.current;
    if (m) revalidateAll(m);
  }, []);
  // Gerência de conexão/sessão do explorador — extraída para um hook.
  const {
    explorerSessions,
    passwordsRef,
    lastProfileIdRef,
    resolveProfile,
    ensureCatalog,
    connectExplorer,
    syncExplorerForTab,
    disconnectProfile,
  } = useConnections({ setTabs, onCatalogReady: revalidateEditors });
  const [activeTabId, setActiveTabId] = useState<string | null>(initialWs.activeTabId);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemeName>(loadTheme);
  const [lang, setLangState] = useState<Lang>(getLang);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [dbaMode, setDbaMode] = useState<boolean>(loadDbaMode);
  const [uiZoom, setUiZoom] = useState<number>(loadUiZoom);
  const [editorFont, setEditorFont] = useState<number>(loadEditorFont);
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  useEffect(() => onLangChange(() => setLangState(getLang())), []);

  useEffect(() => {
    applyTheme(theme);
    // Monaco tem registro global de tema; troca ao vivo.
    monacoRef.current?.editor.setTheme(monacoThemeFor(theme));
  }, [theme]);
  const [groups, setGroups] = useState<TabGroup[]>(initialWs.groups);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);

  // --- Workspaces nomeados: coleção + atual + stash das abas VIVAS por workspace.
  //     Alternar preserva as sessões (as abas ficam vivas em memória). ---
  const [workspaces, setWorkspaces] = useState<Workspace[]>(initialWs.workspaces);
  const [currentWorkspaceId, setCurrentWorkspaceId] = useState<string>(initialWs.currentId);
  const wsStashRef = useRef<Record<string, LiveWorkspaceState>>({});

  const switchWorkspace = (id: string) => {
    if (id === currentWorkspaceId) return;
    const current: LiveWorkspaceState = { tabs: tabsRef.current, groups, activeTabId };
    const saved = saveIntoCurrent(
      { version: 2, workspaces, currentId: currentWorkspaceId },
      workspacePayload(current.tabs, current.activeTabId, current.groups),
    );
    const target = saved.workspaces.find((w) => w.id === id);
    const { stash, restore } = switchLive(
      wsStashRef.current,
      currentWorkspaceId,
      current,
      id,
      target,
      new Set(profiles.map((p) => p.id)),
    );
    wsStashRef.current = stash;
    setWorkspaces(saved.workspaces);
    setCurrentWorkspaceId(id);
    setTabs(restore.tabs);
    setGroups(restore.groups);
    setActiveTabId(restore.activeTabId);
  };

  const createWorkspace = (name: string) => {
    const current: LiveWorkspaceState = { tabs: tabsRef.current, groups, activeTabId };
    wsStashRef.current = { ...wsStashRef.current, [currentWorkspaceId]: current };
    const saved = saveIntoCurrent(
      { version: 2, workspaces, currentId: currentWorkspaceId },
      workspacePayload(current.tabs, current.activeTabId, current.groups),
    );
    const withNew = createWs(saved, name.trim() || t("ws.defaultNew"));
    setWorkspaces(withNew.workspaces);
    setCurrentWorkspaceId(withNew.currentId);
    setTabs([]);
    setGroups([]);
    setActiveTabId(null);
  };

  const renameWorkspace = (id: string, name: string) =>
    setWorkspaces(
      (prev) => renameWs({ version: 2, workspaces: prev, currentId: currentWorkspaceId }, id, name.trim() || t("ws.unnamed")).workspaces,
    );

  const removeWorkspace = (id: string) => {
    const next = removeWs({ version: 2, workspaces, currentId: currentWorkspaceId }, id);
    delete wsStashRef.current[id];
    if (id === currentWorkspaceId) {
      const stashed = wsStashRef.current[next.currentId];
      if (stashed) {
        setTabs(stashed.tabs);
        setGroups(stashed.groups);
        setActiveTabId(stashed.activeTabId);
      } else {
        const target = next.workspaces.find((w) => w.id === next.currentId);
        const res = restoreWorkspace(target ?? null, new Set(profiles.map((p) => p.id)));
        setTabs(res?.tabs ?? []);
        setGroups(res?.groups ?? []);
        setActiveTabId(res?.activeTabId ?? null);
      }
      setCurrentWorkspaceId(next.currentId);
    }
    setWorkspaces(next.workspaces);
  };
  const [showModal, setShowModal] = useState(false);
  const [editingProfile, setEditingProfile] = useState<ConnectionProfile | null>(null);
  // Catálogo MCP e rascunho de conexão vindo dele (id novo → entra como nova).
  const [showCatalog, setShowCatalog] = useState(false);
  const [draftProfile, setDraftProfile] = useState<ConnectionProfile | null>(null);
  // Alvo do perfil de dados de coluna (aberto pelo menu do explorer).
  const [profileTarget, setProfileTarget] = useState<{
    sessionId: string;
    driver: DriverKind;
    ns: string;
    table: string;
    column: string;
  } | null>(null);
  const library = useQueryLibrary(profiles);
  const appUpdate = useAppUpdate();
  const [docZen, setDocZen] = useState(false);
  // Orientação das abas: horizontal (topo) ou vertical (coluna).
  const [tabsVertical, setTabsVertical] = useState(
    () => localStorage.getItem("beltran.tabsVertical") === "1",
  );
  useEffect(() => { localStorage.setItem("beltran.tabsVertical", tabsVertical ? "1" : "0"); }, [tabsVertical]);
  // Pastas de conexões (persistidas — podem existir vazias).
  const [connFolders, setConnFolders] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem("beltran.connFolders") ?? "[]");
      return Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    localStorage.setItem("beltran.connFolders", JSON.stringify(connFolders));
  }, [connFolders]);
  // Move/renomeia uma pasta e toda a sua subárvore: troca o prefixo `src` por
  // `dst` em connFolders e no campo `folder` das conexões (pastas são caminhos
  // "pai/filha"). Usado por renomear e por arrastar-pasta-para-dentro-de-pasta.
  const remapFolderTree = (src: string, dst: string) => {
    if (!dst || dst === src) return;
    const remap = (path: string) =>
      path === src ? dst : path.startsWith(src + "/") ? dst + path.slice(src.length) : path;
    setConnFolders((prev) => [...new Set(prev.map(remap))]);
    setProfiles((prev) => prev.map((p) => (p.folder ? { ...p, folder: remap(p.folder) } : p)));
  };
  // Formato (tabela/tree/…) POR GRID no modo empilhado (chaveado pelo índice).
  const [stackViews, setStackViews] = useState<Record<number, GridView>>({});
  // Layout de múltiplos result sets: empilhado ou um por aba.
  const [resultLayout, setResultLayout] = useState<"stacked" | "tabs">(
    () => (localStorage.getItem("beltran.resultLayout") === "tabs" ? "tabs" : "stacked"),
  );
  useEffect(() => { localStorage.setItem("beltran.resultLayout", resultLayout); }, [resultLayout]);
  const [queriesTab, setQueriesTab] = useState<QueriesTab | null>(null);
  // Abas que devem EXECUTAR assim que conectarem (fluxo "Executar pede a
  // conexão"): mapeia id da aba → modo de execução pendente.
  const pendingRunRef = useRef<Map<string, "statement" | "script">>(new Map());
  // Diálogos in-app (texto/confirmação) — extraídos para um hook próprio.
  const { askText, askTextAsync, askConfirm, askChoice, askPick, showError, dialogs } = useDialogs();
  const { history, setHistory, clearAll: clearHistoryAll, pruneOlder } = useHistory(askConfirm);
  // Abas exibindo o resultado como gráfico em vez de grade.
  const [chartTabs, setChartTabs] = useState<Set<string>>(new Set());
  // Grids destacados em janelas próprias — extraído para um hook.
  const { detachedTabs, detachedTabsRef, detachGrid, reattachGrid } = useDetachedGrids(
    tabs,
    profiles,
    tabsRef,
  );
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [backupTarget, setBackupTarget] = useState<{
    profile: ConnectionProfile;
    namespace: string;
  } | null>(null);
  const [importTarget, setImportTarget] = useState<{
    profile: ConnectionProfile;
    namespace: string;
  } | null>(null);
  const [erTarget, setErTarget] = useState<{
    profile: ConnectionProfile;
    namespace: string;
  } | null>(null);
  const [designTarget, setDesignTarget] = useState<{
    profile: ConnectionProfile;
    namespace: string;
  } | null>(null);
  const [compareTarget, setCompareTarget] = useState<{
    result: CompareResult;
    leftName: string;
    rightName: string;
    keyColName: string;
  } | null>(null);
  const [dataDiffTarget, setDataDiffTarget] = useState<{
    profile: ConnectionProfile;
    namespace: string;
    table: string;
  } | null>(null);
  const [sessionModalOpen, setSessionModalOpen] = useState(false);
  const [alterTarget, setAlterTarget] = useState<{
    profile: ConnectionProfile;
    namespace: string;
    table: string;
    columns: Array<{ name: string; dataType: string; nullable: boolean }>;
  } | null>(null);
  const [permsTarget, setPermsTarget] = useState<{
    profile: ConnectionProfile;
    user: DbUser;
    namespaces: string[];
  } | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [nsByProfile, setNsByProfile] = useState<Record<string, string[]>>({});

  const openSchemaDiff = useCallback(async () => {
    const entries = await Promise.all(
      profiles
        .filter((p) => explorerSessions[p.id])
        .map(async (p) => {
          try {
            return [p.id, await listNamespaces(explorerSessions[p.id], p.driver)] as const;
          } catch {
            return [p.id, []] as const;
          }
        }),
    );
    setNsByProfile(Object.fromEntries(entries));
    setDiffOpen(true);
  }, [profiles, explorerSessions]);

  // Ferramenta de verdade não mostra menu de navegador: o menu nativo do
  // webview é suprimido e cada área tem o seu próprio (Monaco tem o dele).
  useEffect(() => {
    const suppress = (e: MouseEvent) => e.preventDefault();
    document.addEventListener("contextmenu", suppress);
    return () => document.removeEventListener("contextmenu", suppress);
  }, []);

  // ⌘/Ctrl+A preso ao box: sem isso, o "selecionar tudo" nativo pega TODOS os
  // trechos `user-select: text` de uma vez (editor + mensagens + erro + histórico),
  // como numa página web. Numa ferramenta desktop o "tudo" é o box onde o cursor
  // está. Campos editáveis e o Monaco cuidam do próprio ⌘A (têm foco → passam).
  useEffect(() => {
    // Boxes de conteúdo que podem receber um "selecionar tudo" próprio.
    const BOXES =
      ".messages-view, .query-error, .cell-viewer, .viewer-pre, .stats-panel," +
      " .plan-view, .plan-body, .plan-raw, .history-sql, .history-meta," +
      " .grid-message, .grid-truncated, .jt-root, .rv-field, .nb-md";
    const EDITABLE = '.monaco-editor, input, textarea, [contenteditable="true"]';
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "a" && e.key !== "A") return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const active = document.activeElement;
      // Foco num campo editável (inclui a textarea interna do Monaco): ele resolve.
      if (active && active.closest(EDITABLE)) return;
      // Fora de campo editável: nunca deixa o navegador varrer a página inteira.
      e.preventDefault();
      const sel = window.getSelection();
      const anchor = sel?.anchorNode ?? null;
      const start = anchor instanceof Element ? anchor : anchor?.parentElement ?? null;
      const box = start?.closest(BOXES) ?? null;
      if (box && sel) {
        const range = document.createRange();
        range.selectNodeContents(box);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const showMenu = useCallback((e: React.MouseEvent, items: MenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, items });
  }, []);

  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;

  // Linguagem do editor por engine (editorlang.ts): MCP e MongoDB têm realce próprio,
  // o resto usa SQL. (perfis derivados de PG "real::banco" caem no id real.)
  const editorLanguage = (() => {
    const pid = activeTab?.profileId;
    if (!pid) return "sql";
    const real = pid.includes("::") ? pid.slice(0, pid.indexOf("::")) : pid;
    return editorLanguageFor(profiles.find((p) => p.id === real)?.driver);
  })();

  // Senhas vivem no Keychain; este cache evita reconsultas na mesma sessão.

  useWorkspacePersistence({
    profiles,
    setProfiles,
    passwordsRef,
    tabs,
    setTabs,
    activeTabId,
    setActiveTabId,
    groups,
    setGroups,
    workspaces,
    currentWorkspaceId,
    setWorkspaces,
    setCurrentWorkspaceId,
  });

  // O autocomplete busca tabelas/colunas da conexão da aba ativa (e o driver,
  // para o Mongo usar o autocomplete de coleções/campos/operadores).
  useEffect(() => {
    const p = profiles.find((pr) => pr.id === activeTab?.profileId);
    setCompletionProfile(activeTab?.profileId ?? null, p?.driver ?? null);
  }, [activeTab?.profileId, profiles]);

  // Autosuggest estilo shell: alimenta o provider com o SQL do histórico —
  // FILTRADO pelo engine da conexão ativa. Sem isso, um `sys.tables` rodado num
  // SQL Server vazava como sugestão fantasma num Postgres (dialetos diferentes).
  useEffect(() => {
    const driverOf = (pid: string) => {
      const real = pid.includes("::") ? pid.slice(0, pid.indexOf("::")) : pid;
      return profiles.find((p) => p.id === real)?.driver;
    };
    const activeDriver = driverOf(activeTab?.profileId ?? "");
    const sqls = activeDriver
      ? history.filter((h) => driverOf(h.profileId) === activeDriver).map((h) => h.sql)
      : history.map((h) => h.sql);
    setAutosuggestHistory(sqls);
  }, [history, activeTab?.profileId, profiles]);

  // Zoom da interface (nativo do webview; CSS fora do Tauri) — aplica, persiste, relayouta.
  useEffect(() => {
    void applyUiZoom(uiZoom);
    saveUiZoom(uiZoom);
    editorRef.current?.layout();
  }, [uiZoom]);

  // Zoom do editor (fontSize do Monaco) — só persiste; o Editor lê `editorFont`.
  useEffect(() => {
    saveEditorFont(editorFont);
    editorRef.current?.layout();
  }, [editorFont]);

  const bumpUiZoom = useCallback((dir: 1 | -1) => setUiZoom((z) => stepUiZoom(z, dir)), []);
  const bumpEditorFont = useCallback((dir: 1 | -1) => setEditorFont((f) => stepEditorFont(f, dir)), []);

  // Correção do "zuado" ao mover entre monitores de DPI/resolução diferentes:
  // no WKWebView a camada pode ficar borrada/mal dimensionada até um repaint.
  // A cada troca de escala forçamos relayout do editor e um nudge de 1px na
  // janela (re-rasteriza), reaplicando o zoom da interface.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    const win = getCurrentWindow();
    win
      .onScaleChanged(async () => {
        await applyUiZoom(uiZoom);
        editorRef.current?.layout();
        window.dispatchEvent(new Event("resize"));
        try {
          const size = await win.innerSize();
          await win.setSize(new PhysicalSize(size.width + 1, size.height));
          await win.setSize(new PhysicalSize(size.width, size.height));
        } catch {
          // sem permissão de set-size (ou fora do Tauri) — o relayout já ajuda.
        }
      })
      .then((u) => {
        unlisten = u;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, [uiZoom]);

  const patchTab = useCallback((id: string, patch: Partial<QueryTab>) => {
    setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }, []);

  // Auto-fecha streams OCIOSOS (libera a txn read-only que um stream abandonado
  // segura no PG). Varre a cada 20s; encerra os sem atividade há > IDLE_STREAM_MS.
  useEffect(() => {
    const tick = () => {
      const now = Date.now();
      const seen = streamSeenRef.current;
      const active = new Set<string>();
      for (const t of tabsRef.current) {
        if (t.stream && !t.stream.done) {
          active.add(t.stream.id);
          if (!seen.has(t.stream.id)) seen.set(t.stream.id, now); // 1ª vez visto
        }
      }
      for (const id of [...seen.keys()]) if (!active.has(id)) seen.delete(id);
      for (const { tabId, streamId } of idleStreamsToStop(tabsRef.current, seen, now, IDLE_STREAM_MS)) {
        void streamStop(streamId);
        patchTab(tabId, { stream: { id: streamId, done: true } });
        seen.delete(streamId);
      }
    };
    const timer = setInterval(tick, 20_000);
    return () => clearInterval(timer);
  }, [patchTab]);

  const { reconnectTab, openSession, cancelConnect, switchDatabase: switchTabDb } = useTabConnect({
    tabs,
    profiles,
    patchTab,
    resolveProfile,
    ensureCatalog,
    syncExplorerForTab,
    pendingRunRef,
  });

  const newTab = useCallback(
    async (
      profile: ConnectionProfile | null,
      initialSql = "",
      kind: QueryTab["kind"] = "query",
      groupId: string | null = null,
      database?: string,
    ) => {
      // Perfil DERIVADO por banco (id "real::banco", vindo do explorer): resolve
      // para o perfil REAL + banco-alvo, para a aba referenciar um profileId válido.
      if (profile?.id.includes("::")) {
        const realId = profile.id.split("::")[0];
        const real = profiles.find((p) => p.id === realId);
        if (real) {
          database = database ?? profile.database;
          profile = real;
        }
      }
      if (profile) lastProfileIdRef.current = profile.id;
      tabCounter += 1;
      const tab: QueryTab = {
        id: crypto.randomUUID(),
        kind,
        // Nome genérico e curto (previsível "SQLQueryN"). A conexão
        // é sinalizada pelo ícone do engine na aba + o chip de conexão; o usuário
        // pode renomear a aba (menu ou duplo-clique).
        title:
          kind === "monitor"
            ? `Monitor ${tabCounter}`
            : kind === "notebook"
              ? `${t("tab.notebook")} ${tabCounter}`
              : kind === "diff"
                ? "Diff"
                : kind === "agents"
                  ? t("tab.agents")
                  : `${t("tab.query")} ${tabCounter}`,
        // A aba de agentes não é uma conexão: sem perfil âncora (senão herda o chip/ícone dele).
        profileId: profile?.id ?? "",
        database,
        sessionId: null,
        sql: initialSql,
        executing: false,
        outcome: null,
        error: null,
        activeResultSet: 0,
        maxRows: 10_000,
        runSeq: 0,
        source: null,
        plan: null,
        stream: null,
        color: null,
        groupId,
        autocommit: true,
        txnActive: false,
        cells:
          kind === "notebook"
            ? [
                { id: crypto.randomUUID(), kind: "md", text: t("notebook.starter") },
                { id: crypto.randomUUID(), kind: "sql", text: "" },
              ]
            : undefined,
      };
      setTabs((prev) => [...prev, tab]);
      setActiveTabId(tab.id);
      // 1ª conexão sempre EXPLÍCITA: uma aba de query só abre sessão viva se o
      // banco já foi conectado nesta sessão (pelo explorer ou por outra aba).
      // Senão a aba fica desconectada e o usuário conecta pela barra de status.
      // Monitores, abertos a partir de uma ação por-conexão, seguem conectando.
      // A aba de auditoria dos agentes só lê o log: nunca abre conexão.
      const alreadyConnected =
        profile !== null &&
        kind !== "agents" &&
        (kind === "monitor" ||
        kind === "notebook" || // notebook conecta na hora para rodar as células
        !!explorerSessions[profile.id] ||
        tabsRef.current.some((t) => t.profileId === profile.id && t.sessionId));
      // Cada aba tem sua PRÓPRIA conexão: execução paralela entre abas e cancelar uma
      // query nunca afeta outra aba. `database` (PG sem banco fixo) é o banco-alvo.
      if (alreadyConnected && profile) await openSession(tab.id, profile, database);
      return tab.id;
    },
    [openSession, explorerSessions, profiles],
  );

  /**
   * Notebook híbrido: garante uma sessão viva para a conexão de uma célula.
   * A conexão do caderno usa `sessionId`; as demais ficam em `cellSessions`
   * (reusadas entre células da mesma conexão). Devolve o sessionId ou null.
   */
  const ensureCellSession = useCallback(
    async (tabId: string, profileId: string): Promise<string | null> => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab) return null;
      if (profileId === tab.profileId) return tab.sessionId;
      const existing = tab.cellSessions?.[profileId];
      if (existing) return existing;
      const profile = profiles.find((p) => p.id === profileId);
      if (!profile) return null;
      try {
        const sessionId = await createSession(await resolveProfile(profile));
        const cur = tabsRef.current.find((t) => t.id === tabId)?.cellSessions ?? {};
        patchTab(tabId, { cellSessions: { ...cur, [profileId]: sessionId } });
        ensureCatalog(sessionId, profile.driver, profile.id);
        return sessionId;
      } catch {
        return null;
      }
    },
    [profiles, resolveProfile, patchTab, ensureCatalog],
  );

  const closeTab = useCallback(
    (id: string) => {
      const tab = tabs.find((t) => t.id === id);
      if (tab?.sessionId) void closeSession(tab.sessionId);
      // Notebook híbrido: fecha também as sessões por-célula.
      if (tab?.cellSessions) for (const sid of Object.values(tab.cellSessions)) void closeSession(sid);
      if (tab?.stream) void streamStop(tab.stream.id);
      setTabs((prev) => {
        const next = prev.filter((t) => t.id !== id);
        if (activeTabId === id) {
          setActiveTabId(next.length ? next[next.length - 1].id : null);
        }
        return next;
      });
    },
    [tabs, activeTabId],
  );

  const { runActiveTab, cancelActiveTab } = useQueryRunner({
    tabs,
    activeTabId,
    profiles,
    editorRef,
    detachedTabsRef,
    patchTab,
    setHistory,
    askConfirm,
    askTextAsync,
    resolveProfile,
  });

  // Cancela a query ativa e mostra "cancelada em X ms" (latência real do cancel
  // out-of-band). Usado pela toolbar e pela paleta de comandos.
  const cancelWithToast = useCallback(() => {
    void cancelActiveTab().then((ms) => {
      if (ms != null) {
        setExportNote(t("note.cancelledIn", { ms }));
        setTimeout(() => setExportNote(null), 3000);
      }
    });
  }, [cancelActiveTab]);

  // "Executar pede a conexão": quando uma aba pendente ganha sessão, roda-a.
  useEffect(() => {
    for (const t of tabs) {
      const mode = pendingRunRef.current.get(t.id);
      if (mode && t.sessionId && !t.connecting) {
        pendingRunRef.current.delete(t.id);
        if (t.id === activeTabId) void runActiveTab(mode);
      }
    }
  }, [tabs, activeTabId, runActiveTab]);

  // First-run: conexão Demo + aba de consulta + guia de agentes (ver useFirstRunSeed).
  useFirstRunSeed({ profiles, setProfiles, newTab });

  /**
   * Ao mandar Executar numa aba DESCONECTADA, pergunta em qual conexão conectar
   * (menu) e roda assim que conectar. Conectada, executa direto.
   */
  // Conexões compatíveis com a aba: mesma família de SGBD (uma query de Kafka
  // não deve oferecer SQL Server/MySQL). Se o driver de origem for desconhecido
  // (perfil removido), oferece todas.
  const compatibleProfiles = (tab: QueryTab): ConnectionProfile[] => {
    const d = profiles.find((p) => p.id === tab.profileId)?.driver;
    return d ? profiles.filter((p) => sameFamily(p.driver, d)) : profiles;
  };

  // Conecta a aba e enfileira a execução p/ assim que a sessão nascer (o effect
  // acima dispara o run). Usado tanto pelo botão quanto pelo atalho de teclado.
  const connectThenRun = (tabId: string, profileId: string, mode: "statement" | "script") => {
    pendingRunRef.current.set(tabId, mode);
    void reconnectTab(tabId, profileId);
  };

  // Executar numa aba desconectada. A decisão (conectar direto ou pedir a conexão)
  // é a mesma para o botão e para o teclado — ver runTargetFor.
  const runOrPickConnection = (e: React.MouseEvent | null, mode: "statement" | "script") => {
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab || tab.kind !== "query" || (tab.sessionId && !tab.connecting)) {
      void runActiveTab(mode);
      return;
    }
    if (tab.connecting) {
      pendingRunRef.current.set(tab.id, mode); // já conectando: só garante que roda ao fim
      return;
    }
    const target = runTargetFor(tab, profiles, compatibleProfiles(tab));
    if (target.kind === "connect") {
      connectThenRun(tab.id, target.profileId, mode);
    } else if (target.kind === "none") {
      const msg = t(target.reason === "noConnections" ? "tab.err.noConnections" : "tab.err.noCompatible");
      patchTab(tab.id, { error: msg, resultView: "messages" });
    } else {
      const items = target.options.map((p) => ({
        label: p.id === tab.profileId ? `${p.name}  ✓` : p.name,
        onClick: () => connectThenRun(tab.id, p.id, mode),
      }));
      // Do teclado não há posição de mouse: ancora o seletor no topo-centro.
      if (e) showMenu(e, items);
      else setMenu({ x: Math.max(12, Math.round(window.innerWidth / 2) - 120), y: 96, items });
    }
  };
  const runOrConnect = (mode: "statement" | "script") => runOrPickConnection(null, mode);

  /** Finaliza a transação manual da aba ativa (COMMIT ou ROLLBACK). */
  const endTransaction = useCallback(
    async (kind: "commit" | "rollback") => {
      const tab = tabs.find((t) => t.id === activeTabId);
      if (!tab || !tab.sessionId || !tab.txnActive) return;
      try {
        await execute(tab.sessionId, kind === "commit" ? "COMMIT" : "ROLLBACK", 10);
        patchTab(tab.id, { txnActive: false });
        setExportNote(t(kind === "commit" ? "note.txCommitted" : "note.txRolledBack"));
        setTimeout(() => setExportNote(null), 3000);
      } catch (e) {
        patchTab(tab.id, { error: String(e) });
      }
    },
    [tabs, activeTabId, patchTab],
  );

  const loadingMoreRef = useRef(false);
  // Última atividade de cada stream (streamId → ms) para auto-fechar ociosos.
  const streamSeenRef = useRef<Map<string, number>>(new Map());
  const loadMoreRows = useCallback(async () => {
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab?.stream || tab.stream.done || loadingMoreRef.current) return;
    const streamId = tab.stream.id;
    loadingMoreRef.current = true;
    streamSeenRef.current.set(streamId, Date.now()); // atividade → adia o auto-fechar
    try {
      const page = await streamNext(streamId);
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== tab.id || !t.outcome || !t.stream) return t;
          const rs0 = t.outcome.result_sets[0];
          return {
            ...t,
            outcome: {
              ...t.outcome,
              result_sets: [{ ...rs0, rows: [...rs0.rows, ...page.rows] }],
            },
            stream: { ...t.stream, done: page.done },
          };
        }),
      );
      if (page.done) void streamStop(streamId);
    } catch (e) {
      patchTab(tab.id, { error: `stream interrompido: ${e}`, stream: null });
    } finally {
      loadingMoreRef.current = false;
    }
  }, [tabs, activeTabId, patchTab]);


  const formatActiveSql = useCallback(() => {
    const tab = tabs.find((t) => t.id === activeTabId);
    const profile = profiles.find((p) => p.id === tab?.profileId);
    if (!tab || tab.kind !== "query" || !tab.sql.trim()) return;
    const fmt = (sql: string) =>
      formatSql(sql, {
        language:
          profile?.driver === "mysql"
            ? "mysql"
            : profile?.driver === "sqlserver"
              ? "tsql"
              : profile?.driver === "clickhouse"
                ? "sql"
                : "postgresql",
        keywordCase: "upper",
      });
    try {
      const editor = editorRef.current;
      const sel = editor?.getSelection();
      // Com seleção não-vazia: formata só o trecho (preserva o resto e o undo).
      if (editor && sel && !sel.isEmpty()) {
        const src = editor.getModel()?.getValueInRange(sel) ?? "";
        if (src.trim()) {
          editor.executeEdits("format-selection", [{ range: sel, text: fmt(src) }]);
          return;
        }
      }
      patchTab(tab.id, { sql: fmt(tab.sql) });
    } catch {
      // SQL não-parseável (ex.: script parcial): mantém como está
    }
  }, [tabs, activeTabId, profiles, patchTab]);

  /** Dispara uma ação nativa do Monaco (find, replace, comentar…). */
  const runEditorAction = useCallback((action: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    editor.getAction(action)?.run();
  }, []);

  // Atalhos/ações do editor passam por runOrConnect: numa aba desconectada,
  // conecta e roda em vez de não fazer nada (#9).
  const runRef = useRef(runOrConnect);
  runRef.current = runOrConnect;
  const saveActiveSql = useCallback(async () => {
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab || tab.kind !== "query" || !tab.sql.trim()) return;
    const path = await save({
      defaultPath: `${tab.title.replace(/[^\w.-]+/g, "_")}.sql`,
      filters: [{ name: "SQL", extensions: ["sql"] }],
    });
    if (!path) return;
    try {
      await invoke("save_text_file", { path, content: tab.sql });
      setExportNote(t("note.saved", { path }));
      setTimeout(() => setExportNote(null), 4000);
    } catch (e) {
      setExportNote(t("note.saveFailed", { error: String(e) }));
    }
  }, [tabs, activeTabId]);

  // Cadernos ↔ biblioteca em pasta (abrir/salvar/importar/exportar + sync).
  const { saveActiveDoc, exportActiveDoc, openDoc, importDoc } = useDocFiles({
    tabs, activeTabId, profiles, library, patchTab, newTab, askText, askChoice,
    note: (text, ms = 3000) => { setExportNote(text); setTimeout(() => setExportNote(null), ms); },
  });

  // Auditoria: exporta TODO o histórico executado como CSV (log auditável).
  const exportAuditLog = useCallback(async () => {
    if (history.length === 0) return;
    const esc = (s: string) => `"${(s ?? "").replace(/"/g, '""')}"`;
    // Cabeçalho do CSV de auditoria: formato de arquivo, fixo (não traduzido).
    const header = "timestamp,connection,status,duration_ms,rows,sql";
    const lines = history.map((h) =>
      [
        esc(new Date(h.at).toISOString()),
        esc(h.profileName),
        h.error ? "error" : "ok",
        h.elapsedMs ?? "",
        h.rows ?? "",
        esc(h.sql.replace(/\s+/g, " ")),
      ].join(","),
    );
    const csv = [header, ...lines].join("\n");
    const path = await save({
      defaultPath: `beltran-auditoria-${new Date().toISOString().slice(0, 10)}.csv`,
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    if (!path) return;
    try {
      await invoke("save_text_file", { path, content: csv });
      setExportNote(t("note.auditSaved", { path }));
      setTimeout(() => setExportNote(null), 4000);
    } catch (e) {
      setExportNote(t("note.auditFailed", { error: String(e) }));
    }
  }, [history]);

  const formatRef = useRef(formatActiveSql);
  formatRef.current = formatActiveSql;
  const saveRef = useRef<() => void | Promise<void>>(() => {});
  saveRef.current = saveActiveSql;

  // Atalhos globais: Cmd+K palette, Cmd+T nova aba, Cmd+W fecha aba, Cmd+I copiloto.
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [objSearchOpen, setObjSearchOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  // Uso recente de abas (mais recente primeiro) — alimenta o switcher (⌘E).
  const [mru, setMru] = useState<string[]>([]);
  useEffect(() => {
    if (activeTabId) setMru((prev) => [activeTabId, ...prev.filter((id) => id !== activeTabId)]);
  }, [activeTabId]);

  // ⌘/Ctrl+P: busca global de objetos (tabelas/colunas de todas as conexões).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === "p" || e.key === "P")) {
        e.preventDefault();
        setObjSearchOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (e.key === "y" || e.key === "Y")) {
        e.preventDefault(); // ⌘/Ctrl+Y: histórico de consultas
        setQueriesTab((v) => (v ? null : "history"));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const [aiOpen, setAiOpen] = useState(false);
  const shortcutsRef = useRef({ newTabShortcut: () => {}, closeTabShortcut: () => {} });
  shortcutsRef.current = {
    newTabShortcut: () => {
      const profile =
        profiles.find((p) => p.id === activeTab?.profileId) ??
        profiles.find((p) => p.id === lastProfileIdRef.current) ??
        profiles[0];
      // Nova aba herda o grupo da aba ativa, como nos navegadores.
      if (profile) void newTab(profile, "", "query", activeTab?.groupId ?? null);
    },
    closeTabShortcut: () => {
      if (activeTabId) closeTab(activeTabId);
    },
  };
  useGlobalShortcuts({
    palette: () => setPaletteOpen((v) => !v),
    newTab: () => shortcutsRef.current.newTabShortcut(),
    closeTab: () => shortcutsRef.current.closeTabShortcut(),
    ai: () => AI_ENABLED && setAiOpen((v) => !v),
    save: () => void saveRef.current(),
    tabSwitcher: () => setSwitcherOpen((v) => !v),
    toggleSidebar: () => toggleSidebar(),
    zoomIn: () => bumpUiZoom(1),
    zoomOut: () => bumpUiZoom(-1),
    zoomReset: () => setUiZoom(UI_ZOOM.default),
  });

  const handleEditorMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    defineMonacoThemes(monaco);
    monaco.editor.setTheme(monacoThemeFor(theme));
    registerSqlCompletion(monaco);
    registerJoinHighlight(monaco);
    registerEditorLanguages(monaco);
    registerRunGutter(editor, monaco, () => void runRef.current("statement"));
    // F5 e ⌘/Ctrl+Enter: statement sob o cursor (ou a seleção).
    editor.addCommand(monaco.KeyCode.F5, () => void runRef.current("statement"));
    editor.addCommand(
      monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter,
      () => void runRef.current("statement"),
    );
    // ⌘/Ctrl+Shift+Enter: script inteiro da aba.
    editor.addCommand(
      monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter,
      () => void runRef.current("script"),
    );
    editor.addCommand(
      monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyF,
      () => formatRef.current(),
    );
    // Ctrl+Setas: pula palavra a palavra pelo SQL (WinCtrl = tecla Ctrl física no
    // macOS). Com Shift, estende a seleção.
    const word = (cmd: string) => () => editor.trigger("keyboard", cmd, {});
    editor.addCommand(monaco.KeyMod.WinCtrl | monaco.KeyCode.LeftArrow, word("cursorWordLeft"));
    editor.addCommand(monaco.KeyMod.WinCtrl | monaco.KeyCode.RightArrow, word("cursorWordRight"));
    editor.addCommand(
      monaco.KeyMod.WinCtrl | monaco.KeyMod.Shift | monaco.KeyCode.LeftArrow,
      word("cursorWordLeftSelect"),
    );
    editor.addCommand(
      monaco.KeyMod.WinCtrl | monaco.KeyMod.Shift | monaco.KeyCode.RightArrow,
      word("cursorWordRightSelect"),
    );
    // ⌘K/Ctrl+K abre a paleta MESMO com o editor focado. No macOS o Monaco usa
    // ⌘K como prefixo de chord (⌘K ⌘C etc.) e engole o evento antes do listener
    // global; registrar a tecla direta aqui preempta o chord.
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, () =>
      setPaletteOpen(true),
    );
    editor.addAction({
      id: "beltran.run",
      label: t("editor.menu.runStatement", { key: kbd("Enter") }),
      contextMenuGroupId: "navigation",
      contextMenuOrder: 0,
      run: () => void runRef.current("statement"),
    });
    editor.addAction({
      id: "beltran.runScript",
      label: t("editor.menu.runScript", { key: kbd("Enter", { shift: true }) }),
      contextMenuGroupId: "navigation",
      contextMenuOrder: 1,
      run: () => void runRef.current("script"),
    });
    editor.addAction({
      id: "beltran.format",
      label: t("editor.menu.format", { key: kbd("F", { shift: true }) }),
      contextMenuGroupId: "navigation",
      contextMenuOrder: 1,
      run: () => formatRef.current(),
    });
    editor.addAction({
      id: "beltran.gotoDefinition",
      label: t("editor.menu.gotoDdl"),
      keybindings: [monaco.KeyCode.F12],
      contextMenuGroupId: "navigation",
      contextMenuOrder: 2,
      run: () => gotoDefRef.current(),
    });
  };

  const openTable = useCallback(
    async (profile: ConnectionProfile, namespace: string, table: string) => {
      const tabId = await newTab(profile, selectTopQuery(profile.driver, namespace, table));
      // "Abrir dados" = já mostrar as linhas: roda o SELECT
      // assim que a aba conectar (o effect de pendingRun dispara sozinho).
      pendingRunRef.current.set(tabId, "statement");
      // PK conhecida → grid editável (UPDATE/DELETE gerados por linha).
      const explorerSession = explorerSessions[profile.id];
      if (explorerSession) {
        try {
          const pk = await getPrimaryKey(explorerSession, profile.driver, namespace, table);
          const edges = await listForeignKeys(explorerSession, profile.driver, namespace);
          const fks: Record<string, { refTable: string; refColumn: string }> = {};
          for (const e of edges) {
            if (e.table === table) fks[e.column] = { refTable: e.refTable, refColumn: e.refColumn };
          }
          patchTab(tabId, { source: { namespace, table, pk, fks } });
        } catch {
          // sem PK detectável, a aba fica somente leitura
        }
      }
    },
    [newTab, explorerSessions, patchTab],
  );

  // Edição em linha do grid (ligar, aplicar, gerar script).
  const { enableGridEdit, gridEditing } = useGridEdit({
    tabs, activeTabId, profiles, explorerSessions, patchTab, newTab, askConfirm, askPick,
  });

  // Janela destacada pediu para editar: traz o grid de volta e liga o modo
  // edição na janela principal (sem escrita bidirecional entre janelas).
  const reattachRef = useRef(reattachGrid);
  reattachRef.current = reattachGrid;
  const enableEditRef = useRef(enableGridEdit);
  enableEditRef.current = enableGridEdit;
  useEffect(() => {
    const un = listen<string>("results-request-edit", (ev) => {
      const tabId = ev.payload;
      void reattachRef.current(tabId);
      setActiveTabId(tabId);
      void enableEditRef.current(tabId);
      void getCurrentWindow().setFocus();
    });
    return () => void un.then((f) => f());
  }, []);

  /** Roda o SQL da aba ativa numa segunda conexão e abre o diff lado a lado. */
  const compareActiveWith = useCallback(
    async (profileB: ConnectionProfile) => {
      const tab = tabs.find((t) => t.id === activeTabId);
      if (!tab || tab.kind !== "query") return;
      const profileA = profiles.find((p) => p.id === tab.profileId);
      const resultA = tab.outcome?.result_sets[tab.activeResultSet];
      if (!resultA || resultA.columns.length === 0) return;
      setExportNote(t("note.comparingWith", { name: profileB.name }));
      let session: string | null = null;
      try {
        session = await createSession(await resolveProfile(profileB));
        const outcome = await execute(session, tab.sql, tab.maxRows);
        const resultB = outcome.result_sets[0];
        if (!resultB) {
          setExportNote(t("note.compareNoResult"));
          return;
        }
        setCompareTarget({
          result: compareResultSets(resultA, resultB, 0),
          leftName: profileA?.name ?? t("diff.current"),
          rightName: profileB.name,
          keyColName: resultA.columns[0]?.name ?? "",
        });
        setExportNote(null);
      } catch (e) {
        setExportNote(t("note.compareFailed", { error: explainConnError(String(e)).title }));
      } finally {
        if (session) void closeSession(session);
      }
    },
    [tabs, activeTabId, profiles, resolveProfile],
  );

  const openCompareMenu = useCallback(
    (e: React.MouseEvent) => {
      const tab = tabs.find((t) => t.id === activeTabId);
      const others = profiles.filter((p) => p.id !== tab?.profileId);
      if (others.length === 0) {
        setExportNote(t("note.compareNeedsConnection"));
        return;
      }
      showMenu(
        e,
        others.map((p) => ({ label: p.name, onClick: () => void compareActiveWith(p) })),
      );
    },
    [tabs, activeTabId, profiles, showMenu, compareActiveWith],
  );

  const runExplain = useCallback(
    async (mode: PlanMode) => {
      const tab = tabs.find((t) => t.id === activeTabId);
      const profile = profiles.find((p) => p.id === tab?.profileId);
      if (!tab || !profile || !tab.sessionId || tab.executing) return;
      const editor = editorRef.current;
      let sql = tab.sql;
      const selection = editor?.getSelection();
      if (editor && selection && !selection.isEmpty()) {
        sql = editor.getModel()?.getValueInRange(selection) ?? sql;
      }
      if (!sql.trim()) return;
      patchTab(tab.id, { executing: true, startedAt: Date.now(), error: null });
      try {
        const sid = tab.sessionId;
        const raw = await explainRaw(profile.driver, mode, sql, (q) => execute(sid, q, 10_000));
        patchTab(tab.id, { executing: false, plan: { mode, raw }, resultView: "plan" });
      } catch (e) {
        patchTab(tab.id, { executing: false, error: String(e), resultView: "messages" });
      }
    },
    [tabs, activeTabId, profiles, patchTab],
  );

  const openCount = useCallback(
    (profile: ConnectionProfile, namespace: string, table: string) => {
      const q = profile.driver === "postgres" ? '"' : "`";
      void newTab(
        profile,
        `SELECT COUNT(*) AS total FROM ${q}${namespace}${q}.${q}${table}${q};`,
      );
    },
    [newTab],
  );

  const {
    closeOtherTabs,
    togglePin,
    duplicateTab,
    closeAllTabs,
    dragTabId,
    dropIndex,
    setDragTabId,
    setDropIndex,
    dropTabAt,
    moveTabToGroup,
    createGroupWith,
    closeGroup,
    ungroup,
  } = useTabGroups({
    tabs,
    setTabs,
    groups,
    setGroups,
    activeTabId,
    setActiveTabId,
    setEditingGroupId,
    profiles,
    tabColors: TAB_COLORS,
    newTab,
  });
  // Modo Diff: compara duas FONTES lado a lado, e o diff é dos
  // RESULTADOS. Cada lado é o resultado de uma aba OU uma consulta de rascunho
  // (escolhe conexão, escreve o SQL e executa ali mesmo). Abas entram por
  // arraste (zonas A/B), pelo seletor, ou o lado vira consulta.
  type DiffResult = { columns: string[]; rows: (string | null)[][] };
  type DiffSource =
    | { kind: "tab"; tabId: string }
    | { kind: "query"; profileId: string | null; sql: string; result: DiffResult | null; error: string | null; running: boolean; sessionId: string | null };
  const [diffTabId, setDiffTabId] = useState<string | null>(null);
  const [srcA, setSrcA] = useState<DiffSource | null>(null);
  const [srcB, setSrcB] = useState<DiffSource | null>(null);
  const [dropZone, setDropZone] = useState<string | null>(null);
  // Refs para os handlers de execução não capturarem estado velho.
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;
  const srcARef = useRef(srcA);
  srcARef.current = srcA;
  const srcBRef = useRef(srcB);
  srcBRef.current = srcB;
  const setSrc = (zone: string, src: DiffSource | null) => (zone === "a" ? setSrcA(src) : setSrcB(src));
  const patchSrc = (zone: "a" | "b", patch: Partial<Extract<DiffSource, { kind: "query" }>>) =>
    (zone === "a" ? setSrcA : setSrcB)((s) => (s && s.kind === "query" ? { ...s, ...patch } : s));
  const assignDiff = useCallback((zone: string, tabId: string) => setSrc(zone, { kind: "tab", tabId }), []);
  const newDiffQuery = (): DiffSource => ({
    kind: "query",
    profileId: profilesRef.current[0]?.id ?? null,
    sql: "",
    result: null,
    error: null,
    running: false,
    sessionId: null,
  });
  const pickQuery = useCallback((zone: "a" | "b") => setSrc(zone, newDiffQuery()), []);
  const editSql = useCallback((zone: "a" | "b", sql: string) => patchSrc(zone, { sql }), []);
  const setConn = useCallback((zone: "a" | "b", profileId: string) => {
    const cur = zone === "a" ? srcARef.current : srcBRef.current;
    // Troca de conexão: fecha a sessão dedicada antiga e zera o resultado.
    if (cur?.kind === "query" && cur.sessionId) void closeSession(cur.sessionId);
    patchSrc(zone, { profileId, sessionId: null, result: null, error: null });
  }, []);
  const runDiffQuery = useCallback(async (zone: "a" | "b") => {
    const src = zone === "a" ? srcARef.current : srcBRef.current;
    if (!src || src.kind !== "query" || !src.profileId || !src.sql.trim()) return;
    const profile = profilesRef.current.find((p) => p.id === src.profileId);
    if (!profile) return;
    patchSrc(zone, { running: true, error: null });
    // Sessão DEDICADA por lado (não brigar com o explorer nem entre A/B na mesma
    // conexão). Cria sob demanda; se a sessão morreu, recria e tenta 1x.
    const runOn = async (sid: string) => execute(sid, src.sql, 10_000);
    try {
      let sid = src.sessionId;
      let out;
      if (sid) {
        try {
          out = await runOn(sid);
        } catch (e) {
          if (/sess/i.test(String(e))) sid = null;
          else throw e;
        }
      }
      if (!out) {
        sid = await createSession(await resolveProfile(profile));
        // Popula o catálogo de autocomplete desta conexão (a sessão é dedicada,
        // então o explorer não fez isso por nós).
        ensureCatalog(sid, profile.driver, profile.id, false);
        patchSrc(zone, { sessionId: sid });
        out = await runOn(sid);
      }
      const rs = out.result_sets[0];
      const result: DiffResult =
        rs && rs.columns.length > 0
          ? { columns: rs.columns.map((c) => c.name), rows: rs.rows }
          : { columns: [t("explorer.meta.noColumns")], rows: (out.messages ?? []).map((m) => [m]) };
      patchSrc(zone, { result, error: null, running: false });
    } catch (e) {
      patchSrc(zone, { error: String(e), running: false });
    }
  }, [resolveProfile, ensureCatalog]);
  const runBothDiff = useCallback(() => {
    void runDiffQuery("a");
    void runDiffQuery("b");
  }, [runDiffQuery]);
  // Cancela a consulta em execução de um lado do diff (out-of-band, no servidor).
  // O execute em voo rejeita e o catch de runDiffQuery zera o `running`.
  const cancelDiffQuery = useCallback(async (zone: "a" | "b") => {
    const cur = zone === "a" ? srcARef.current : srcBRef.current;
    if (cur?.kind === "query" && cur.running && cur.sessionId) {
      try {
        await cancelQuery(cur.sessionId);
      } catch {
        /* melhor esforço: a query pode terminar antes do cancel chegar */
      }
    }
  }, []);
  const clearDiffSide = useCallback((zone: "a" | "b") => {
    const cur = zone === "a" ? srcARef.current : srcBRef.current;
    if (cur?.kind === "query" && cur.sessionId) void closeSession(cur.sessionId);
    setSrc(zone, null);
  }, []);
  const diffSideFor = useCallback(
    (src: DiffSource | null): DiffSide | null => {
      if (!src) return null;
      if (src.kind === "query") {
        const profile = profiles.find((p) => p.id === src.profileId);
        return {
          tabId: "",
          kind: "query",
          label: profile?.name ?? t("tab.query"),
          top: src.sql,
          columns: src.result?.columns ?? [],
          rows: src.result?.rows ?? [],
          driver: profile?.driver,
          query: { profileId: src.profileId, running: src.running, error: src.error, hasRun: src.result !== null },
        };
      }
      const tab = tabs.find((t) => t.id === src.tabId);
      const rs = tab?.outcome?.result_sets?.[tab.activeResultSet ?? 0];
      if (!tab || !rs || rs.columns.length === 0) return null;
      const profile = profiles.find((p) => p.id === tab.profileId);
      return {
        tabId: tab.id,
        kind: "tab",
        label: tab.title,
        top: tab.sql ?? "",
        columns: rs.columns.map((c) => c.name),
        rows: rs.rows,
        driver: profile?.driver,
      };
    },
    [tabs, profiles],
  );
  // Abre (ou foca) a ABA de diff. Só existe UMA aba de diff por vez; sair é
  // trocar de aba, e voltar é clicar nela de novo (estado preservado).
  const openDiff = useCallback(
    async (scratch: boolean) => {
      const existing = tabs.find((t) => t.kind === "diff");
      if (existing) {
        setActiveTabId(existing.id);
        if (scratch) {
          setSrcA(newDiffQuery());
          setSrcB(newDiffQuery());
        }
        return;
      }
      const cur = tabs.find((t) => t.id === activeTabId);
      const prof = profiles.find((p) => p.id === cur?.profileId) ?? profiles[0];
      if (!prof) return; // sem conexões
      if (scratch) {
        setSrcA(newDiffQuery());
        setSrcB(newDiffQuery());
      } else {
        setSrcA(activeTabId ? { kind: "tab", tabId: activeTabId } : null);
        setSrcB(null);
      }
      const id = await newTab(prof, "", "diff");
      setDiffTabId(id);
    },
    [tabs, activeTabId, profiles, newTab],
  );
  const toggleDiffMode = useCallback(() => void openDiff(false), [openDiff]);
  const openScratchDiff = useCallback(() => void openDiff(true), [openDiff]);
  // Aba de diff fechada → fecha as sessões dedicadas e limpa o estado.
  useEffect(() => {
    if (diffTabId && !tabs.some((t) => t.id === diffTabId)) {
      [srcARef.current, srcBRef.current].forEach((s) => {
        if (s?.kind === "query" && s.sessionId) void closeSession(s.sessionId);
      });
      setSrcA(null);
      setSrcB(null);
      setDiffTabId(null);
    }
  }, [tabs, diffTabId]);

  // Reordenar abas por arraste (eventos de mouse — o DnD HTML5 é engolido pelo
  // webview do Tauri). Vale para os três modos (horizontal, vertical, rail).
  const { onTabPointerDown } = useTabReorder({
    setDragTabId,
    setDropIndex,
    dropTabAt,
    // As zonas de soltar (data-diff-zone) só existem quando a aba de diff está
    // ativa; fora dela, o closest() não acha nada e cai na reordenação normal.
    setDropZone,
    onDropZone: assignDiff,
  });

  const openDefinition = useCallback(
    async (
      profile: ConnectionProfile,
      namespace: string,
      category: CategoryKey,
      obj: DbObject,
    ) => {
      const sessionId = explorerSessions[profile.id];
      if (!sessionId) return;
      try {
        const ddl = await getDefinition(sessionId, profile.driver, namespace, category, obj);
        void newTab(profile, ddl.trimEnd() + "\n");
      } catch (e) {
        void newTab(profile, `-- ${t("note.ddlFailed", { name: obj.display })}\n-- ${e}\n`);
      }
    },
    [explorerSessions, newTab],
  );

  const openMonitor = useCallback(
    (profile: ConnectionProfile) => {
      const existing = tabs.find(
        (t) => t.kind === "monitor" && t.profileId === profile.id,
      );
      if (existing) {
        setActiveTabId(existing.id);
        return;
      }
      void newTab(profile, "", "monitor");
    },
    [tabs, newTab],
  );

  /** «Atividade dos agentes»: aba única (global). Aberta a partir de uma
   *  conexão, já vem filtrada por ela; pela paleta, mostra todas. */
  const openAgentActivity = useCallback(
    async (target?: ConnectionProfile | string) => {
      const agentConnectionId = (typeof target === "string" ? target : target?.id) ?? "";
      const existing = tabs.find((t) => t.kind === "agents");
      if (existing) {
        patchTab(existing.id, { agentConnectionId });
        setActiveTabId(existing.id);
        return;
      }
      const id = await newTab(null, "", "agents");
      if (id) patchTab(id, { agentConnectionId });
    },
    [tabs, newTab, patchTab],
  );

  const openSqlFile = useCallback(
    async (profile: ConnectionProfile) => {
      const path = await open({
        multiple: false,
        filters: [{ name: "SQL", extensions: ["sql", "txt"] }],
      });
      if (typeof path !== "string") return;
      try {
        const content = await readTextFile(path);
        void newTab(profile, content);
      } catch (e) {
        void newTab(profile, `-- ${t("note.readFailed", { path })}\n-- ${e}\n`);
      }
    },
    [newTab],
  );

  const openFromHistory = useCallback(
    (entry: HistoryEntry) => {
      const profile = profiles.find((p) => p.id === entry.profileId);
      if (!profile) return;
      void newTab(profile, entry.sql);
    },
    [profiles, newTab],
  );

  const handleExport = useCallback(
    async (format: ExportFormat, rsIndex?: number) => {
      const sets = activeTab?.outcome?.result_sets;
      if (!sets || sets.length === 0) return;
      const profile = profiles.find((p) => p.id === activeTab?.profileId);
      const table = activeTab?.source
        ? `${activeTab.source.namespace}.${activeTab.source.table}`
        : undefined;
      const opts = { driver: profile?.driver, table };
      try {
        let path: string | null;
        if (rsIndex !== undefined) {
          // Export de UM resultado específico (botão por-grid no empilhado).
          const rs = sets[rsIndex];
          if (!rs) return;
          path = await exportResultSet(rs, format, opts);
        } else {
          // Botão da barra: exporta TODOS os result sets (com colunas).
          path = await exportResultSets(sets, format, opts);
        }
        setExportNote(path ? `exportado: ${path}` : null);
        if (path) setTimeout(() => setExportNote(null), 5000);
      } catch (e) {
        setExportNote(t("note.exportFailed", { error: String(e) }));
      }
    },
    [activeTab, profiles],
  );

  const copyAllTsv = useCallback((rsIndex?: number) => {
    const sets = activeTab?.outcome?.result_sets;
    if (!sets || sets.length === 0) return;
    // Com índice: copia UM resultado (botão por-grade no empilhado). Sem índice:
    // é o "Copiar tudo" da barra → copia TODOS os result sets (antes pegava só o
    // ativo/primeiro).
    const text = rsIndex !== undefined ? (sets[rsIndex] ? toTsv(sets[rsIndex]) : "") : resultSetsToTsv(sets);
    if (!text) return;
    void navigator.clipboard.writeText(text);
    setExportNote(t("note.copied"));
    setTimeout(() => setExportNote(null), 3000);
  }, [activeTab]);

  const totalRows = activeTab?.outcome?.result_sets.reduce(
    (acc, rs) => acc + rs.rows.length,
    0,
  );
  const activeProfile = profiles.find((p) => p.id === activeTab?.profileId);
  const caps = engineCaps(activeProfile?.driver ?? "postgres");

  // Seletor de banco na barra de contexto. Só PG e
  // SQL Server têm múltiplos bancos numa conexão; nas demais o chip é passivo.
  const canSwitchDb =
    !!activeTab?.sessionId &&
    (activeProfile?.driver === "postgres" || activeProfile?.driver === "sqlserver");
  const [dbSwitcher, setDbSwitcher] = useState<{ loading: boolean; list: string[] } | null>(null);
  const openDbSwitcher = useCallback(async () => {
    if (!activeTab?.sessionId || !activeProfile) return;
    setDbSwitcher({ loading: true, list: [] });
    try {
      const list = await listDatabases(activeTab.sessionId, activeProfile.driver);
      setDbSwitcher({ loading: false, list });
    } catch {
      setDbSwitcher({ loading: false, list: [] });
    }
  }, [activeTab?.sessionId, activeProfile]);
  const switchDatabase = useCallback(
    (db: string) => {
      setDbSwitcher(null);
      if (activeTab) void switchTabDb(activeTab.id, db, askConfirm);
    },
    [activeTab, switchTabDb, askConfirm],
  );

  // Sublinha no editor o token do erro (coluna/tabela/sintaxe) e revela.
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    const model = editor?.getModel();
    if (!editor || !monaco || !model) return;
    const owner = "beltran-error";
    const err = activeTab?.error;
    if (!err) {
      monaco.editor.setModelMarkers(model, owner, []);
      return;
    }
    const info = explainQueryError(err, activeProfile?.driver);
    const range = locateError(model.getValue(), info.subject, info.line);
    if (!range) {
      monaco.editor.setModelMarkers(model, owner, []);
      return;
    }
    const start = model.getPositionAt(range.start);
    const end = model.getPositionAt(range.end);
    monaco.editor.setModelMarkers(model, owner, [
      {
        severity: monaco.MarkerSeverity.Error,
        message: info.title,
        startLineNumber: start.lineNumber,
        startColumn: start.column,
        endLineNumber: end.lineNumber,
        endColumn: end.column,
      },
    ]);
    editor.revealPositionInCenterIfOutsideViewport(start);
  }, [activeTab?.error, activeTab?.id, activeProfile?.driver]);
  const activeResultSet = activeTab?.outcome?.result_sets[activeTab.activeResultSet];
  const activeDetached = activeTab ? detachedTabs.has(activeTab.id) : false;
  // Aba que ainda não rodou nada: o editor ocupa a área toda (os resultados aparecem ao executar).
  const resultsIdle = !!activeTab && !activeTab.executing && !activeTab.outcome && !activeTab.error && !activeTab.plan && !activeTab.stream;
  const activeChart = activeTab ? chartTabs.has(activeTab.id) : false;

  // Ir para a DDL da tabela sob o cursor (F12 / menu do editor).
  const gotoDefinitionAtCursor = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || !activeProfile) return;
    const pos = editor.getPosition();
    const model = editor.getModel();
    if (!pos || !model) return;
    const w = model.getWordAtPosition(pos);
    if (!w) return;
    const target = w.word.toLowerCase();
    const catalog = completionCatalogFor(activeProfile.id);
    if (!catalog) return;
    let found: { ns: string; table: string } | null = null;
    for (const [ns, tables] of catalog.tables) {
      for (const t of tables) {
        if (t.toLowerCase() === target) {
          found = { ns, table: t };
          break;
        }
      }
      if (found) break;
    }
    if (!found) return;
    void openDefinition(activeProfile, found.ns, "tables", {
      name: found.table,
      display: found.table,
      canSelect: true,
      canColumns: true,
      canDefinition: true,
    });
  }, [activeProfile, openDefinition]);
  const gotoDefRef = useRef(gotoDefinitionAtCursor);
  gotoDefRef.current = gotoDefinitionAtCursor;

  // Painéis redimensionáveis (tamanhos persistidos).
  const [vtabsCollapsed, setVtabsCollapsed] = useState(
    () => localStorage.getItem("beltran.vtabsCollapsed") === "1",
  );
  useEffect(() => {
    localStorage.setItem("beltran.vtabsCollapsed", vtabsCollapsed ? "1" : "0");
  }, [vtabsCollapsed]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem("beltran.ui.sidebarCollapsed") === "1",
  );
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((v) => {
      localStorage.setItem("beltran.ui.sidebarCollapsed", v ? "0" : "1");
      return !v;
    });
  }, []);
  const [editorPct, setEditorPct] = usePersistedSize("beltran.ui.editorpct", 52);
  // Larguras que cabem na janela (preferência do usuário limitada ao monitor atual).
  const panes = usePaneLayout({ sidebarCollapsed, tabsVertical, vtabsCollapsed, aiOpen: AI_ENABLED && aiOpen, uiZoom });
  const workAreaRef = useRef<HTMLDivElement>(null);

  /** SQL selecionado (ou o script todo) da aba ativa — contexto do copiloto. */
  const getEditorSql = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return "";
    const selection = editor.getSelection();
    if (selection && !selection.isEmpty()) {
      return editor.getModel()?.getValueInRange(selection) ?? "";
    }
    return editor.getModel()?.getValue() ?? "";
  }, []);

  const insertAiSql = useCallback(
    (sql: string) => {
      const tab = tabs.find((t) => t.id === activeTabId);
      if (!tab || tab.kind !== "query") {
        const p = activeProfile ?? profiles[0];
        if (p) void newTab(p, `${sql}\n`);
        return;
      }
      const sep = tab.sql.trim() ? "\n\n" : "";
      patchTab(tab.id, { sql: `${tab.sql}${sep}${sql}\n` });
    },
    [tabs, activeTabId, activeProfile, profiles, newTab, patchTab],
  );

  const paletteActions: PaletteAction[] = [
    { id: "newTab", label: t("palette.cmd.newTab"), hint: kbd("T"), category: "query" as const, keywords: "new tab aba", run: () => shortcutsRef.current.newTabShortcut() },
    { id: "closeTab", label: t("palette.cmd.closeTab"), hint: kbd("W"), category: "query" as const, keywords: "close", run: () => shortcutsRef.current.closeTabShortcut() },
    { id: "runStatement", label: t("palette.cmd.runStatement"), hint: "F5", category: "query" as const, keywords: "run rodar executa cursor", run: () => runOrConnect("statement") },
    { id: "runScript", label: t("palette.cmd.runScript"), hint: kbd("Enter", { shift: true }), category: "query" as const, keywords: "run rodar script tudo todo", run: () => runOrConnect("script") },
    { id: "cancel", label: t("palette.cmd.cancel"), category: "query" as const, keywords: "cancel stop parar", run: cancelWithToast },
    { id: "format", label: t("palette.cmd.format"), hint: kbd("F", { shift: true }), category: "query" as const, keywords: "format prettify seleção", run: formatActiveSql },
    { id: "find", label: t("palette.cmd.find"), hint: kbd("F"), category: "editor" as const, keywords: "find buscar procurar search regex", run: () => runEditorAction("actions.find") },
    { id: "replace", label: t("palette.cmd.replace"), category: "editor" as const, keywords: "replace substituir trocar regex", run: () => runEditorAction("editor.action.startFindReplaceAction") },
    { id: "toggleComment", label: t("palette.cmd.toggleComment"), category: "editor" as const, keywords: "comment comentar", run: () => runEditorAction("editor.action.commentLine") },
    { id: "explain", label: t("palette.cmd.explain"), category: "query" as const, keywords: "explain plan", run: () => void runExplain("estimated") },
    { id: "explainAnalyze", label: t("palette.cmd.explainAnalyze"), category: "query" as const, keywords: "explain analyze plan", run: () => void runExplain("analyze") },
    { id: "saveFile", label: t("palette.cmd.saveFile"), hint: kbd("S"), category: "query" as const, keywords: "save file arquivo", run: () => void saveActiveSql() },
    { id: "openFile", label: t("palette.cmd.openFile"), category: "query" as const, keywords: "open file abrir", run: () => { const p = activeProfile ?? profiles[0]; if (p) void openSqlFile(p); } },
    ...(NOTEBOOKS_ENABLED ? [{ id: "newNotebook", label: t("palette.cmd.newNotebook"), category: "query" as const, keywords: "notebook célula markdown sql relatório", run: () => { const p = activeProfile ?? profiles[0]; if (p) void newTab(p, "", "notebook"); } }] : []),
    ...(NOTEBOOKS_ENABLED ? [{ id: "importDoc", label: t("palette.cmd.importDoc"), category: "query" as const, keywords: "import caderno doc markdown git arquivo", run: () => void importDoc(profiles.find((p) => p.id === activeTab?.profileId) ?? profiles[0]) }] : []),
    ...(NOTEBOOKS_ENABLED ? [{ id: "exportDoc", label: t("palette.cmd.exportDoc"), category: "query" as const, keywords: "export caderno doc markdown git arquivo", run: () => void exportActiveDoc() }] : []),
    { id: "objectSearch", label: t("palette.cmd.objectSearch"), hint: kbd("P"), category: "navigation" as const, keywords: "search object table column buscar objeto ir goto", run: () => setObjSearchOpen(true) },
    { id: "exportCsv", label: t("palette.cmd.exportCsv"), category: "result" as const, keywords: "export", run: () => void handleExport("csv") },
    { id: "exportXlsx", label: t("palette.cmd.exportXlsx"), category: "result" as const, keywords: "export xls planilha", run: () => void handleExport("xlsx") },
    { id: "exportJson", label: t("palette.cmd.exportJson"), category: "result" as const, keywords: "export", run: () => void handleExport("json") },
    { id: "exportInserts", label: t("palette.cmd.exportInserts"), category: "result" as const, keywords: "export insert sql", run: () => void handleExport("sql") },
    { id: "copyTsv", label: t("palette.cmd.copyTsv"), category: "result" as const, keywords: "copy clipboard", run: copyAllTsv },
    { id: "newConnection", label: t("palette.cmd.newConnection"), category: "connection" as const, keywords: "new connection connect", run: () => setShowModal(true) },
    { id: "diff", label: t("palette.cmd.diff"), category: "result" as const, keywords: "diff comparar compare lado a lado abas resultados", run: toggleDiffMode },
    { id: "scratchDiff", label: t("palette.cmd.scratchDiff"), category: "result" as const, keywords: "diff consulta query compare rascunho comparar resultado conexão", run: openScratchDiff },
    { id: "about", label: t("palette.cmd.about"), category: "app" as const, keywords: "about sobre licença license versão version terceiros autor copyright atualizações update", run: () => setAboutOpen(true) },
    { id: "checkUpdates", label: t("palette.cmd.checkUpdates"), category: "app" as const, keywords: "update atualizar atualização check nova versão", run: () => { setAboutOpen(true); void appUpdate.check(); } },
    ...(!ENGINES.mcp.hidden
      ? [{ id: "mcpCatalog", label: t("palette.cmd.mcpCatalog"), category: "connection" as const, keywords: "mcp registry catalog servidor catálogo", run: () => setShowCatalog(true) }]
      : []),
    ...(activeProfile && explorerSessions[activeProfile.id]
      ? [
          {
            id: "disconnect",
            label: t("palette.cmd.disconnect", { name: activeProfile.name }),
            category: "connection" as const,
            keywords: "disconnect",
            run: () => disconnectProfile(activeProfile.id),
          },
        ]
      : []),
    { id: "agents", label: t("palette.cmd.agents"), category: "navigation" as const, keywords: "agents mcp audit log ai claude", run: () => void openAgentActivity() },
    ...(dbaMode ? [{ id: "haClusters", label: t("palette.cmd.haClusters"), category: "navigation" as const, keywords: "dba clusters ha patroni always on innodb topology topologia", run: openHaDashboard }] : []),
    { id: "monitor", label: t("palette.cmd.monitor"), category: "navigation" as const, keywords: "monitor sessions activity", run: () => { const p = activeProfile ?? profiles[0]; if (p) openMonitor(p); } },
    { id: "toggleHistory", label: t("palette.cmd.showHistory"), hint: kbd("Y"), category: "navigation" as const, keywords: "history histórico executadas", run: () => setQueriesTab("history") },
    { id: "toggleTabsLayout", label: t(tabsVertical ? "palette.cmd.tabsHorizontal" : "palette.cmd.tabsVertical"), category: "navigation" as const, keywords: "tabs vertical horizontal abas coluna", run: () => setTabsVertical((v) => !v) },
    ...(AI_ENABLED
      ? [{ id: "toggleAi", label: t(aiOpen ? "palette.cmd.closeAi" : "palette.cmd.openAi"), hint: kbd("I"), category: "navigation" as const, keywords: "ai copilot assistente", run: () => setAiOpen((v) => !v) }]
      : []),
    { id: "library", label: t("palette.cmd.library"), category: "library" as const, keywords: "library saved queries salvas pastas", run: () => setQueriesTab("saved") },
    {
      id: "saveToLibrary", label: t("palette.cmd.saveToLibrary"),
      category: "library" as const,
      keywords: "save library salvar",
      run: () => {
        const sql = getEditorSql().trim();
        if (!sql) return;
        askText(t("library.saveTitle"), "", (name) => {
          library.save(name, sql, activeProfile?.driver);
        }, { placeholder: t("library.namePlaceholder") });
      },
    },
    { id: "schemaDiff", label: t("palette.cmd.schemaDiff"), category: "tools" as const, keywords: "diff schema", run: () => void openSchemaDiff() },
    { id: "snippets", label: t("palette.cmd.snippets"), category: "tools" as const, keywords: "snippets", run: () => setSnippetsOpen(true) },
    { id: "auditLog", label: t("palette.cmd.auditLog"), category: "tools" as const, keywords: "audit log", run: () => void exportAuditLog() },
    ...THEMES.map((th) => ({
      id: `theme:${th.id}`,
      label: t("palette.cmd.theme", { name: tx(th.label) }),
      category: "tools" as const,
      keywords: "theme tema cor",
      run: () => setTheme(th.id),
    })),
    // Consultas salvas viram ações: ⌘K → nome da query → Enter abre em nova aba.
    ...[...library.queries]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 25)
      .map((q) => ({
        label: q.kind === "doc" ? `${q.emoji ?? "📓"} ${q.name}` : q.name,
        hint: q.driver,
        category: "saved" as const,
        keywords: `${q.tags.join(" ")} ${currentSql(q).slice(0, 40)}`,
        run: () => {
          const p = activeProfile ?? profiles[0];
          if (!p) return;
          if (q.kind === "doc") openDoc(p, q);
          else void newTab(p, currentSql(q));
        },
      })),
  ];

  // ESC fecha o overlay/modal de topo (edição de conexão, sessão, backup, etc.).
  // Só age quando há algo aberto — senão o ESC segue livre pro editor/inputs.
  const escCloseRef = useRef<() => void>(() => {});
  escCloseRef.current = () => {
    if (menu) return setMenu(null);
    if (paletteOpen) return setPaletteOpen(false);
    if (objSearchOpen) return setObjSearchOpen(false);
    if (switcherOpen) return setSwitcherOpen(false);
    if (showModal) {
      setShowModal(false);
      setEditingProfile(null);
      setDraftProfile(null);
      return;
    }
    if (showCatalog) return setShowCatalog(false);
    if (sessionModalOpen) return setSessionModalOpen(false);
    if (backupTarget) return setBackupTarget(null);
    if (importTarget) return setImportTarget(null);
    if (erTarget) return setErTarget(null);
    if (designTarget) return setDesignTarget(null);
    if (alterTarget) return setAlterTarget(null);
    if (permsTarget) return setPermsTarget(null);
    if (compareTarget) return setCompareTarget(null);
    if (dataDiffTarget) return setDataDiffTarget(null);
    if (profileTarget) return setProfileTarget(null);
    if (diffOpen) return setDiffOpen(false);
    if (snippetsOpen) return setSnippetsOpen(false);
    if (queriesTab) return setQueriesTab(null);
    if (aboutOpen) return setAboutOpen(false);
    if (settingsOpen) return setSettingsOpen(false);
  };
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") escCloseRef.current();
    };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, []);

  return (
    <div className={`app ${docZen && activeTab?.kind === "notebook" ? "doc-zen" : ""}`}>
      <HaCenter profiles={profiles} resolveProfile={resolveProfile} dbaMode={dbaMode} onOpenMonitor={openMonitor} />
      <UpdateBanner
        status={appUpdate.status}
        info={appUpdate.info}
        progress={appUpdate.progress}
        error={appUpdate.error}
        dismissed={appUpdate.dismissed} manual={appUpdate.manual}
        onInstall={() => void appUpdate.install()}
        onDismiss={appUpdate.dismiss}
      />
      {aboutOpen && (
        <AboutModal
          onClose={() => setAboutOpen(false)}
          updateStatus={appUpdate.status}
          updateInfo={appUpdate.info}
          onCheckUpdates={() => void appUpdate.check()}
          onInstallUpdate={() => void appUpdate.install()} manual={appUpdate.manual}
        />
      )}
      <aside
        className={`sidebar ${sidebarCollapsed ? "collapsed" : ""}`}
        style={{
          width: panes.sidebarW,
          minWidth: panes.sidebarW,
        }}
      >
        {sidebarCollapsed && (
          <div className="sidebar-rail">
            <button className="rail-btn" title={t("sidebar.expand")} aria-label={t("sidebar.expand")} onClick={toggleSidebar}>
              »
            </button>
            <div className="rail-conns">
              {profiles.map((p) => (
                <button
                  key={p.id}
                  className={`rail-conn ${explorerSessions[p.id] ? "on" : ""} ${p.color ? "has-color" : ""}`}
                  style={p.color ? ({ "--conn-color": p.color } as React.CSSProperties) : undefined}
                  title={p.name}
                  aria-label={p.name}
                  onClick={() => setSidebarCollapsed(false)}
                >
                  <EngineIcon driver={p.driver} />
                </button>
              ))}
            </div>
            <QueriesButtons className="rail-btn" onOpen={setQueriesTab} />
            <button className="rail-btn rail-gear" title={t("settings.title")} aria-label={t("settings.title")} onClick={() => { setSidebarCollapsed(false); setSettingsOpen(true); }}>
              <SettingsIcon />
            </button>
          </div>
        )}
        {!sidebarCollapsed && (
        <>
        <div className="brand">
          <span className="wordmark">
            belt<span className="wm-dot">.</span><span className="wm-ran">ran</span>
          </span>
          <div className="brand-actions">
          <QueriesButtons className="settings-btn" onOpen={setQueriesTab} />
          <button
            className="settings-btn"
            title={t("sidebar.collapse")}
            aria-label={t("sidebar.collapse")}
            onClick={toggleSidebar}
          >
            <SidebarIcon />
          </button>
          <button
            className="settings-btn"
            title={t("settings.titleLong")}
            onClick={() => setSettingsOpen((v) => !v)}
          >
            <SettingsIcon />
          </button>
          </div>
          {settingsOpen && (
            <SettingsMenu
              theme={theme} setTheme={setTheme} lang={lang} setLang={setLang} dbaMode={dbaMode} setDbaMode={setDbaMode}
              onAbout={() => { setSettingsOpen(false); setAboutOpen(true); }} onClose={() => setSettingsOpen(false)}
            />
          )}
        </div>
        <div className="ws-bar">
          <button
            className="ws-switcher"
            title={t("ws.title")}
            aria-label="Workspaces"
            onClick={(e) => {
              const items: MenuItem[] = [
                ...workspaces.map((w) => ({
                  label: (w.id === currentWorkspaceId ? "● " : "   ") + w.name,
                  onClick: () => switchWorkspace(w.id),
                })),
                { separator: true },
                {
                  label: t("ws.newMenu"),
                  onClick: () =>
                    askText(t("ws.newTitle"), "", (name) => createWorkspace(name), {
                      placeholder: t("ws.namePlaceholder"),
                    }),
                },
                {
                  label: t("ws.renameMenu"),
                  onClick: () =>
                    askText(
                      t("ws.renameTitle"),
                      workspaces.find((w) => w.id === currentWorkspaceId)?.name ?? "",
                      (name) => renameWorkspace(currentWorkspaceId, name),
                    ),
                },
                {
                  label: t("ws.removeMenu"),
                  danger: true,
                  disabled: workspaces.length < 2,
                  onClick: () =>
                    void askConfirm(
                      t("ws.removeTitle"),
                      t("ws.removeConfirm", { name: workspaces.find((w) => w.id === currentWorkspaceId)?.name ?? "" }),
                      { confirmLabel: t("common.remove"), danger: true },
                    ).then((ok) => ok && removeWorkspace(currentWorkspaceId)),
                },
              ];
              showMenu(e, items);
            }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" className="ws-ic">
              <path
                d="M8 1.5 14.5 5 8 8.5 1.5 5 8 1.5Z M2.5 8 8 11 13.5 8 M2.5 11 8 14 13.5 11"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
            </svg>
            <span className="ws-name">
              {workspaces.find((w) => w.id === currentWorkspaceId)?.name ?? t("ws.default")}
            </span>
            <span className="twisty"><Chevron open /></span>
          </button>
        </div>
        <ObjectExplorer
          profiles={profiles}
          explorerSessions={explorerSessions}
          onConnect={connectExplorer}
          onConnError={(raw) => showError(explainConnError(raw))}
          onNewTab={(p) => void newTab(p)}
          onNewQueryForDb={(p, db) => void newTab(p, "", "query", null, db)}
          onOpenTable={openTable}
          onOpenDefinition={(p, ns, cat, obj) => void openDefinition(p, ns, cat, obj)}
          onOpenMonitor={openMonitor}
          onOpenAgentActivity={(p) => void openAgentActivity(p)}
          onOpenCount={openCount}
          onOpenSqlTab={(p, sql) => void newTab(p, sql)}
          onManagePerms={(p, user, namespaces) =>
            setPermsTarget({ profile: p, user, namespaces })
          }
          onBackup={(p, ns) => setBackupTarget({ profile: p, namespace: ns })}
          onImportCsv={(p, ns) => setImportTarget({ profile: p, namespace: ns })}
          onErDiagram={(p, ns) => setErTarget({ profile: p, namespace: ns })}
          onDesignTable={(p, ns) => setDesignTarget({ profile: p, namespace: ns })}
          onDataDiff={(p, ns, table) => setDataDiffTarget({ profile: p, namespace: ns, table })}
          onAlterTable={(p, ns, table) => {
            const sid = explorerSessions[p.id];
            if (!sid) return;
            void listColumns(sid, p.driver, ns, table).then((cols) =>
              setAlterTarget({
                profile: p,
                namespace: ns,
                table,
                columns: cols.map((c) => ({
                  name: c.name,
                  dataType: c.dataType,
                  nullable: c.nullable,
                })),
              }),
            );
          }}
          onGenerateData={(p, ns, table) => {
            const sid = explorerSessions[p.id];
            if (!sid) return;
            askText(
              t("gen.title", { table }),
              "50",
              (countStr) => {
                const count = Math.min(1000, Math.max(1, Number(countStr) || 50));
                void listColumns(sid, p.driver, ns, table).then((cols) => {
                  const sql = generateInserts(
                    p.driver,
                    qualifiedName(p.driver, ns, table),
                    cols,
                    count,
                  );
                  void newTab(p, sql);
                });
              },
              { placeholder: t("gen.placeholder"), confirmLabel: t("gen.confirm") },
            );
          }}
          onOpenSqlFile={(p) => void openSqlFile(p)}
          onDisconnect={disconnectProfile}
          onEditProfile={(p) => {
            setEditingProfile(p);
            setShowModal(true);
          }}
          onSetColor={(id, color) =>
            setProfiles((prev) => prev.map((p) => (p.id === id ? { ...p, color } : p)))
          }
          onSetFolder={(id, folder) =>
            setProfiles((prev) =>
              prev.map((p) => (p.id === id ? { ...p, folder: folder ?? undefined } : p)),
            )
          }
          onNewFolder={(id) =>
            askText(t("library.newFolder"), "", (name) => {
              const f = name.trim();
              if (f) {
                setConnFolders((prev) => (prev.includes(f) ? prev : [...prev, f]));
                setProfiles((prev) => prev.map((p) => (p.id === id ? { ...p, folder: f } : p)));
              }
            })
          }
          connFolders={connFolders}
          onCreateFolder={() =>
            askText(t("library.newFolder"), "", (name) => {
              const f = name.trim();
              if (f) setConnFolders((prev) => (prev.includes(f) ? prev : [...prev, f]));
            })
          }
          onRenameFolder={(folder) => {
            const parent = folder.includes("/") ? folder.slice(0, folder.lastIndexOf("/")) : "";
            const leaf = folder.split("/").pop() ?? folder;
            askText(t("library.renameFolder"), leaf, (name) => {
              const n = name.trim();
              if (!n || n === leaf) return;
              remapFolderTree(folder, parent ? `${parent}/${n}` : n);
            });
          }}
          onDeleteFolder={(folder) => {
            // Exclui a pasta e sua subárvore; as conexões sobem para a pasta-pai.
            const parent = folder.includes("/") ? folder.slice(0, folder.lastIndexOf("/")) : "";
            const inTree = (x: string | undefined) => x === folder || (!!x && x.startsWith(folder + "/"));
            setConnFolders((prev) => prev.filter((x) => !inTree(x)));
            setProfiles((prev) =>
              prev.map((p) => (inTree(p.folder) ? { ...p, folder: parent || undefined } : p)),
            );
          }}
          onNewSubfolder={(parent) =>
            askText(t("library.newSubfolder"), "", (name) => {
              const n = name.trim();
              if (!n) return;
              const path = `${parent}/${n}`;
              setConnFolders((prev) => (prev.includes(path) ? prev : [...prev, path]));
            })
          }
          onMoveFolder={(src, target) => {
            const leaf = src.split("/").pop() ?? src;
            remapFolderTree(src, target ? `${target}/${leaf}` : leaf);
          }}
          showMenu={showMenu}
          onAddProfile={() => setShowModal(true)}
          onBrowseCatalog={() => setShowCatalog(true)}
          onProfileColumn={(profile, ns, table, column) => {
            const sessionId = explorerSessions[profile.id];
            if (sessionId) setProfileTarget({ sessionId, driver: profile.driver, ns, table, column });
          }}
          onDeleteProfile={(id) => {
            const sessionId = explorerSessions[id];
            if (sessionId) void closeSession(sessionId);
            passwordsRef.current.delete(id);
            void keychainDelete(id).catch((e) => console.warn("beltran: background operation failed —", e));
            setProfiles((prev) => prev.filter((p) => p.id !== id));
          }}
        />
        <div className="history-panel">
          <LowerPanelResizer />
          <GatesSidebar profiles={profiles} onOpenActivity={(id) => void openAgentActivity(id)} showMenu={showMenu} />
        </div>
        </>
        )}
      </aside>
      {!sidebarCollapsed && (
        <SplitHandle
          direction="col"
          onDrag={panes.dragSidebar}
        />
      )}

      {tabsVertical && (
        <VerticalTabs
          tabs={tabs}
          groups={groups}
          profiles={profiles}
          activeTabId={activeTabId}
          setActiveTabId={setActiveTabId}
          patchTab={patchTab}
          closeTab={closeTab}
          duplicateTab={duplicateTab}
          togglePin={togglePin}
          closeOtherTabs={closeOtherTabs}
          closeAllTabs={closeAllTabs}
          showMenu={showMenu}
          onNewTab={() => shortcutsRef.current.newTabShortcut()}
          onToggleOrientation={() => setTabsVertical(false)}
          aiOpen={aiOpen}
          setAiOpen={setAiOpen}
          width={panes.vtabsW}
          collapsed={vtabsCollapsed}
          onToggleCollapsed={() => setVtabsCollapsed((v) => !v)}
          dragTabId={dragTabId}
          dropIndex={dropIndex}
          onTabPointerDown={onTabPointerDown}
        />
      )}
      {tabsVertical && !vtabsCollapsed && (
        <SplitHandle
          direction="col"
          onDrag={panes.dragVtabs}
        />
      )}
      <main className="main">
        {!tabsVertical && (
        <TabBar
          tabs={tabs}
          groups={groups}
          activeTabId={activeTabId}
          setActiveTabId={setActiveTabId}
          patchTab={patchTab}
          showMenu={showMenu}
          tabColors={TAB_COLORS}
          renamingTabId={renamingTabId}
          setRenamingTabId={setRenamingTabId}
          editingGroupId={editingGroupId}
          setEditingGroupId={setEditingGroupId}
          setGroups={setGroups}
          duplicateTab={duplicateTab}
          togglePin={togglePin}
          closeTab={closeTab}
          closeOtherTabs={closeOtherTabs}
          closeAllTabs={closeAllTabs}
          createGroupWith={createGroupWith}
          moveTabToGroup={moveTabToGroup}
          ungroup={ungroup}
          closeGroup={closeGroup}
          dragTabId={dragTabId}
          dropIndex={dropIndex}
          setDragTabId={setDragTabId}
          setDropIndex={setDropIndex}
          dropTabAt={dropTabAt}
          onNewTab={() => shortcutsRef.current.newTabShortcut()}
          onToggleVertical={() => setTabsVertical(true)}
          diffMode={activeTab?.kind === "diff"}
          onToggleDiff={toggleDiffMode}
          aiOpen={aiOpen}
          setAiOpen={setAiOpen}
          driverFor={(pid) => profiles.find((p) => p.id === pid)?.driver}
          profileFor={(pid) => profiles.find((p) => p.id === pid)}
          onTabPointerDown={onTabPointerDown}
        />
        )}

        {activeTab?.kind === "monitor" && activeProfile && activeTab.sessionId && (
          <MonitorView
            profile={activeProfile}
            sessionId={activeTab.sessionId}
            confirmAction={(msg) =>
              askConfirm(t("monitor.killTitle"), msg, { danger: true, confirmLabel: t("monitor.killConfirm") })
            }
            dbaMode={dbaMode}
          />
        )}
        {activeTab?.kind === "monitor" && !activeTab.sessionId && (
          <div className="grid-message dim">
            {activeTab.error ?? "conectando…"}
          </div>
        )}

        {activeTab?.kind === "agents" && (
          <AgentActivityView
            key={`${activeTab.id}:${activeTab.agentConnectionId ?? ""}`}
            initialConnectionId={activeTab.agentConnectionId}
          />
        )}

        {activeTab?.kind === "notebook" && (
          <NotebookView
            tab={activeTab}
            patchTab={patchTab}
            profiles={profiles}
            onReconnect={(profileId) => void reconnectTab(activeTab.id, profileId)}
            onEnsureCellSession={(profileId) => ensureCellSession(activeTab.id, profileId)}
            onSave={() => void saveActiveDoc()}
            zen={docZen}
            onToggleZen={() => setDocZen((v) => !v)}
            library={library}
            onRestoreVersion={(id, i) => library.restore(id, i)}
            onExport={() => void exportActiveDoc()}
            onOpenMention={(name) => {
              const profile = profiles.find((p) => p.id === activeTab.profileId);
              const docHit = library.queries.find((q) => q.kind === "doc" && q.name === name);
              if (docHit && profile) {
                openDoc(profile, docHit);
              } else if (profile && name.includes(".")) {
                const [ns, table] = name.split(".");
                void openTable(profile, ns, table);
              }
            }}
          />
        )}

        {activeTab?.kind === "query" && (
          <>
            <QueryToolbar
              activeTab={activeTab}
              maxRowsOptions={MAX_ROWS_OPTIONS}
              onRun={(e) => runOrPickConnection(e, "statement")}
              onCancel={cancelWithToast}
              onFormat={formatActiveSql}
              onExplain={(mode) => void runExplain(mode)}
              onEndTransaction={(kind) => void endTransaction(kind)}
              patchTab={patchTab}
              sessionSupported={!!activeProfile && sessionSpec(activeProfile.driver) !== null}
              onOpenSession={() => setSessionModalOpen(true)}
              isSql={caps.isSql}
              canCancel={caps.canCancel}
              hasPlan={caps.hasPlan}
              hasTransactions={caps.hasTransactions}
              connName={activeProfile?.name}
              connColor={activeProfile?.color}
              canSwitchDb={canSwitchDb}
              dbSwitcher={dbSwitcher}
              onOpenDbSwitcher={() => void openDbSwitcher()}
              onCloseDbSwitcher={() => setDbSwitcher(null)}
              onPickDatabase={switchDatabase}
            />

            <div className="work-area" ref={workAreaRef}>
            <div
              className="editor-pane"
              style={{ flex: activeDetached || resultsIdle ? "1 1 auto" : `0 0 ${editorPct}%` }}
            >
              <Editor
                language={editorLanguage}
                theme={monacoThemeFor(theme)}
                path={activeTab.id}
                value={activeTab.sql}
                onChange={(v) => patchTab(activeTab.id, { sql: v ?? "" })}
                onMount={handleEditorMount}
                options={{
                  minimap: { enabled: false },
                  fontSize: editorFont, fontFamily: EDITOR_FONT_FAMILY,
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                  padding: { top: 6 }, lineHeight: 1.4, glyphMargin: true, // ▶ por comando (rungutter.ts)
                  // Autosuggest estilo shell (texto fantasma do histórico; Tab aceita).
                  inlineSuggest: { enabled: true },
                  // Zoom do editor com ⌘/Ctrl + scroll (separado do zoom da interface).
                  mouseWheelZoom: true,
                }}
              />
            </div>
            {!activeDetached && !resultsIdle && (
              <SplitHandle
                direction="row"
                onDrag={(y) => {
                  const rect = workAreaRef.current?.getBoundingClientRect();
                  if (!rect || rect.height === 0) return;
                  const pct = ((y - rect.top) / rect.height) * 100;
                  setEditorPct(Math.min(85, Math.max(15, pct)));
                }}
              />
            )}

            <div className={`results-pane ${activeDetached ? "collapsed" : ""} ${resultsIdle ? "idle" : ""}`}>
              {activeTab.executing && (
                <div className="results-running">
                  <RunningDog startedAt={activeTab.startedAt} />
                </div>
              )}
              {!activeTab.executing && (() => {
                const rawView = activeTab.resultView ?? "results";
                // Engines sem plano (Mongo/Kafka/SQL Server) não mostram Plano/Estatísticas.
                const view =
                  !caps.hasPlan && (rawView === "plan" || rawView === "stats") ? "results" : rawView;
                const setView = (v: "results" | "plan" | "stats" | "messages") =>
                  patchTab(activeTab.id, { resultView: v });
                return (
                  <>
                    <div className="result-tabs">
                      <button className={`rtab ${view === "results" ? "on" : ""}`} onClick={() => setView("results")}>{t("results.tab.results")}</button>
                      {caps.hasPlan && (
                        <>
                          <button className={`rtab ${view === "plan" ? "on" : ""}`} onClick={() => setView("plan")}>{t("results.tab.plan")}</button>
                          <button className={`rtab ${view === "stats" ? "on" : ""}`} onClick={() => setView("stats")}>{t("results.tab.stats")}</button>
                        </>
                      )}
                      <button
                        className={`rtab ${view === "messages" ? "on" : ""} ${activeTab.error ? "err" : ""}`}
                        onClick={() => setView("messages")}
                      >
                        {t("results.tab.messages")}{activeTab.error ? " ●" : ""}
                      </button>
                    </div>
                    <div className="result-tab-body">
                      {view === "plan" && activeProfile && (
                        activeTab.plan ? (
                          <PlanView
                            driver={activeProfile.driver}
                            mode={activeTab.plan.mode}
                            raw={activeTab.plan.raw}
                            detailed={false}
                            onClose={() => patchTab(activeTab.id, { plan: null })}
                          />
                        ) : (
                          <div className="grid-message dim">
                            {t("results.planEmpty")}
                          </div>
                        )
                      )}
                      {view === "stats" && activeProfile && (
                        activeTab.plan ? (
                          <StatsPanel
                            driver={activeProfile.driver}
                            mode={activeTab.plan.mode}
                            raw={activeTab.plan.raw}
                            detailed={true}
                          />
                        ) : (
                          <div className="grid-message dim">
                            {t("results.statsEmpty")}
                          </div>
                        )
                      )}
                      {view === "messages" && <MessagesPane tab={activeTab} driver={activeProfile?.driver} profileId={activeProfile?.id} />}
                      {view === "results" && (activeTab.outcome ? (
                <>
                  {/* Destacado: os controles vão para a janela externa. */}
                  {!activeDetached && (
                  <ResultsToolbar
                    resultSetCount={activeTab.outcome.result_sets.length}
                    activeResultSet={activeTab.activeResultSet}
                    onSelectResultSet={(i) => patchTab(activeTab.id, selectResultSetPatch(activeTab, i))}
                    resultLayout={resultLayout}
                    onToggleResultLayout={() =>
                      setResultLayout((l) => (l === "stacked" ? "tabs" : "stacked"))
                    }
                    gridView={activeTab.gridView ?? "table"}
                    onSelectGridView={(v) => patchTab(activeTab.id, { gridView: v })}
                    canEdit={
                      !!activeResultSet &&
                      activeResultSet.columns.length > 0 &&
                      !!activeTab.sessionId &&
                      activeProfile?.driver !== "mongodb" && // Mongo v1: só-leitura
                      (activeTab.gridView ?? "table") === "table"
                    }
                    isEditing={!!activeTab.source && activeTab.source.pk.length > 0}
                    onEnableEdit={() => void enableGridEdit()}
                    onDisableEdit={() => patchTab(activeTab.id, { source: null })}
                    canCompare={
                      !!activeResultSet &&
                      activeResultSet.columns.length > 0 &&
                      profiles.length > 1 &&
                      caps.canCompare
                    }
                    onCompare={openCompareMenu}
                    exportNote={exportNote}
                    canChart={
                      !!activeResultSet && activeResultSet.columns.length > 0 && !activeDetached
                    }
                    chartOn={activeChart}
                    onToggleChart={() =>
                      setChartTabs((prev) => {
                        const next = new Set(prev);
                        next.has(activeTab.id)
                          ? next.delete(activeTab.id)
                          : next.add(activeTab.id);
                        return next;
                      })
                    }
                    detached={activeDetached}
                    onDetach={() => void detachGrid(activeTab.id)}
                    onReattach={() => void reattachGrid(activeTab.id)}
                    canExport={hasExportable(activeTab.outcome)}
                    canInserts={caps.canInserts}
                    onCopyAll={copyAllTsv}
                    onExport={(f) => void handleExport(f)}
                    onToggleDiff={toggleDiffMode}
                    showMenu={showMenu}
                  />
                  )}
                  {activeResultSet && activeDetached && (
                    <div className="grid-message dim detached-msg">
                      {t("rwin.detachedNotice")}
                      <button onClick={() => void reattachGrid(activeTab.id)}>
                        {t("rwin.bringBack")}
                      </button>
                    </div>
                  )}
                  {activeResultSet && !activeDetached && activeChart && (
                    <ChartView
                      key={`chart:${activeTab.id}:${activeTab.runSeq}:${activeTab.activeResultSet}`}
                      resultSet={activeResultSet}
                    />
                  )}
                  {activeResultSet &&
                    !activeDetached &&
                    !activeChart &&
                    (activeTab.gridView ?? "table") !== "table" && (
                      <AltResultView resultSet={activeResultSet} view={activeTab.gridView ?? "table"} />
                    )}
                  {/* Vários result sets (script multi-statement): empilha um
                      embaixo do outro — grids só-leitura. */}
                  {!activeDetached &&
                    !activeChart &&
                    (activeTab.gridView ?? "table") === "table" &&
                    activeTab.outcome.result_sets.length > 1 &&
                    resultLayout === "stacked" && (
                      <div className="rstack">
                        {activeTab.outcome.result_sets.map((rs, i) => (
                          <div className="rstack-item" key={`${activeTab.id}:${activeTab.runSeq}:${i}`}>
                            <div className="rstack-head">
                              <span className="rstack-n">{t("results.resultN", { n: i + 1 })}</span>
                              <span className="rstack-meta">
                                {rs.columns.length > 0
                                  ? tn("results.columns", rs.columns.length)
                                  : tn("results.affectedRows", rs.affected_rows ?? 0)}
                              </span>
                              {rs.columns.length > 0 && (
                                <>
                                  <select
                                    className="gridview-select rstack-view"
                                    value={stackViews[i] ?? "table"}
                                    onChange={(e) =>
                                      setStackViews((prev) => ({ ...prev, [i]: e.target.value as GridView }))
                                    }
                                    title={t("results.viewModeHint")}
                                  >
                                    {GRID_VIEWS.map((v) => (
                                      <option key={v.id} value={v.id}>
                                        {t(v.label)}
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    className="rstack-export"
                                    title={t("results.exportThis")}
                                    onClick={(e) =>
                                      showMenu(e, [
                                        { label: t("results.copyAllTsv"), onClick: () => copyAllTsv(i) },
                                        { label: t("results.exportCsv"), onClick: () => void handleExport("csv", i) },
                                        { label: t("results.exportXlsx"), onClick: () => void handleExport("xlsx", i) },
                                        { label: t("results.exportJson"), onClick: () => void handleExport("json", i) },
                                        ...(caps.canInserts
                                          ? [{ label: t("results.exportInserts"), onClick: () => void handleExport("sql", i) }]
                                          : []),
                                      ])
                                    }
                                  >
                                    {t("results.exportShort")}
                                  </button>
                                </>
                              )}
                            </div>
                            {rs.columns.length > 0 ? (
                              <div
                                className="rstack-grid"
                                style={{ height: Math.min(120 + rs.rows.length * 26, 420) }}
                              >
                                {(stackViews[i] ?? "table") === "table" ? (
                                  <ResultsGrid
                                    resultSet={rs}
                                    showMenu={showMenu}
                                    onExport={(f) => void handleExport(f, i)}
                                    onCopyAll={() => copyAllTsv(i)}
                                  />
                                ) : (
                                  <AltResultView resultSet={rs} view={stackViews[i]!} />
                                )}
                              </div>
                            ) : (
                              <div className="grid-message dim">{t("results.doneNoRows")}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  {activeResultSet &&
                    !activeDetached &&
                    !activeChart &&
                    (activeTab.gridView ?? "table") === "table" &&
                    (activeTab.outcome.result_sets.length <= 1 || resultLayout === "tabs") && (
                    <ResultsGrid
                      key={`${activeTab.id}:${activeTab.runSeq}:${activeTab.activeResultSet}`}
                      resultSet={activeResultSet}
                      showMenu={showMenu}
                      onExport={(f) => void handleExport(f)}
                      onCopyAll={copyAllTsv}
                      editing={gridEditing(activeTab)}
                      onNearEnd={
                        activeTab.stream && !activeTab.stream.done
                          ? () => void loadMoreRows()
                          : undefined
                      }
                      foreignKeys={
                        activeTab.activeResultSet === 0 ? activeTab.source?.fks : undefined
                      }
                      onNavigateFk={(target, value) => {
                        if (activeProfile) {
                          const q = activeProfile.driver === "postgres" ? '"' : "`";
                          const ns = activeTab.source?.namespace ?? "";
                          const lit = `'${value.replace(/'/g, "''")}'`;
                          void newTab(
                            activeProfile,
                            `SELECT * FROM ${q}${ns}${q}.${q}${target.refTable}${q} WHERE ${q}${target.refColumn}${q} = ${lit};`,
                          );
                        }
                      }}
                    />
                  )}
                  {activeTab.outcome.result_sets.length === 0 && (
                    <div className="grid-message">{t("results.doneNoResults")}</div>
                  )}
                </>
              ) : (
                activeTab.connecting && !activeTab.sessionId ? (
                  <ConnectingNotice
                    name={activeTab.connecting.name}
                    since={activeTab.connecting.since}
                    onCancel={() => cancelConnect(activeTab.id)}
                  />
                ) : (
                  <div className="grid-message dim">
                    {activeTab.sessionId ? t("results.placeholder") : t("results.disconnected")}
                  </div>
                )
              ))}
                    </div>
                  </>
                );
              })()}
            </div>
            </div>

            <div className="statusbar">
              <span>
                <span
                  className={`server-dot ${activeTab.sessionId ? "on" : ""}`}
                  style={activeProfile?.color ? { background: activeProfile.color } : undefined}
                />
                {activeProfile?.name}
                {(activeTab.currentDb ?? activeTab.database) && <span className="col-type">▸ {activeTab.currentDb ?? activeTab.database}</span>}
                {activeProfile && (
                  <span className="driver-badge">{ENGINES[activeProfile.driver].badge}</span>
                )}
                {t(activeTab.sessionId ? "status.connected" : activeTab.connecting ? "status.connecting" : "status.disconnected")}
              </span>
              {activeProfile?.environment && activeProfile.environment !== "dev" && (
                <span className={`env-badge ${activeProfile.environment}`}>
                  {t(activeProfile.environment === "production" ? "status.production" : "status.staging")}
                </span>
              )}
              {activeProfile?.readOnly && (
                <span className="env-badge readonly">{t("status.readOnly")}</span>
              )}
              {activeTab.source && (
                <span className="col-type">
                  {activeTab.source.namespace}.{activeTab.source.table}
                  {activeTab.source.pk.length > 0 ? t("status.editable") : ""}
                </span>
              )}
              {!activeTab.sessionId && !activeTab.connecting && (
                <>
                  <button
                    className="statusbar-btn"
                    title={t("status.connectTab")}
                    onClick={(e) =>
                      profiles.some((p) => p.id === activeTab.profileId)
                        ? void reconnectTab(activeTab.id)
                        : showMenu(
                            e,
                            compatibleProfiles(activeTab).map((p) => ({
                              label: p.name,
                              onClick: () => void reconnectTab(activeTab.id, p.id),
                            })),
                          )
                    }
                  >
                    <PlugIcon size={11} /> {t("status.connect")}
                  </button>
                  {profiles.length > 0 && (
                    <button
                      className="statusbar-btn"
                      title={t("status.pickConnection")}
                      onClick={(e) => {
                        const compat = compatibleProfiles(activeTab);
                        showMenu(
                          e,
                          compat.length > 0
                            ? compat.map((p) => ({
                                label: p.id === activeTab.profileId ? `${p.name}  ✓` : p.name,
                                onClick: () => void reconnectTab(activeTab.id, p.id),
                              }))
                            : [{ label: t("tab.noCompatibleMenu"), onClick: () => {} }],
                        );
                      }}
                    >
                      <ChevronDownIcon size={10} />
                    </button>
                  )}
                </>
              )}
              {activeTab.outcome && (
                <>
                  <span>{activeTab.outcome.elapsed_ms} ms</span>
                  <span>
                    {tn("results.rows", totalRows ?? 0)}
                    {activeTab.stream && t(activeTab.stream.done ? "status.streamDone" : "status.streaming")}
                  </span>
                  {activeTab.outcome.reconnected && (
                    <span className="reconnected">{t("status.autoReconnected")}</span>
                  )}
                </>
              )}

              <HaBadge dbaMode={dbaMode} />
              <StatusZoom uiZoom={uiZoom} editorFont={editorFont} onZoom={bumpUiZoom} onZoomReset={() => setUiZoom(UI_ZOOM.default)} onFont={bumpEditorFont} editorRef={editorRef} />
            </div>
          </>
        )}

        {!activeTab && (
          <div className="welcome">
            <h1 className="wordmark-hero">
              belt<span className="wm-dot">.</span><span className="wm-ran">ran</span>
            </h1>
            <p>{t("welcome.tagline")}</p>
            <button className="primary" onClick={() => setShowModal(true)}>
              {t("welcome.register")}
            </button>
            <div className="welcome-hints">
              <span>
                <kbd>{kbd("K")}</kbd> {t("hint.commands")}
              </span>
              <span>
                <kbd>{kbd("T")}</kbd> {t("hint.newtab")}
              </span>
              <span>
                <kbd>F5</kbd> {t("hint.run")}
              </span>
              <span>
                <kbd>{kbd("F", { shift: true })}</kbd> {t("hint.format")}
              </span>
            </div>
          </div>
        )}
        {activeTab?.kind === "diff" && (
          <ResultDiffView
            left={diffSideFor(srcA)}
            right={diffSideFor(srcB)}
            candidates={tabs
              .filter((t) => (t.outcome?.result_sets?.[t.activeResultSet ?? 0]?.columns.length ?? 0) > 0)
              .map((t) => ({ id: t.id, label: t.title }))}
            connections={profiles.map((p) => ({ id: p.id, label: p.name }))}
            theme={monacoThemeFor(theme)}
            onActivate={(side) => {
              const src = side === "a" ? srcARef.current : srcBRef.current;
              if (src?.kind === "query") {
                const drv = profilesRef.current.find((p) => p.id === src.profileId)?.driver ?? null;
                setCompletionProfile(src.profileId, drv);
              }
            }}
            onPick={assignDiff}
            onPickQuery={pickQuery}
            onEditSql={editSql}
            onSetConn={setConn}
            onRunBoth={runBothDiff}
            onCancel={(zone) => void cancelDiffQuery(zone)}
            dropZone={dropZone as "a" | "b" | null}
            onClear={clearDiffSide}
            onClose={() => activeTabId && closeTab(activeTabId)}
          />
        )}
      </main>

      {AI_ENABLED && aiOpen && (
        <>
          <SplitHandle
            direction="col"
            onDrag={panes.dragAi}
          />
          <aside className="ai-panel" style={{ width: panes.aiW, minWidth: panes.aiW }}>
            <AiPanel
              profile={activeProfile ?? profiles[0] ?? null}
              querySessionId={
                explorerSessions[(activeProfile ?? profiles[0])?.id ?? ""]
              }
              getEditorSql={getEditorSql}
              onInsertSql={insertAiSql}
              onClose={() => setAiOpen(false)}
            />
          </aside>
        </>
      )}

      <AppModals
        menu={menu}
        profiles={profiles}
        paletteActions={paletteActions}
        tabs={tabs}
        mru={mru}
        activeProfile={activeProfile}
        activeTab={activeTab}
        explorerSessions={explorerSessions}
        nsByProfile={nsByProfile}
        library={library}
        editingProfile={editingProfile}
        draftProfile={draftProfile}
        objSearchOpen={objSearchOpen}
        paletteOpen={paletteOpen}
        switcherOpen={switcherOpen}
        snippetsOpen={snippetsOpen}
        queriesTab={queriesTab}
        history={history}
        onOpenHistory={(h) => { openFromHistory(h); setQueriesTab(null); }}
        onExportHistory={() => void exportAuditLog()}
        onClearHistory={clearHistoryAll}
        onPruneHistory={pruneOlder}
        sessionModalOpen={sessionModalOpen}
        diffOpen={diffOpen}
        showCatalog={showCatalog}
        showModal={showModal}
        designTarget={designTarget}
        compareTarget={compareTarget}
        dataDiffTarget={dataDiffTarget}
        permsTarget={permsTarget}
        alterTarget={alterTarget}
        erTarget={erTarget}
        importTarget={importTarget}
        backupTarget={backupTarget}
        profileTarget={profileTarget}
        setMenu={setMenu}
        setObjSearchOpen={setObjSearchOpen}
        setPaletteOpen={setPaletteOpen}
        setSwitcherOpen={setSwitcherOpen}
        setActiveTabId={setActiveTabId}
        setDesignTarget={setDesignTarget}
        setSnippetsOpen={setSnippetsOpen}
        setCompareTarget={setCompareTarget}
        setQueriesTab={setQueriesTab}
        setSessionModalOpen={setSessionModalOpen}
        setDataDiffTarget={setDataDiffTarget}
        setDiffOpen={setDiffOpen}
        setPermsTarget={setPermsTarget}
        setAlterTarget={setAlterTarget}
        setErTarget={setErTarget}
        setImportTarget={setImportTarget}
        setBackupTarget={setBackupTarget}
        setProfileTarget={setProfileTarget}
        setShowCatalog={setShowCatalog}
        setShowModal={setShowModal}
        setDraftProfile={setDraftProfile}
        setEditingProfile={setEditingProfile}
        setProfiles={setProfiles}
        openTable={openTable}
        newTab={newTab}
        openDoc={openDoc}
        showMenu={showMenu}
        askText={askText}
        disconnectProfile={disconnectProfile}
        passwordsRef={passwordsRef}
      />
      {dialogs}
    </div>
  );
}
