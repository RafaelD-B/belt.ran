import { connEndpoint } from "../connlabel";
import { TreeError } from "./TreeError";
import { GATE_WIZARD_EVENT, supportsRoleGate } from "../gaterole";
import { ENGINES } from "../engines";
import { useState, useRef, useEffect } from "react";
import type { CSSProperties } from "react";
import {
  resolveKey,
  tabbableKey,
  reconcileFocus,
  type NavNode,
} from "../treenav";
import {
  countRows,
  getDefinition,
  getPrimaryKey,
  grantsSql,
  listColumns,
  listDatabases,
  listForeignKeys,
  listIndexes,
  listNamespaces,
  listAcls,
  listObjects,
  listTableKeys,
  listTableTriggers,
  TABLE_TRIGGER_ENGINES,
  listUsers,
  mcpCapabilities,
  objectProperties,
  prefetchCompletionCatalog,
  newUserTemplate,
  qualifiedName,
  userCreateScript,
} from "../catalog";
import { aclDetail, aclLabel, revokeCommand, GRANT_TEMPLATE } from "../kafkaacl";
import type { KafkaAcl } from "../kafkaacl";
import type {
  CategoryDef,
  CategoryKey,
  ColumnDetail,
  DbObject,
  DbUser,
  ForeignKeyEdge,
  ObjProp,
  SubItem,
} from "../catalog";
import { engineCaps } from "../enginecaps";
import type { MenuItem } from "./ContextMenu";
import { ActivityIcon, AgentIcon, CatalogIcon, CategoryIcon, Chevron, CloseIcon, ColumnIcon, EngineIcon, FolderIcon, IndexIcon, KeyIcon, KeyLineIcon, LinkIcon, LockIcon, NewTabIcon, PlugIcon, PowerIcon, SchemaIcon, ShieldIcon, UserIcon } from "./Icons";
import type { ConnectionProfile, DriverKind } from "../types";
import { fmtNumber, t } from "../i18n";

interface Props {
  profiles: ConnectionProfile[];
  /** Sessão de metadados por conexão (independente das abas de consulta). */
  explorerSessions: Record<string, string>;
  onConnect: (profile: ConnectionProfile) => Promise<string | undefined>;
  /** Falha ao conectar pelo explorer — abre o box modal de erro (com o cru). */
  onConnError?: (raw: string) => void;
  onNewTab: (profile: ConnectionProfile) => void;
  /** Nova consulta mirando um banco específico (PG sem banco fixo). */
  onNewQueryForDb: (profile: ConnectionProfile, database: string) => void;
  onOpenTable: (profile: ConnectionProfile, namespace: string, table: string) => void;
  onOpenDefinition: (
    profile: ConnectionProfile,
    namespace: string,
    category: CategoryKey,
    obj: DbObject,
  ) => void;
  onOpenMonitor: (profile: ConnectionProfile) => void;
  /** «Atividade dos agentes» filtrada pela conexão (só com «Acesso para agentes»). */
  /** Sem `profile`, abre a atividade de todas as conexões (botão do cabeçalho). */
  onOpenAgentActivity?: (profile?: ConnectionProfile) => void;
  onOpenCount: (profile: ConnectionProfile, namespace: string, table: string) => void;
  /** Abre uma nova aba de consulta já com o SQL informado. */
  onOpenSqlTab: (profile: ConnectionProfile, sql: string) => void;
  onManagePerms: (profile: ConnectionProfile, user: DbUser, namespaces: string[]) => void;
  onBackup: (profile: ConnectionProfile, namespace: string) => void;
  onImportCsv: (profile: ConnectionProfile, namespace: string) => void;
  onErDiagram: (profile: ConnectionProfile, namespace: string) => void;
  onDesignTable: (profile: ConnectionProfile, namespace: string) => void;
  onAlterTable: (profile: ConnectionProfile, namespace: string, table: string) => void;
  onGenerateData: (profile: ConnectionProfile, namespace: string, table: string) => void;
  onDataDiff: (profile: ConnectionProfile, namespace: string, table: string) => void;
  onOpenSqlFile: (profile: ConnectionProfile) => void;
  onDisconnect: (profileId: string) => void;
  onEditProfile: (profile: ConnectionProfile) => void;
  onSetColor: (id: string, color: string | null) => void;
  /** Move a conexão para uma pasta (null = sem pasta). */
  onSetFolder: (id: string, folder: string | null) => void;
  /** Cria uma pasta nova (pede o nome) e move a conexão para ela. */
  onNewFolder: (id: string) => void;
  /** Pastas persistidas (podem estar vazias) + gestão. */
  connFolders: string[];
  onCreateFolder: () => void;
  onRenameFolder: (folder: string) => void;
  onDeleteFolder: (folder: string) => void;
  /** Cria uma subpasta dentro de `parent` (caminho "pai/filha"). */
  onNewSubfolder: (parent: string) => void;
  /** Move a pasta (e sua subárvore) para dentro de `target` (null = raiz). */
  onMoveFolder: (src: string, target: string | null) => void;
  onAddProfile: () => void;
  /** Abre o catálogo de servidores MCP (registro oficial). */
  onBrowseCatalog: () => void;
  /** Abre o perfil de dados de uma coluna (distintos/nulos/min-max/top-N). */
  onProfileColumn: (profile: ConnectionProfile, ns: string, table: string, column: string) => void;
  onDeleteProfile: (id: string) => void;
  showMenu: (e: React.MouseEvent, items: MenuItem[]) => void;
}

export function ObjectExplorer(props: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [namespaces, setNamespaces] = useState<Record<string, string[]>>({});
  // PG sem banco fixo: lista os bancos do cluster no topo (fase 1: leaves).
  const [databases, setDatabases] = useState<Record<string, string[]>>({});
  const [objects, setObjects] = useState<Record<string, DbObject[]>>({});
  const [columns, setColumns] = useState<Record<string, ColumnDetail[]>>({});
  const [subItems, setSubItems] = useState<Record<string, SubItem[]>>({});
  const [users, setUsers] = useState<Record<string, DbUser[]>>({});
  const [acls, setAcls] = useState<Record<string, KafkaAcl[]>>({});
  // MCP: categorias que o servidor anuncia (profile.id → ["tools",…]).
  const [mcpCaps, setMcpCaps] = useState<Record<string, CategoryKey[]>>({});
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());

  // Arrastar conexões para pastas (eventos de mouse — HTML5 DnD é bloqueado pelo
  // webview do Tauri). Soltar sobre um cabeçalho de pasta ou sobre outra conexão
  // move a conexão para aquela pasta (ou para a raiz).
  const connArm = useRef<{ kind: "conn" | "folder"; id: string; x: number; y: number } | null>(null);
  const connDragRef = useRef<string | null>(null);
  const folderDragRef = useRef<string | null>(null);
  const dropFolderRef = useRef<string | null | undefined>(undefined);
  const [connDrag, setConnDrag] = useState<string | null>(null);
  const [folderDrag, setFolderDrag] = useState<string | null>(null);
  const [dropFolder, setDropFolder] = useState<string | null | undefined>(undefined);
  const explorerPropsRef = useRef(props);
  explorerPropsRef.current = props;
  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!connDragRef.current && !folderDragRef.current) {
        const a = connArm.current;
        if (!a) return;
        if (Math.abs(e.clientX - a.x) + Math.abs(e.clientY - a.y) < 5) return;
        if (a.kind === "folder") {
          folderDragRef.current = a.id;
          setFolderDrag(a.id);
        } else {
          connDragRef.current = a.id;
          setConnDrag(a.id);
        }
        document.body.classList.add("reordering-tabs");
      }
      e.preventDefault();
      const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      const fh = el?.closest<HTMLElement>("[data-folder-target]");
      let target: string | null | undefined;
      if (folderDragRef.current) {
        // Arrastando uma pasta: alvo é a pasta sob o cursor (ou a raiz), menos ela
        // mesma e suas descendentes (não se pode mover uma pasta para dentro de si).
        const src = folderDragRef.current;
        if (fh) {
          const t = fh.dataset.folderTarget || "";
          target = t === src || t.startsWith(src + "/") ? undefined : t || null;
        } else target = null;
      } else if (fh) target = fh.dataset.folderTarget || null;
      else {
        const cn = el?.closest<HTMLElement>("[data-conn-id]");
        target = cn && cn.dataset.connId !== connDragRef.current ? cn.dataset.connFolder || null : undefined;
      }
      dropFolderRef.current = target;
      setDropFolder(target);
    };
    const up = () => {
      const cid = connDragRef.current;
      const fid = folderDragRef.current;
      if (cid && dropFolderRef.current !== undefined) {
        const cur = explorerPropsRef.current.profiles.find((p) => p.id === cid)?.folder ?? null;
        const t = dropFolderRef.current || null;
        if (t !== cur) explorerPropsRef.current.onSetFolder(cid, t);
      } else if (fid && dropFolderRef.current !== undefined) {
        explorerPropsRef.current.onMoveFolder(fid, dropFolderRef.current ?? null);
      }
      connArm.current = null;
      connDragRef.current = null;
      folderDragRef.current = null;
      dropFolderRef.current = undefined;
      setConnDrag(null);
      setFolderDrag(null);
      setDropFolder(undefined);
      document.body.classList.remove("reordering-tabs");
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, []);
  const onConnMouseDown = (e: React.MouseEvent, id: string) => {
    if (e.button !== 0) return;
    connArm.current = { kind: "conn", id, x: e.clientX, y: e.clientY };
  };
  const onFolderMouseDown = (e: React.MouseEvent, folder: string) => {
    if (e.button !== 0) return;
    connArm.current = { kind: "folder", id: folder, x: e.clientX, y: e.clientY };
  };
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  // Filtro sempre à vista no topo da árvore; Esc o esconde, a lupa o traz de volta.
  const [searchOpen, setSearchOpen] = useState(true);
  // Foco no filtro só quando a pessoa abre pela lupa — ao iniciar o app, o foco fica no editor.
  const [searchFocus, setSearchFocus] = useState(false);

  // Painel de metadados: ao clicar numa tabela/view, mostra
  // colunas (nome, tipo, nullable, PK) na base do explorer — sem abrir aba.
  const [inspected, setInspected] = useState<{
    profileId: string;
    ns: string;
    table: string;
    display: string;
    driver: ConnectionProfile["driver"];
    canSelect: boolean;
    columns: ColumnDetail[];
    pk: string[];
    props: ObjProp[];
    fks: ForeignKeyEdge[];
    definition: string;
  } | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  // Contagem exata de linhas (sob demanda — pode ser cara).
  const [exactCount, setExactCount] = useState<number | null>(null);
  const [countingRows, setCountingRows] = useState(false);
  // Painel minimizável (só o cabeçalho) — persiste entre sessões.
  const [metaCollapsed, setMetaCollapsed] = useState(
    () => localStorage.getItem("beltran.metaCollapsed") === "1",
  );
  useEffect(() => {
    localStorage.setItem("beltran.metaCollapsed", metaCollapsed ? "1" : "0");
  }, [metaCollapsed]);
  // Seções recolhíveis dentro do painel.
  const [propsOpen, setPropsOpen] = useState(true);
  const [colsOpen, setColsOpen] = useState(true);
  const [fksOpen, setFksOpen] = useState(true);
  const [defOpen, setDefOpen] = useState(true);
  // Sequência para descartar respostas fora de ordem (clique rápido entre tabelas).
  const inspectSeq = useRef(0);

  const inspectObject = async (
    profile: ConnectionProfile,
    ns: string,
    cat: CategoryDef,
    obj: DbObject,
  ) => {
    // Tabelas/views → colunas; funções/procedures/triggers/views → definição.
    if (!obj.canColumns && !obj.canDefinition) return;
    const sessionId = props.explorerSessions[profile.id];
    if (!sessionId) return;
    const seq = ++inspectSeq.current;
    setExactCount(null);
    setCountingRows(false);
    const base = {
      profileId: profile.id,
      ns,
      table: obj.name,
      display: obj.display,
      driver: profile.driver,
      canSelect: obj.canSelect,
    };
    setInspected({ ...base, columns: [], pk: [], props: [], fks: [], definition: "" });
    setInspectLoading(true);
    try {
      const [columns, pk, objProps, allFks, definition] = await Promise.all([
        obj.canColumns ? listColumns(sessionId, profile.driver, ns, obj.name) : Promise.resolve([] as ColumnDetail[]),
        obj.canColumns ? getPrimaryKey(sessionId, profile.driver, ns, obj.name).catch(() => [] as string[]) : Promise.resolve([] as string[]),
        obj.canColumns ? objectProperties(sessionId, profile.driver, ns, obj.name).catch(() => [] as ObjProp[]) : Promise.resolve([] as ObjProp[]),
        obj.canColumns ? listForeignKeys(sessionId, profile.driver, ns).catch(() => [] as ForeignKeyEdge[]) : Promise.resolve([] as ForeignKeyEdge[]),
        obj.canDefinition ? getDefinition(sessionId, profile.driver, ns, cat.key, obj).catch(() => "") : Promise.resolve(""),
      ]);
      if (seq !== inspectSeq.current) return; // clicaram noutro objeto: descarta
      const fks = allFks.filter((e) => e.table.toLowerCase() === obj.name.toLowerCase());
      setInspected({ ...base, columns, pk, props: objProps, fks, definition });
    } catch {
      if (seq === inspectSeq.current) setInspected(null);
    } finally {
      if (seq === inspectSeq.current) setInspectLoading(false);
    }
  };

  // COUNT(*) exato só faz sentido nas engines relacionais (não em Mongo/Kafka/…).
  const COUNTABLE = new Set(["postgres", "mysql", "doris", "sqlite", "sqlserver", "clickhouse"]);
  const runCount = async () => {
    if (!inspected) return;
    const sessionId = props.explorerSessions[inspected.profileId];
    if (!sessionId) return;
    setCountingRows(true);
    try {
      const n = await countRows(sessionId, inspected.driver, inspected.ns, inspected.table);
      setExactCount(n);
    } catch {
      setExactCount(null);
    } finally {
      setCountingRows(false);
    }
  };

  // --- Navegação por teclado (padrão ARIA "tree", roving tabindex). A ordem/nível
  //     dos nós é montada na MESMA travessia do render (regNode), então nunca deriva.
  //     A lógica pura (setas/ativação/reconcílio) mora em `treenav.ts`. ---
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const navOrderRef = useRef<NavNode[]>([]);
  const prevNavRef = useRef<NavNode[]>([]);
  // Reconstruídos a cada render, durante a montagem do JSX (via regNode).
  const navOrder: NavNode[] = [];
  const navActions: Record<string, { toggle?: () => void; activate?: () => void }> = {};

  type NodeActions = { toggle?: () => void; activate?: () => void };
  /** Registra um nó na ordem visual e devolve os props ARIA/foco do `.tree-node`.
      O `tabIndex` é gerido pelo effect (roving), não aqui. */
  const regNode = (node: NavNode, actions: NodeActions) => {
    navOrder.push(node);
    navActions[node.key] = actions;
    return {
      role: "treeitem" as const,
      "aria-level": node.level,
      "data-node-key": node.key,
      ...(node.expandable ? { "aria-expanded": node.expanded } : {}),
      // Pressionar o mouse foca o nó (o clique/duplo-clique já faz sua ação).
      onMouseDown: () => setFocusedKey(node.key),
    };
  };

  const focusNode = (key: string) => {
    setFocusedKey(key);
    const el = treeRef.current
      ? Array.from(treeRef.current.querySelectorAll<HTMLElement>("[data-node-key]")).find(
          (n) => n.getAttribute("data-node-key") === key,
        )
      : null;
    el?.focus();
    el?.scrollIntoView?.({ block: "nearest" });
  };

  const onTreeKeyDown = (e: React.KeyboardEvent) => {
    if (navOrder.length === 0) return;
    const cur = tabbableKey(navOrder, focusedKey);
    if (!cur) return;
    const intent = resolveKey(navOrder, cur, e.key);
    if (intent.type === "none") return;
    e.preventDefault();
    if (intent.type === "focus") focusNode(intent.key);
    else if (intent.type === "toggle") {
      setFocusedKey(cur);
      navActions[intent.key]?.toggle?.();
    } else {
      navActions[intent.key]?.activate?.();
    }
  };

  // Roving tabindex + reconcílio do foco quando a lista visível muda. Roda a cada
  // render: barato (uma passada nos treeitems), e o DOM já está montado.
  useEffect(() => {
    const nav = navOrderRef.current;
    if (focusedKey && !nav.some((n) => n.key === focusedKey)) {
      const next = reconcileFocus(nav, prevNavRef.current, focusedKey);
      prevNavRef.current = nav;
      if (next !== focusedKey) setFocusedKey(next);
      return;
    }
    prevNavRef.current = nav;
    const tab = tabbableKey(nav, focusedKey);
    treeRef.current
      ?.querySelectorAll<HTMLElement>("[data-node-key]")
      .forEach((el) =>
        el.setAttribute("tabindex", el.getAttribute("data-node-key") === tab ? "0" : "-1"),
      );
  });

  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });

  const withLoading = async (
    key: string,
    fn: () => Promise<void>,
    onError?: (msg: string) => void,
  ) => {
    setLoading((prev) => new Set(prev).add(key));
    setErrors((prev) => ({ ...prev, [key]: "" }));
    try {
      await fn();
    } catch (e) {
      setErrors((prev) => ({ ...prev, [key]: String(e) }));
      onError?.(String(e));
    } finally {
      setLoading((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  /** Conecta (se preciso), expande e carrega os schemas. */
  const connectProfile = async (profile: ConnectionProfile) => {
    // No primeiro clique a sessão ainda não está nas props: usa o id
    // retornado pelo onConnect em vez de reler o estado.
    let sessionId: string | undefined = props.explorerSessions[profile.id];
    await withLoading(
      profile.id,
      async () => {
        if (!sessionId) sessionId = await props.onConnect(profile);
      },
      props.onConnError,
    );
    // Só expande no SUCESSO. Se falhou (sem sessão), o nó fica recolhido com o
    // erro embaixo, e o próximo clique tenta conectar de novo (não fica travado).
    if (sessionId) {
      if (!expanded.has(profile.id)) toggle(profile.id);
      await loadNamespaces(profile, sessionId);
    }
  };

  // Perfil "derivado" por banco (id composto "real::banco"): reaproveita toda a
  // máquina da árvore (chaveada por profile.id) e a sessão própria daquele banco.
  const deriveDbProfile = (profile: ConnectionProfile, db: string): ConnectionProfile => ({
    ...profile,
    id: `${profile.id}::${db}`,
    name: `${profile.name} ▸ ${db}`,
    database: db,
  });

  /** Conecta a sessão dedicada de um banco (PG sem banco fixo) e carrega schemas. */
  const connectDbProfile = async (profile: ConnectionProfile, db: string) => {
    const dbp = deriveDbProfile(profile, db);
    if (expanded.has(dbp.id)) {
      toggle(dbp.id);
      return;
    }
    let sessionId: string | undefined = props.explorerSessions[dbp.id];
    await withLoading(
      dbp.id,
      async () => {
        if (!sessionId) sessionId = await props.onConnect(dbp);
      },
      props.onConnError,
    );
    // Só expande no sucesso (falha deixa o erro visível e permite re-tentar).
    if (sessionId) {
      toggle(dbp.id);
      await loadNamespaces(dbp, sessionId);
    }
  };

  const expandProfile = async (profile: ConnectionProfile) => {
    // Conectado e aberto → recolhe. Caso contrário (fechado, ou aberto após
    // falha sem sessão), tenta conectar/re-tentar.
    if (props.explorerSessions[profile.id] && expanded.has(profile.id)) {
      toggle(profile.id);
      return;
    }
    await connectProfile(profile);
  };

  /** Limpa todo o estado local de um perfil (após desconectar/editar). */
  const dropProfileState = (profileId: string) => {
    // Limpa o perfil E os derivados por banco ("perfil::banco").
    const mine = (k: string) => k === profileId || k.startsWith(`${profileId}::`);
    const dropKeys = <T,>(prev: Record<string, T>) =>
      Object.fromEntries(Object.entries(prev).filter(([k]) => !mine(k)));
    setNamespaces(dropKeys);
    setDatabases(dropKeys);
    setUsers(dropKeys);
    dropCachesWithPrefix(profileId); // pega "perfil/…" E "perfil::banco/…"
    setExpanded((prev) => new Set([...prev].filter((k) => !k.startsWith(profileId))));
  };

  // PG sem banco fixo → o topo lista os BANCOS do cluster (o usuário escolhe
  // qual explorar / mirar a query), em vez dos schemas de um banco só.
  // PG e SQL Server sem banco fixo: mostram o nó "Databases" (cada conexão
  // prende um banco, então cada banco vira um perfil derivado com sua sessão).
  const showsDatabases = (p: ConnectionProfile) =>
    (p.driver === "postgres" || p.driver === "sqlserver") && !p.database;

  const loadNamespaces = async (profile: ConnectionProfile, sessionId: string) => {
    if (showsDatabases(profile)) {
      if (databases[profile.id]) return;
      await withLoading(profile.id, async () => {
        const dbs = await listDatabases(sessionId, profile.driver);
        setDatabases((prev) => ({ ...prev, [profile.id]: dbs }));
      });
      return;
    }
    if (namespaces[profile.id]) return;
    await withLoading(profile.id, async () => {
      const ns = await listNamespaces(sessionId, profile.driver);
      setNamespaces((prev) => ({ ...prev, [profile.id]: ns }));
      // MCP: descobre quais categorias o servidor expõe (esconde as demais).
      if (profile.driver === "mcp") {
        const caps = await mcpCapabilities(sessionId);
        setMcpCaps((prev) => ({ ...prev, [profile.id]: caps }));
      }
    });
  };

  const expandCategory = async (
    profile: ConnectionProfile,
    ns: string,
    cat: CategoryDef,
  ) => {
    const key = `${profile.id}/${ns}/${cat.key}`;
    const sessionId = props.explorerSessions[profile.id];
    if (!sessionId) return;
    if (!expanded.has(key) && !objects[key]) {
      await withLoading(key, async () => {
        const objs = await listObjects(sessionId, profile.driver, ns, cat.key);
        setObjects((prev) => ({ ...prev, [key]: objs }));
      });
    }
    toggle(key);
  };

  const expandObject = (obj: DbObject, key: string) => {
    if (!obj.canColumns) return;
    toggle(key);
  };

  type SubFolder = "cols" | "idx" | "keys" | "trg";

  const expandSubFolder = async (
    profile: ConnectionProfile,
    ns: string,
    obj: DbObject,
    objKey: string,
    folder: SubFolder,
  ) => {
    const key = `${objKey}#${folder}`;
    const sessionId = props.explorerSessions[profile.id];
    if (!sessionId) return;
    if (!expanded.has(key) && !columns[key] && !subItems[key]) {
      await withLoading(key, async () => {
        if (folder === "cols") {
          const cols = await listColumns(sessionId, profile.driver, ns, obj.name);
          setColumns((prev) => ({ ...prev, [key]: cols }));
        } else {
          const items =
            folder === "idx"
              ? await listIndexes(sessionId, profile.driver, ns, obj.name)
              : folder === "trg"
                ? await listTableTriggers(sessionId, profile.driver, ns, obj.name)
                : await listTableKeys(sessionId, profile.driver, ns, obj.name);
          setSubItems((prev) => ({ ...prev, [key]: items }));
        }
      });
    }
    toggle(key);
  };

  /** Trigger da pasta da tabela como objeto, para reaproveitar o DDL (getDefinition) dos objetos. */
  const triggerObj = (item: SubItem): DbObject => ({
    name: item.name,
    display: item.name,
    meta: item.meta,
    canSelect: false,
    canColumns: false,
    canDefinition: true,
  });

  const subFoldersFor = (cat: CategoryDef, driver: DriverKind): Array<{ id: SubFolder; label: string }> => {
    // Coleção do Mongo: documento tem CAMPOS (não colunas) e não tem chaves/constraints de tabela.
    const isCollection = cat.look === "collection";
    const folders: Array<{ id: SubFolder; label: string }> = [
      { id: "cols", label: t(isCollection ? "explorer.folder.fields" : "explorer.folder.columns") },
    ];
    if (cat.key === "tables" || cat.key === "matviews") {
      folders.push({ id: "idx", label: t("explorer.folder.indexes") });
    }
    if (cat.key === "tables" && !isCollection) {
      folders.push({ id: "keys", label: t("explorer.folder.keys") });
    }
    // Triggers pertencem à tabela, não a uma pasta solta do schema.
    if (cat.key === "tables" && TABLE_TRIGGER_ENGINES.includes(driver)) {
      folders.push({ id: "trg", label: t("explorer.cat.triggers") });
    }
    return folders;
  };

  // Esqueleto JSON dos argumentos, a partir do spec compacto ("{ message* }" das
  // tools ou "city*, state" dos prompts). Cada arg vira uma chave com "" para o
  // usuário preencher — sem isso, tools/prompts com args obrigatórios dão erro.
  const mcpArgSkeleton = (spec: string | undefined): string => {
    const names = (spec ?? "")
      .replace(/[{}]/g, "")
      .split(",")
      .map((s) => s.trim().replace(/\*$/, ""))
      .filter(Boolean);
    if (names.length === 0) return "{}";
    return `{\n${names.map((n) => `  ${n}: ""`).join(",\n")}\n}`;
  };

  // MCP: o comando da DSL para um objeto, conforme a categoria.
  const mcpCommandFor = (catKey: string, name: string, argSpec?: string) =>
    catKey === "tools"
      ? `call ${name} ${mcpArgSkeleton(argSpec)}`
      : catKey === "resources"
        ? `read ${name}`
        : `prompt ${name} ${mcpArgSkeleton(argSpec)}`;

  const openObject = (
    profile: ConnectionProfile,
    ns: string,
    cat: CategoryDef,
    obj: DbObject,
  ) => {
    if (profile.driver === "mcp") {
      props.onOpenSqlTab(profile, mcpCommandFor(cat.key, obj.name, obj.meta));
      return;
    }
    if (obj.canSelect) {
      props.onOpenTable(profile, ns, obj.name);
    } else if (obj.canDefinition) {
      props.onOpenDefinition(profile, ns, cat.key, obj);
    }
  };

  const dropCachesWithPrefix = (prefix: string) => {
    const drop = <T,>(record: Record<string, T>): Record<string, T> =>
      Object.fromEntries(Object.entries(record).filter(([k]) => !k.startsWith(prefix)));
    setObjects((prev) => drop(prev));
    setColumns((prev) => drop(prev));
  };

  const refreshProfile = (profile: ConnectionProfile) => {
    const sessionId = props.explorerSessions[profile.id];
    const prefix = `${profile.id}/`;
    // Nós de categoria abertos (ex.: "perfil/schema/tables"): guardar ANTES de
    // limpar o cache para RE-BUSCAR seus objetos. Sem isso, o nó continua no
    // `expanded` mas com o cache dropado — e o fetch só ocorre no toggle —, então
    // ficava aberto e vazio (dados/tabelas criados fora não apareciam no refresh).
    const openCatKeys = [...expanded].filter((k) => k.startsWith(prefix) && objects[k] !== undefined);
    setNamespaces((prev) => {
      const next = { ...prev };
      delete next[profile.id];
      return next;
    });
    dropCachesWithPrefix(prefix);
    if (!sessionId) return;
    // O «Atualizar» também relê o catálogo do autocomplete (objetos criados fora
    // do app passam a ser sugeridos).
    void prefetchCompletionCatalog(sessionId, profile.driver, profile.id, true).catch(() => {});
    void withLoading(profile.id, async () => {
      const ns = await listNamespaces(sessionId, profile.driver);
      setNamespaces((prev) => ({ ...prev, [profile.id]: ns }));
    });
    // Re-busca os objetos de cada categoria que estava aberta (mantém a navegação).
    for (const key of openCatKeys) {
      const tail = key.slice(prefix.length); // "<ns>/<catKey>"
      const slash = tail.lastIndexOf("/");
      if (slash < 0) continue;
      const ns = tail.slice(0, slash);
      const catKey = tail.slice(slash + 1) as CategoryKey;
      void withLoading(key, async () => {
        const objs = await listObjects(sessionId, profile.driver, ns, catKey);
        setObjects((prev) => ({ ...prev, [key]: objs }));
      });
    }
  };

  /** Pastas existentes, como caminhos "pai/filha" — inclui os ancestrais
   *  implícitos (uma conexão em "Prod/Clientes" faz "Prod" existir). */
  const allFolders = (): string[] => {
    const set = new Set<string>();
    const add = (path: string) => {
      const parts = path.split("/");
      for (let i = 1; i <= parts.length; i++) set.add(parts.slice(0, i).join("/"));
    };
    for (const f of props.connFolders) add(f);
    for (const p of props.profiles) if (p.folder) add(p.folder);
    return [...set];
  };

  /** Itens da árvore de conexões, em travessia (DFS): cada pasta seguida de suas
   *  subpastas e conexões (recolher esconde a subárvore); por fim, as sem pasta. */
  type TreeItem =
    | { kind: "folder"; folder: string; depth: number }
    | { kind: "profile"; profile: ConnectionProfile; folder: string | null; depth: number };
  const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
  const buildTreeItems = (): TreeItem[] => {
    const byName = (a: ConnectionProfile, b: ConnectionProfile) => a.name.localeCompare(b.name);
    const folders = allFolders();
    const childFolders = (parent: string) =>
      folders.filter((f) => parentOf(f) === parent).sort((a, b) => a.localeCompare(b));
    // Com busca: a conexão aparece se o nome/host bate ou se tem objeto correspondente carregado.
    const profilesIn = (folder: string | null) =>
      props.profiles
        .filter((p) => (p.folder ?? null) === folder)
        .filter((p) => !q || hit(p.name) || hit(connEndpoint(p)) || profHasHit(p))
        .sort(byName);
    const items: TreeItem[] = [];
    const walk = (parent: string, depth: number) => {
      for (const f of childFolders(parent)) {
        items.push({ kind: "folder", folder: f, depth });
        if (!collapsedFolders.has(f)) {
          walk(f, depth + 1);
          for (const p of profilesIn(f)) items.push({ kind: "profile", profile: p, folder: f, depth: depth + 1 });
        }
      }
    };
    walk("", 0);
    for (const p of profilesIn(null)) items.push({ kind: "profile", profile: p, folder: null, depth: 0 });
    return items;
  };

  /** Menu de contexto de uma pasta (nova subpasta/renomear/excluir). */
  const folderMenu = (folder: string): MenuItem[] => [
    { label: t("explorer.menu.newSubfolder"), onClick: () => props.onNewSubfolder(folder) },
    { separator: true },
    { label: t("explorer.menu.renameFolder"), onClick: () => props.onRenameFolder(folder) },
    { label: t("explorer.menu.deleteFolder"), danger: true, onClick: () => props.onDeleteFolder(folder) },
  ];

  const profileMenu = (profile: ConnectionProfile): MenuItem[] => {
    const connected = Boolean(props.explorerSessions[profile.id]);
    const isSql = engineCaps(profile.driver).isSql;
    return [
      connected
        ? {
            label: t("explorer.menu.disconnect"),
            onClick: () => {
              props.onDisconnect(profile.id);
              dropProfileState(profile.id);
            },
          }
        : { label: t("explorer.menu.connect"), onClick: () => void connectProfile(profile) },
      { separator: true },
      { label: t("explorer.menu.newQuery"), onClick: () => props.onNewTab(profile) },
      { label: t("palette.cmd.monitor"), onClick: () => props.onOpenMonitor(profile) },
      ...(supportsRoleGate(profile.driver)
        ? [{ label: t("gates.menu.fromConnection"), onClick: () => window.dispatchEvent(new CustomEvent(GATE_WIZARD_EVENT, { detail: profile.id })) }]
        : []),
      { separator: true },
      {
        label: t(isSql ? "explorer.menu.openSqlFile" : "explorer.menu.openFile"),
        onClick: () => props.onOpenSqlFile(profile),
      },
      { separator: true },
      { label: t("explorer.menu.editConnection"), onClick: () => props.onEditProfile(profile) },
      {
        label: t("explorer.menu.moveToFolder"),
        submenu: [
          ...allFolders()
            .filter((f) => f !== profile.folder)
            .map((f) => ({ label: f, onClick: () => props.onSetFolder(profile.id, f) })),
          ...(allFolders().some((f) => f !== profile.folder) ? [{ separator: true }] : []),
          { label: t("explorer.menu.newFolder"), onClick: () => props.onNewFolder(profile.id) },
          ...(profile.folder
            ? [{ label: t("explorer.menu.removeFromFolder"), onClick: () => props.onSetFolder(profile.id, null) }]
            : []),
        ],
      },
      { label: t("common.refresh"), onClick: () => refreshProfile(profile) },
      { separator: true },
      {
        label: t("explorer.menu.connColor"),
        swatches: {
          colors: [null, "#e05c5c", "#e0a05c", "#d6b820", "#57c9a5", "#4d9fff", "#c792ea"],
          onPick: (color) => props.onSetColor(profile.id, color),
        },
      },
      { separator: true },
      {
        label: t("explorer.menu.removeConnection"),
        danger: true,
        onClick: () => props.onDeleteProfile(profile.id),
      },
    ];
  };

  const namespaceMenu = (profile: ConnectionProfile, ns: string): MenuItem[] => {
    const refresh: MenuItem = {
      label: t("common.refresh"),
      onClick: () => dropCachesWithPrefix(`${profile.id}/${ns}/`),
    };
    // MCP: não é banco relacional — nada de designer/backup-SQL/CSV/ER. Só
    // nova consulta + atalhos pra inspecionar o servidor.
    if (profile.driver === "mcp") {
      return [
        { label: t("explorer.menu.newQuery"), onClick: () => props.onNewTab(profile) },
        { label: t("explorer.menu.serverInfo"), onClick: () => props.onOpenSqlTab(profile, "info") },
        { label: t("explorer.menu.listTools"), onClick: () => props.onOpenSqlTab(profile, "tools") },
        refresh,
      ];
    }
    // Kafka (cluster) e MongoDB (banco) não têm designer/backup-SQL/ER.
    if (profile.driver === "kafka" || profile.driver === "mongodb") {
      return [{ label: t("explorer.menu.newQuery"), onClick: () => props.onNewTab(profile) }, refresh];
    }
    return [
      { label: t("explorer.menu.newQuery"), onClick: () => props.onNewTab(profile) },
      { label: t("explorer.menu.newTable"), onClick: () => props.onDesignTable(profile, ns) },
      { label: t("explorer.menu.backup"), onClick: () => props.onBackup(profile, ns) },
      { label: t("explorer.menu.importData"), onClick: () => props.onImportCsv(profile, ns) },
      { label: t("explorer.menu.erDiagram"), onClick: () => props.onErDiagram(profile, ns) },
      refresh,
    ];
  };

  const expandSecurity = async (profile: ConnectionProfile) => {
    const key = `${profile.id}#security`;
    const sessionId = props.explorerSessions[profile.id];
    if (!sessionId) return;
    if (!expanded.has(key) && !users[profile.id]) {
      await withLoading(key, async () => {
        const list = await listUsers(sessionId, profile.driver);
        setUsers((prev) => ({ ...prev, [profile.id]: list }));
      });
    }
    toggle(key);
  };

  // Kafka: nó "ACLs" (não há usuários SQL) — lista via a DSL `acls`.
  const expandAcls = async (profile: ConnectionProfile) => {
    const key = `${profile.id}#security`;
    const sessionId = props.explorerSessions[profile.id];
    if (!sessionId) return;
    if (!expanded.has(key) && !acls[profile.id]) {
      await withLoading(key, async () => {
        const list = await listAcls(sessionId);
        setAcls((prev) => ({ ...prev, [profile.id]: list }));
      });
    }
    toggle(key);
  };

  const dropAcls = (profileId: string) =>
    setAcls((prev) => {
      const next = { ...prev };
      delete next[profileId];
      return next;
    });

  const aclNodeMenu = (profile: ConnectionProfile): MenuItem[] => [
    { label: t("explorer.menu.newAcl"), onClick: () => props.onOpenSqlTab(profile, GRANT_TEMPLATE) },
    { label: t("explorer.menu.listAcls"), onClick: () => props.onOpenSqlTab(profile, "acls") },
    { label: t("common.refresh"), onClick: () => dropAcls(profile.id) },
  ];

  const aclLeafMenu = (profile: ConnectionProfile, acl: KafkaAcl): MenuItem[] => [
    // Abre o comando exato numa aba — o usuário revisa e executa.
    { label: t("explorer.menu.revoke"), onClick: () => props.onOpenSqlTab(profile, revokeCommand(acl)) },
    { label: t("explorer.menu.copyPrincipal"), onClick: () => void navigator.clipboard.writeText(acl.principal) },
  ];

  const userMenu = (profile: ConnectionProfile, user: DbUser): MenuItem[] => [
    {
      label: t("explorer.menu.viewGrants"),
      onClick: () => props.onOpenSqlTab(profile, grantsSql(profile.driver, user)),
    },
    {
      label: t("explorer.menu.grantRevoke"),
      onClick: () => props.onManagePerms(profile, user, namespaces[profile.id] ?? []),
    },
    {
      label: t("explorer.menu.scriptCreate"),
      onClick: () => {
        const sessionId = props.explorerSessions[profile.id];
        if (!sessionId) return;
        void userCreateScript(sessionId, profile.driver, user)
          .then((sql) => props.onOpenSqlTab(profile, sql))
          .catch((e) =>
            props.onOpenSqlTab(profile, `-- ${t("explorer.scriptFailed")}: ${e}\n`),
          );
      },
    },
    { separator: true },
    {
      label: t("explorer.menu.newUser"),
      onClick: () => props.onOpenSqlTab(profile, newUserTemplate(profile.driver)),
    },
  ];

  // "Script as": monta SELECT/INSERT/UPDATE/DROP numa aba, com as
  // colunas reais (busca sob demanda) e bind vars `:coluna` para o usuário.
  const scriptAs = async (
    profile: ConnectionProfile,
    ns: string,
    obj: DbObject,
    kind: "SELECT" | "INSERT" | "UPDATE" | "DROP",
  ) => {
    const q = qualifiedName(profile.driver, ns, obj.name);
    if (kind === "DROP") {
      props.onOpenSqlTab(profile, `DROP TABLE ${q};`);
      return;
    }
    const sid = props.explorerSessions[profile.id];
    let cols: string[] = [];
    if (sid) {
      try {
        cols = (await listColumns(sid, profile.driver, ns, obj.name)).map((c) => c.name);
      } catch {
        // sem catálogo de colunas: cai no placeholder
      }
    }
    if (cols.length === 0) cols = [`/* ${t("explorer.sql.columns")} */`];
    let sql = "";
    if (kind === "SELECT") {
      sql = `SELECT ${cols.join(", ")}\nFROM ${q};`;
    } else if (kind === "INSERT") {
      sql = `INSERT INTO ${q} (${cols.join(", ")})\nVALUES (${cols.map((c) => `:${c}`).join(", ")});`;
    } else if (kind === "UPDATE") {
      sql = `UPDATE ${q}\nSET ${cols.map((c) => `${c} = :${c}`).join(",\n    ")}\nWHERE /* ${t("explorer.sql.condition")} */;`;
    }
    props.onOpenSqlTab(profile, sql);
  };

  const copyItems = (profile: ConnectionProfile, ns: string, obj: DbObject): MenuItem[] => [
    { label: t("explorer.menu.copyName"), onClick: () => void navigator.clipboard.writeText(obj.name) },
    {
      label: t("explorer.menu.copyQualified"),
      onClick: () =>
        void navigator.clipboard.writeText(qualifiedName(profile.driver, ns, obj.name)),
    },
  ];

  const objectMenu = (
    profile: ConnectionProfile,
    ns: string,
    cat: CategoryDef,
    obj: DbObject,
  ): MenuItem[] => {
    // MCP: tool → call, resource → read, prompt → prompt.
    if (profile.driver === "mcp") {
      const verb =
        t(cat.key === "tools" ? "explorer.menu.mcpCall" : cat.key === "resources" ? "explorer.menu.mcpRead" : "explorer.menu.mcpPrompt");
      return [
        { label: verb, onClick: () => props.onOpenSqlTab(profile, mcpCommandFor(cat.key, obj.name, obj.meta)) },
        {
          label: t(cat.key === "resources" ? "explorer.menu.copyUri" : "explorer.menu.copyName"),
          onClick: () => void navigator.clipboard.writeText(obj.name),
        },
      ];
    }
    // Redis: o objeto é uma CHAVE — ver (type-aware), TTL, apagar.
    if (profile.driver === "redis") {
      return [
        { label: t("explorer.menu.redisView"), onClick: () => props.onOpenSqlTab(profile, `view ${obj.name}`) },
        { label: "TTL", onClick: () => props.onOpenSqlTab(profile, `TTL ${obj.name}`) },
        { label: "TYPE", onClick: () => props.onOpenSqlTab(profile, `TYPE ${obj.name}`) },
        { label: t("explorer.menu.redisDel"), onClick: () => props.onOpenSqlTab(profile, `DEL ${obj.name}`) },
        { label: t("explorer.menu.copyName"), onClick: () => void navigator.clipboard.writeText(obj.name) },
      ];
    }
    // DynamoDB: o objeto é uma TABELA — scan / describe / PartiQL.
    if (profile.driver === "dynamodb") {
      return [
        { label: t("explorer.menu.dynamoScan"), onClick: () => props.onOpenSqlTab(profile, `scan ${obj.name} limit 100`) },
        { label: t("explorer.menu.dynamoDescribe"), onClick: () => props.onOpenSqlTab(profile, `describe ${obj.name}`) },
        {
          label: "PartiQL SELECT…",
          onClick: () => props.onOpenSqlTab(profile, `SELECT * FROM "${obj.name}" WHERE `),
        },
        { label: t("explorer.menu.copyName"), onClick: () => void navigator.clipboard.writeText(obj.name) },
      ];
    }
    // Kafka: o objeto é um TÓPICO — consumir, não "SELECT".
    if (profile.driver === "kafka") {
      return [
        {
          label: t("explorer.menu.consumeLatest"),
          onClick: () => props.onOpenSqlTab(profile, `consume ${obj.name} from latest limit 200`),
        },
        {
          label: t("explorer.menu.consumeEarliest"),
          onClick: () => props.onOpenSqlTab(profile, `consume ${obj.name} from earliest limit 200`),
        },
        { separator: true },
        { label: t("explorer.menu.copyTopic"), onClick: () => void navigator.clipboard.writeText(obj.name) },
      ];
    }

    // MongoDB: o objeto é uma COLEÇÃO — find/count/índices no dialeto mongosh.
    if (profile.driver === "mongodb") {
      return [
        // find via onOpenTable preserva a edição no grid (PK = _id).
        { label: t("explorer.menu.mongoFind"), onClick: () => props.onOpenTable(profile, ns, obj.name) },
        {
          label: t("explorer.menu.mongoCount"),
          onClick: () => props.onOpenSqlTab(profile, `use ${ns};\ndb.${obj.name}.countDocuments({})`),
        },
        {
          label: t("explorer.folder.indexes"),
          onClick: () => props.onOpenSqlTab(profile, `use ${ns};\ndb.${obj.name}.getIndexes()`),
        },
        { separator: true },
        ...copyItems(profile, ns, obj),
      ];
    }

    // SQL relacional (Postgres, MySQL, SQL Server, SQLite, ClickHouse, Doris).
    const items: MenuItem[] = [];
    if (obj.canSelect) {
      items.push(
        { label: "SELECT TOP 1000", onClick: () => props.onOpenTable(profile, ns, obj.name) },
        { label: t("explorer.menu.countRows"), onClick: () => props.onOpenCount(profile, ns, obj.name) },
      );
    }
    // "Script as ▸": CREATE/SELECT/INSERT/UPDATE/DROP prontos numa aba.
    const scriptSub: MenuItem[] = [];
    if (obj.canDefinition) {
      scriptSub.push({ label: "CREATE", onClick: () => props.onOpenDefinition(profile, ns, cat.key, obj) });
    }
    if (obj.canSelect) {
      scriptSub.push({ label: "SELECT", onClick: () => void scriptAs(profile, ns, obj, "SELECT") });
    }
    if (cat.key === "tables") {
      scriptSub.push(
        { label: "INSERT", onClick: () => void scriptAs(profile, ns, obj, "INSERT") },
        { label: "UPDATE", onClick: () => void scriptAs(profile, ns, obj, "UPDATE") },
        { separator: true },
        { label: "DROP", danger: true, onClick: () => void scriptAs(profile, ns, obj, "DROP") },
      );
    }
    if (scriptSub.length) items.push({ label: "Script as", submenu: scriptSub });
    if (cat.key === "tables") {
      items.push({
        label: t("explorer.menu.alterTable"),
        onClick: () => props.onAlterTable(profile, ns, obj.name),
      });
      items.push({
        label: t("explorer.menu.genData"),
        onClick: () => props.onGenerateData(profile, ns, obj.name),
      });
      items.push({
        label: t("explorer.menu.compareWith"),
        onClick: () => props.onDataDiff(profile, ns, obj.name),
      });
    }
    if (obj.canColumns || obj.canDefinition) {
      items.push({ label: t("explorer.menu.properties"), onClick: () => void inspectObject(profile, ns, cat, obj) });
    }
    if (items.length) items.push({ separator: true });
    items.push(...copyItems(profile, ns, obj));
    return items;
  };

  // ---- speed-search: filtra o que já foi carregado e auto-abre os ramos
  //      (namespace/categoria) que contêm objetos correspondentes. ----
  const q = query.trim().toLowerCase();
  const hit = (s: string) => s.toLowerCase().includes(q);
  const catShownObjs = (catKey: string): DbObject[] | undefined => {
    const objs = objects[catKey];
    if (!objs || !q) return objs;
    return objs.filter((o) => hit(o.display) || hit(o.name));
  };
  const catHasHit = (catKey: string) => {
    const s = catShownObjs(catKey);
    return !!(q && s && s.length);
  };
  const nsHasHit = (profile: ConnectionProfile, ns: string) =>
    ENGINES[profile.driver].categories.some((cat) => catHasHit(`${profile.id}/${ns}/${cat.key}`));
  const nsShow = (profile: ConnectionProfile, ns: string) =>
    !q || hit(ns) || nsHasHit(profile, ns);
  const catShow = (profile: ConnectionProfile, ns: string, cat: CategoryDef) => {
    // MCP: só mostra categorias que o servidor anuncia (uma vez carregadas).
    const caps = mcpCaps[profile.id];
    if (profile.driver === "mcp" && caps && !caps.includes(cat.key)) return false;
    return !q || hit(t(cat.label)) || catHasHit(`${profile.id}/${ns}/${cat.key}`);
  };
  const profHasHit = (profile: ConnectionProfile) =>
    (namespaces[profile.id] ?? []).some((ns) => hit(ns) || nsHasHit(profile, ns));

  // Categorias "de programabilidade": agrupadas sob uma pasta,
  // em vez de soltas ao lado de Tabelas/Views.
  const PROGRAMMABILITY = new Set<CategoryKey>([
    "functions",
    "procedures",
    "sequences",
    "types",
    "triggers",
    "events",
  ]);

  // Render de UMA categoria (nó + objetos + subpastas). Extraído para reuso
  // entre as categorias de topo e as agrupadas em "Programabilidade".
  const renderCategory = (
    profile: ConnectionProfile,
    ns: string,
    cat: CategoryDef,
    level: number,
  ) => {
    const catKey = `${profile.id}/${ns}/${cat.key}`;
    const catOpen = expanded.has(catKey) || catHasHit(catKey);
    const allObjs = objects[catKey];
    const objs = catShownObjs(catKey);
    return (
      <div key={catKey} className="tree-indent">
        <div
          {...regNode(
            { key: catKey, level, expandable: true, expanded: catOpen },
            { toggle: () => void expandCategory(profile, ns, cat) },
          )}
          className="tree-node category-node"
          onClick={() => expandCategory(profile, ns, cat)}
          onContextMenu={(e) =>
            props.showMenu(e, [{ label: t("common.refresh"), onClick: () => dropCachesWithPrefix(catKey) }])
          }
        >
          <span className="tree-label">
            <span className="twisty"><Chevron open={catOpen} /></span>
            <CategoryIcon k={cat.key} look={cat.look} />
            {t(cat.label)}
            {objs && <span className="col-type">({objs.length})</span>}
          </span>
        </div>
        {loading.has(catKey) && <div className="tree-loading">{t("common.loading")}</div>}
        {errors[catKey] && <TreeError error={errors[catKey]} onOpen={props.onConnError} />}

        {catOpen && !q && allObjs && allObjs.length === 0 && (
          <div className="tree-indent">
            <div className="tree-node leaf">
              <span className="tree-label col-type">{t("explorer.empty.category")}</span>
            </div>
          </div>
        )}
        {catOpen &&
          (objs ?? []).map((obj) => {
            const objKey = `${catKey}/${obj.name}`;
            const objOpen = expanded.has(objKey);
            return (
              <div key={objKey} className="tree-indent">
                <div
                  {...regNode(
                    { key: objKey, level: level + 1, expandable: obj.canColumns, expanded: objOpen },
                    {
                      toggle: () => expandObject(obj, objKey),
                      activate: () => openObject(profile, ns, cat, obj),
                    },
                  )}
                  className={`tree-node ${obj.canColumns ? "" : "leaf"} ${
                    inspected && inspected.profileId === profile.id && inspected.ns === ns && inspected.table === obj.name
                      ? "inspected"
                      : ""
                  }`}
                  onClick={() => {
                    expandObject(obj, objKey);
                  }}
                  onDoubleClick={() => openObject(profile, ns, cat, obj)}
                  onContextMenu={(e) => props.showMenu(e, objectMenu(profile, ns, cat, obj))}
                  title={
                    obj.canSelect
                      ? t("explorer.hint.table")
                      : obj.canDefinition
                        ? t("explorer.hint.program")
                        : undefined
                  }
                >
                  <span className="tree-label">
                    {obj.canColumns ? (
                      <span className="twisty"><Chevron open={objOpen} /></span>
                    ) : (
                      <span className="twisty" />
                    )}
                    <CategoryIcon k={cat.key} look={cat.look} />
                    {obj.display}
                    {obj.detail && <span className="col-type">{obj.detail}</span>}
                  </span>
                </div>
                {objOpen &&
                  subFoldersFor(cat, profile.driver).map((folder) => {
                    const fKey = `${objKey}#${folder.id}`;
                    const fOpen = expanded.has(fKey);
                    return (
                      <div key={fKey} className="tree-indent">
                        <div
                          {...regNode(
                            { key: fKey, level: level + 2, expandable: true, expanded: fOpen },
                            { toggle: () => void expandSubFolder(profile, ns, obj, objKey, folder.id) },
                          )}
                          className="tree-node"
                          onClick={() => expandSubFolder(profile, ns, obj, objKey, folder.id)}
                        >
                          <span className="tree-label">
                            <span className="twisty"><Chevron open={fOpen} /></span>
                            <FolderIcon open={fOpen} />
                            {folder.label}
                          </span>
                        </div>
                        {loading.has(fKey) && <div className="tree-loading">{t("common.loading")}</div>}
                        {errors[fKey] && <TreeError error={errors[fKey]} onOpen={props.onConnError} />}
                        {fOpen &&
                          folder.id === "cols" &&
                          (columns[fKey] ?? []).map((c) => (
                            <div key={c.name} className="tree-indent">
                              <div
                                {...regNode(
                                  { key: `${fKey}/${c.name}`, level: level + 3, expandable: false, expanded: false },
                                  {},
                                )}
                                className="tree-node leaf"
                                onContextMenu={(e) =>
                                  props.showMenu(e, [
                                    {
                                      label: t("explorer.menu.dataProfile"),
                                      onClick: () => props.onProfileColumn(profile, ns, obj.name, c.name),
                                    },
                                  ])
                                }
                              >
                                <span className="tree-label">
                                  <ColumnIcon />
                                  {c.name}
                                  <span className="col-type">
                                    {c.dataType}
                                    {c.nullable ? "" : " not null"}
                                  </span>
                                </span>
                              </div>
                            </div>
                          ))}
                        {fOpen &&
                          folder.id !== "cols" &&
                          (subItems[fKey] ?? []).map((item) => (
                            <div key={item.name} className="tree-indent">
                              <div
                                {...regNode(
                                  { key: `${fKey}/${item.name}`, level: level + 3, expandable: false, expanded: false },
                                  {},
                                )}
                                className="tree-node leaf"
                                title={item.detail}
                                {...(folder.id === "trg" && {
                                  // Trigger: duplo-clique/menu abrem o DDL (o mesmo «Script CREATE» dos objetos).
                                  onDoubleClick: () => props.onOpenDefinition(profile, ns, "triggers", triggerObj(item)),
                                  onContextMenu: (e: React.MouseEvent) =>
                                    props.showMenu(e, [
                                      { label: t("explorer.menu.scriptCreate"), onClick: () => props.onOpenDefinition(profile, ns, "triggers", triggerObj(item)) },
                                    ]),
                                })}
                              >
                                <span className="tree-label">
                                  {folder.id === "idx" ? <IndexIcon /> : folder.id === "trg" ? <CategoryIcon k="triggers" /> : <KeyIcon />}
                                  {item.name}
                                  <span className="col-type">{item.detail.slice(0, 48)}</span>
                                </span>
                              </div>
                            </div>
                          ))}
                      </div>
                    );
                  })}
              </div>
            );
          })}
      </div>
    );
  };

  // Categorias de um schema: topo (Tabelas/Views…) + pasta "Programabilidade".
  const renderCategories = (
    profile: ConnectionProfile,
    ns: string,
    nsKey: string,
    level: number,
  ) => {
    const shown = ENGINES[profile.driver].categories.filter((cat) => catShow(profile, ns, cat));
    const top = shown.filter((c) => !PROGRAMMABILITY.has(c.key));
    const prog = shown.filter((c) => PROGRAMMABILITY.has(c.key));
    const progKey = `${nsKey}#prog`;
    const progOpen =
      expanded.has(progKey) ||
      (!!q && prog.some((c) => catHasHit(`${profile.id}/${ns}/${c.key}`) || hit(t(c.label))));
    return (
      <>
        {top.map((cat) => renderCategory(profile, ns, cat, level))}
        {prog.length > 0 && (
          <div className="tree-indent">
            <div
              {...regNode(
                { key: progKey, level, expandable: true, expanded: progOpen },
                { toggle: () => toggle(progKey) },
              )}
              className="tree-node"
              onClick={() => toggle(progKey)}
            >
              <span className="tree-label">
                <span className="twisty"><Chevron open={progOpen} /></span>
                <FolderIcon open={progOpen} />
                {t("explorer.node.programmability")}
              </span>
            </div>
            {progOpen && prog.map((cat) => renderCategory(profile, ns, cat, level + 1))}
          </div>
        )}
      </>
    );
  };

  // Subárvore de schemas→categorias→objetos, reutilizável: a conexão passa
  // o perfil real; cada banco (PG sem banco fixo) passa o perfil DERIVADO
  // (id "real::banco"), que chaveia estado e sessão por banco.
  const schemaTree = (tp: ConnectionProfile, level: number) => {
    const profile = tp;
    return (
                (namespaces[profile.id] ?? [])
                  .filter((ns) => nsShow(profile, ns))
                  .map((ns) => {
                  const nsKey = `${profile.id}/${ns}`;
                  const nsOpen = expanded.has(nsKey) || nsHasHit(profile, ns);
                  return (
                    <div key={nsKey} className="tree-indent">
                      <div
                        {...regNode(
                          { key: nsKey, level, expandable: true, expanded: nsOpen },
                          { toggle: () => toggle(nsKey) },
                        )}
                        className="tree-node"
                        onClick={() => toggle(nsKey)}
                        onContextMenu={(e) => props.showMenu(e, namespaceMenu(profile, ns))}
                      >
                        <span className="tree-label">
                          <span className="twisty"><Chevron open={nsOpen} /></span>
                          <SchemaIcon />
                          {ns}
                        </span>
                      </div>

                      {nsOpen && renderCategories(profile, ns, nsKey, level + 1)}
                    </div>
                  );
                })
    );
  };

  // Publica a ordem visual montada neste render para o effect de roving/reconcílio.
  // (Mesma referência preenchida durante a avaliação do JSX abaixo.)
  navOrderRef.current = navOrder;

  return (
    <div className="explorer">
      <div className="explorer-header">
        <span>{t("conn.section")}</span>
        <span className="explorer-header-actions">
          <button
            className={`icon-btn ${searchOpen ? "on" : ""}`}
            title={t("explorer.search")}
            aria-label={t("explorer.search")}
            onClick={() => {
              setSearchFocus(true);
              setSearchOpen((v) => {
                if (v) setQuery("");
                return !v;
              });
            }}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="7" cy="7" r="4.3" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.3 10.3 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
          {!ENGINES.mcp.hidden && (
            <button
              className="icon-btn"
              title={t("explorer.mcpCatalog")}
              onClick={props.onBrowseCatalog}
            >
              <CatalogIcon />
            </button>
          )}
          {props.onOpenAgentActivity && (
            <button
              className="icon-btn"
              title={t("tab.agents")}
              aria-label={t("tab.agents")}
              onClick={() => props.onOpenAgentActivity?.()}
            >
              <AgentIcon size={17} />
            </button>
          )}
          <button className="icon-btn" title={t("explorer.newConnection")} aria-label={t("explorer.newConnection")} onClick={props.onAddProfile}>
            +
          </button>
        </span>
      </div>
      {searchOpen && (
        <div className="explorer-search">
          <input
            autoFocus={searchFocus}
            value={query}
            placeholder={t("explorer.searchPlaceholder")}
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("");
                setSearchOpen(false);
              }
            }}
          />
          {query && (
            <button className="icon-btn" title={t("explorer.clearSearch")} aria-label={t("explorer.clearSearch")} onClick={() => setQuery("")}>
              <CloseIcon />
            </button>
          )}
        </div>
      )}
      <div
        className="explorer-tree"
        ref={treeRef}
        role="tree"
        onKeyDown={onTreeKeyDown}
        onContextMenu={(e) =>
          props.showMenu(e, [
            { label: t("explorer.menu.newFolder"), onClick: () => props.onCreateFolder() },
            { label: t("explorer.menu.registerServer"), onClick: () => props.onAddProfile() },
          ])
        }
      >
        {props.profiles.length === 0 && (
          <div className="explorer-empty">
            {t("explorer.empty")}
          </div>
        )}
        {buildTreeItems().map((item) => {
          if (item.kind === "folder") {
            const folder = item.folder;
            const folderCollapsed = collapsedFolders.has(folder);
            return (
              <div
                key={`folder:${folder}`}
                className={`folder-header${(connDrag || folderDrag) && dropFolder === folder ? " drop-into" : ""}${folderDrag === folder ? " dragging" : ""}`}
                data-folder-target={folder}
                style={{ paddingLeft: 6 + item.depth * 14 }}
                onMouseDown={(e) => onFolderMouseDown(e, folder)}
                onClick={() =>
                  setCollapsedFolders((prev) => {
                    const next = new Set(prev);
                    next.has(folder) ? next.delete(folder) : next.add(folder);
                    return next;
                  })
                }
                onContextMenu={(e) => props.showMenu(e, folderMenu(folder))}
              >
                <span className="twisty"><Chevron open={!(folderCollapsed)} /></span>
                <FolderIcon open={!folderCollapsed} />
                {folder.split("/").pop()}
              </div>
            );
          }
          const profile = item.profile;
          const folder = item.folder;
          const connected = Boolean(props.explorerSessions[profile.id]);
          const isOpen = expanded.has(profile.id) || (!!q && profHasHit(profile));
          return (
            <div
              key={`${profile.id}-body`}
              className={folder ? "folder-child" : undefined}
              style={folder ? { marginLeft: 11 + (item.depth - 1) * 14 } : undefined}
            >
              <div
                {...regNode(
                  { key: profile.id, level: 1, expandable: true, expanded: isOpen },
                  { toggle: () => void expandProfile(profile) },
                )}
                data-conn-id={profile.id}
                data-conn-folder={folder ?? ""}
                onMouseDown={(e) => {
                  setFocusedKey(profile.id);
                  onConnMouseDown(e, profile.id);
                }}
                className={`tree-node profile-node${connDrag === profile.id ? " dragging" : ""}${
                  profile.environment === "production"
                    ? " env-prod"
                    : profile.environment === "staging"
                      ? " env-staging"
                      : ""
                }${profile.color ? " has-color" : ""}`}
                style={
                  // Cor só quando é SINAL: cor personalizada da conexão. Sem cor
                  // custom a linha fica neutra (o ícone do engine já identifica);
                  // prod/staging têm seu próprio sinal (ponto vermelho/laranja).
                  (profile.color ? { "--conn-color": profile.color } : {}) as CSSProperties
                }
                onContextMenu={(e) => props.showMenu(e, profileMenu(profile))}
              >
                <span
                  className="tree-label"
                  onClick={() => void expandProfile(profile)}
                >
                  <span className="twisty"><Chevron open={isOpen} /></span>
                  <span className={`engine-wrap ${connected ? "on" : ""}`}>
                    <EngineIcon driver={profile.driver} />
                    <span className={`engine-status ${connected ? "on" : ""}`} />
                  </span>
                  {profile.name}
                  {connEndpoint(profile) && <span className="conn-endpoint">{connEndpoint(profile)}</span>}
                  {profile.readOnly && (
                    <span className="ro-lock" title={t("explorer.readOnly")}>
                      <LockIcon />
                    </span>
                  )}
                </span>
                <span className="node-actions">
                  <button
                    className="icon-btn"
                    title={t(connected ? "explorer.menu.disconnect" : "explorer.menu.connect")}
                    onClick={() => {
                      if (connected) {
                        props.onDisconnect(profile.id);
                        dropProfileState(profile.id);
                      } else {
                        void connectProfile(profile);
                      }
                    }}
                  >
                    {connected ? <PowerIcon size={12} /> : <PlugIcon />}
                  </button>
                  <button
                    className="icon-btn"
                    title={t("palette.cmd.newTab")}
                    onClick={() => props.onNewTab(profile)}
                  >
                    <NewTabIcon />
                  </button>
                  <button
                    className="icon-btn"
                    title={t("palette.cmd.monitor")}
                    onClick={() => props.onOpenMonitor(profile)}
                  >
                    <ActivityIcon />
                  </button>
                  {/* Deletar fica só no menu do botão-direito ("Remover conexão")
                      para não apagar por acidente com um clique na linha. */}
                </span>
              </div>
              {loading.has(profile.id) && <div className="tree-loading">{t("common.loading")}</div>}
              {errors[profile.id] && <TreeError error={errors[profile.id]} onOpen={props.onConnError} />}

              {/* PG sem banco fixo: nó "Databases" agrupando os
                  bancos do cluster. Duplo clique / botão-direito no banco abre
                  uma consulta mirando-o. */}
              {isOpen && showsDatabases(profile) && connected && (() => {
                const dbFolderKey = `${profile.id}#databases`;
                const dbList = databases[profile.id] ?? [];
                const dbFolderOpen =
                  expanded.has(dbFolderKey) || (!!q && dbList.some((db) => hit(db)));
                return (
                  <div className="tree-indent">
                    <div
                      {...regNode(
                        { key: dbFolderKey, level: 2, expandable: true, expanded: dbFolderOpen },
                        { toggle: () => toggle(dbFolderKey) },
                      )}
                      className="tree-node"
                      onClick={() => toggle(dbFolderKey)}
                    >
                      <span className="tree-label">
                        <span className="twisty"><Chevron open={dbFolderOpen} /></span>
                        <SchemaIcon />
                        Databases
                        <span className="col-type">({dbList.length})</span>
                      </span>
                    </div>
                    {dbFolderOpen &&
                      dbList
                        .filter((db) => !q || hit(db))
                        .map((db) => {
                          const dbp = deriveDbProfile(profile, db);
                          const dbOpen = expanded.has(dbp.id);
                          return (
                            <div key={dbp.id} className="tree-indent">
                        <div
                          {...regNode(
                            { key: dbp.id, level: 3, expandable: true, expanded: dbOpen },
                            {
                              toggle: () => void connectDbProfile(profile, db),
                              activate: () => props.onNewQueryForDb(profile, db),
                            },
                          )}
                          className="tree-node"
                          title={t("explorer.hint.database")}
                          onClick={() => void connectDbProfile(profile, db)}
                          onDoubleClick={() => props.onNewQueryForDb(profile, db)}
                          onContextMenu={(e) =>
                            props.showMenu(e, [
                              {
                                label: t("explorer.menu.newQueryInDb"),
                                onClick: () => props.onNewQueryForDb(profile, db),
                              },
                              {
                                label: t("common.refresh"),
                                onClick: () => {
                                  dropCachesWithPrefix(`${dbp.id}/`);
                                  setNamespaces((prev) => {
                                    const next = { ...prev };
                                    delete next[dbp.id];
                                    return next;
                                  });
                                },
                              },
                            ])
                          }
                        >
                          <span className="tree-label">
                            <span className="twisty"><Chevron open={dbOpen} /></span>
                            <SchemaIcon />
                            {db}
                          </span>
                        </div>
                              {loading.has(dbp.id) && <div className="tree-loading">{t("common.loading")}</div>}
                              {errors[dbp.id] && <TreeError error={errors[dbp.id]} onOpen={props.onConnError} />}
                              {dbOpen && schemaTree(dbp, 4)}
                            </div>
                          );
                        })}
                  </div>
                );
              })()}

              {isOpen && !showsDatabases(profile) && (() => {
                // MySQL/Doris: os schemas SÃO os databases → agrupa sob um nó
                // "Databases" (consistente com PG/SQL Server), sem perfil derivado.
                const grouped = profile.driver === "mysql" || profile.driver === "doris";
                if (!grouped) return schemaTree(profile, 2);
                const dbFolderKey = `${profile.id}#databases`;
                const nsList = (namespaces[profile.id] ?? []).filter((ns) => nsShow(profile, ns));
                const open =
                  expanded.has(dbFolderKey) ||
                  (!!q && nsList.some((ns) => hit(ns) || nsHasHit(profile, ns)));
                return (
                  <div className="tree-indent">
                    <div
                      {...regNode(
                        { key: dbFolderKey, level: 2, expandable: true, expanded: open },
                        { toggle: () => toggle(dbFolderKey) },
                      )}
                      className="tree-node"
                      onClick={() => toggle(dbFolderKey)}
                    >
                      <span className="tree-label">
                        <span className="twisty"><Chevron open={open} /></span>
                        <SchemaIcon />
                        Databases
                        <span className="col-type">({nsList.length})</span>
                      </span>
                    </div>
                    {open && schemaTree(profile, 3)}
                  </div>
                );
              })()}

              {/* Kafka: nó "ACLs" (principals/SASL), não usuários SQL. */}
              {isOpen && connected && profile.driver === "kafka" && (
                <div className="tree-indent">
                  <div
                    {...regNode(
                      {
                        key: `${profile.id}#security`,
                        level: 2,
                        expandable: true,
                        expanded: expanded.has(`${profile.id}#security`),
                      },
                      { toggle: () => void expandAcls(profile) },
                    )}
                    className="tree-node"
                    onClick={() => void expandAcls(profile)}
                    onContextMenu={(e) => props.showMenu(e, aclNodeMenu(profile))}
                  >
                    <span className="tree-label">
                      <span className="twisty">
                        <Chevron open={expanded.has(`${profile.id}#security`)} />
                      </span>
                      <ShieldIcon />
                      ACLs
                      {acls[profile.id] && (
                        <span className="col-type">({acls[profile.id].length})</span>
                      )}
                    </span>
                  </div>
                  {loading.has(`${profile.id}#security`) && (
                    <div className="tree-loading">{t("common.loading")}</div>
                  )}
                  {errors[`${profile.id}#security`] && (
                    <TreeError error={errors[`${profile.id}#security`]} onOpen={props.onConnError} />
                  )}
                  {expanded.has(`${profile.id}#security`) &&
                    (acls[profile.id]?.length ?? 0) === 0 &&
                    !loading.has(`${profile.id}#security`) &&
                    !errors[`${profile.id}#security`] && (
                      <div className="tree-loading">{t("explorer.noAcls")}</div>
                    )}
                  {expanded.has(`${profile.id}#security`) &&
                    (acls[profile.id] ?? []).map((acl, i) => (
                      <div key={`${acl.principal}-${acl.operation}-${acl.resourceName}-${i}`} className="tree-indent">
                        <div
                          {...regNode(
                            {
                              key: `${profile.id}#security/${acl.principal}-${acl.operation}-${acl.resourceName}-${i}`,
                              level: 3,
                              expandable: false,
                              expanded: false,
                            },
                            {},
                          )}
                          className="tree-node leaf"
                          title={t("explorer.hint.acl")}
                          onContextMenu={(e) => props.showMenu(e, aclLeafMenu(profile, acl))}
                        >
                          <span className="tree-label">
                            <UserIcon />
                            {aclLabel(acl)}
                            <span className="col-type">{aclDetail(acl)}</span>
                          </span>
                        </div>
                      </div>
                    ))}
                </div>
              )}

              {isOpen && connected && profile.driver !== "sqlite" && profile.driver !== "kafka" && profile.driver !== "mcp" && profile.driver !== "redis" && profile.driver !== "dynamodb" && (
                <div className="tree-indent">
                  <div
                    {...regNode(
                      {
                        key: `${profile.id}#security`,
                        level: 2,
                        expandable: true,
                        expanded: expanded.has(`${profile.id}#security`),
                      },
                      { toggle: () => void expandSecurity(profile) },
                    )}
                    className="tree-node"
                    onClick={() => void expandSecurity(profile)}
                    onContextMenu={(e) =>
                      props.showMenu(e, [
                        {
                          label: t("explorer.menu.newUser"),
                          onClick: () =>
                            props.onOpenSqlTab(profile, newUserTemplate(profile.driver)),
                        },
                        {
                          label: t("common.refresh"),
                          onClick: () =>
                            setUsers((prev) => {
                              const next = { ...prev };
                              delete next[profile.id];
                              return next;
                            }),
                        },
                      ])
                    }
                  >
                    <span className="tree-label">
                      <span className="twisty">
                        <Chevron open={expanded.has(`${profile.id}#security`)} />
                      </span>
                      <ShieldIcon />
                      {t("explorer.node.security")}
                      {users[profile.id] && (
                        <span className="col-type">({users[profile.id].length})</span>
                      )}
                    </span>
                  </div>
                  {loading.has(`${profile.id}#security`) && (
                    <div className="tree-loading">{t("common.loading")}</div>
                  )}
                  {errors[`${profile.id}#security`] && (
                    <TreeError error={errors[`${profile.id}#security`]} onOpen={props.onConnError} />
                  )}
                  {expanded.has(`${profile.id}#security`) &&
                    (users[profile.id] ?? []).map((user) => (
                      <div key={`${user.name}@${user.host ?? ""}`} className="tree-indent">
                        <div
                          {...regNode(
                            {
                              key: `${profile.id}#security/${user.name}@${user.host ?? ""}`,
                              level: 3,
                              expandable: false,
                              expanded: false,
                            },
                            { activate: () => props.onOpenSqlTab(profile, grantsSql(profile.driver, user)) },
                          )}
                          className="tree-node leaf"
                          title={t("explorer.hint.user")}
                          onContextMenu={(e) => props.showMenu(e, userMenu(profile, user))}
                          onDoubleClick={() =>
                            props.onOpenSqlTab(profile, grantsSql(profile.driver, user))
                          }
                        >
                          <span className="tree-label">
                            <UserIcon />
                            {user.name}
                            <span className="col-type">{user.detail}</span>
                          </span>
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {inspected && (
        <div className={`oe-meta ${metaCollapsed ? "collapsed" : ""}`}>
          <div className="oe-meta-head">
            <button
              className="oe-meta-min"
              title={t(metaCollapsed ? "explorer.meta.expand" : "explorer.meta.collapse")}
              aria-expanded={!metaCollapsed}
              onClick={() => setMetaCollapsed((v) => !v)}
            >
              <Chevron open={!(metaCollapsed)} />
            </button>
            <span className="oe-meta-title" title={`${inspected.ns}.${inspected.table}`}>
              {inspected.display}
            </span>
            <span className="oe-meta-count">
              {inspectLoading && inspected.columns.length === 0
                ? "…"
                : inspected.columns.length > 0
                  ? `${inspected.columns.length} col`
                  : ""}
            </span>
            {inspected.canSelect && (
              <button
                className="oe-meta-open"
                title={t("explorer.meta.openDataHint")}
                onClick={() => {
                  const p = props.profiles.find((pr) => pr.id === inspected.profileId);
                  if (p) props.onOpenTable(p, inspected.ns, inspected.table);
                }}
              >
                {t("explorer.meta.openData")}
              </button>
            )}
            <button className="oe-meta-close" title={t("explorer.meta.close")} aria-label={t("explorer.meta.close")} onClick={() => setInspected(null)}>
              <CloseIcon />
            </button>
          </div>
          {!metaCollapsed && (
            <div className="oe-meta-body">
              {inspectLoading &&
              inspected.columns.length === 0 &&
              inspected.props.length === 0 &&
              inspected.definition === "" ? (
                <div className="oe-meta-empty">{t("common.loading")}</div>
              ) : (
                <>
                  {inspected.props.length > 0 && (
                    <div className="oe-sec">
                      <button
                        className="oe-sec-head"
                        aria-expanded={propsOpen}
                        onClick={() => setPropsOpen((v) => !v)}
                      >
                        <span className="oe-sec-tw"><Chevron open={propsOpen} /></span>
                        {t("explorer.meta.properties")}
                      </button>
                      {propsOpen && (
                        <div className="oe-props">
                          {inspected.props.map((p) => (
                            <div key={p.label} className="oe-prop">
                              <span className="oe-prop-k">{p.label}</span>
                              <span className="oe-prop-v" title={p.value}>
                                {p.value}
                              </span>
                            </div>
                          ))}
                          {COUNTABLE.has(inspected.driver) && (
                            <div className="oe-prop">
                              <span className="oe-prop-k">{t("explorer.meta.exactRows")}</span>
                              <span className="oe-prop-v">
                                {exactCount !== null ? (
                                  fmtNumber(exactCount)
                                ) : (
                                  <button
                                    className="oe-count-btn"
                                    disabled={countingRows}
                                    onClick={() => void runCount()}
                                  >
                                    {t(countingRows ? "explorer.meta.counting" : "explorer.meta.count")}
                                  </button>
                                )}
                              </span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  <div className="oe-sec">
                    <button
                      className="oe-sec-head"
                      aria-expanded={colsOpen}
                      onClick={() => setColsOpen((v) => !v)}
                    >
                      <span className="oe-sec-tw"><Chevron open={colsOpen} /></span>
                      {t("explorer.folder.columns")}
                      <span className="oe-sec-count">{inspected.columns.length}</span>
                    </button>
                    {colsOpen &&
                      (inspected.columns.length === 0 ? (
                        <div className="oe-meta-empty">{t("explorer.meta.noColumns")}</div>
                      ) : (
                        <table className="oe-meta-table">
                          <thead>
                            <tr>
                              <th aria-label={t("explorer.meta.pk")}></th>
                              <th>{t("explorer.meta.column")}</th>
                              <th>{t("explorer.meta.type")}</th>
                              <th title="Not Null">NN</th>
                            </tr>
                          </thead>
                          <tbody>
                            {inspected.columns.map((c) => {
                              const fk = inspected.fks.find(
                                (e) => e.column.toLowerCase() === c.name.toLowerCase(),
                              );
                              return (
                                <tr key={c.name} className={inspected.pk.includes(c.name) ? "is-pk" : ""}>
                                  <td className="oe-meta-pk">{inspected.pk.includes(c.name) ? <KeyLineIcon /> : ""}</td>
                                  <td className="oe-meta-col">
                                    {c.name}
                                    {fk && (
                                      <span
                                        className="oe-meta-fk"
                                        title={`FK → ${fk.refTable}.${fk.refColumn}`}
                                      >
                                        <LinkIcon />
                                      </span>
                                    )}
                                  </td>
                                  <td className="oe-meta-type">{c.dataType}</td>
                                  <td className="oe-meta-null">{c.nullable ? "" : "✓"}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      ))}
                  </div>
                  {inspected.fks.length > 0 && (
                    <div className="oe-sec">
                      <button
                        className="oe-sec-head"
                        aria-expanded={fksOpen}
                        onClick={() => setFksOpen((v) => !v)}
                      >
                        <span className="oe-sec-tw"><Chevron open={fksOpen} /></span>
                        {t("explorer.meta.fks")}
                        <span className="oe-sec-count">{inspected.fks.length}</span>
                      </button>
                      {fksOpen && (
                        <div className="oe-props">
                          {inspected.fks.map((e, i) => (
                            <div key={`${e.column}-${i}`} className="oe-fk">
                              <span className="oe-fk-col">{e.column}</span>
                              <span className="oe-fk-arrow">→</span>
                              <span className="oe-fk-ref" title={`${e.refTable}.${e.refColumn}`}>
                                {e.refTable}.{e.refColumn}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {inspected.definition && (
                    <div className="oe-sec">
                      <button
                        className="oe-sec-head"
                        aria-expanded={defOpen}
                        onClick={() => setDefOpen((v) => !v)}
                      >
                        <span className="oe-sec-tw"><Chevron open={defOpen} /></span>
                        {t("explorer.meta.definition")}
                      </button>
                      {defOpen && <pre className="oe-def">{inspected.definition}</pre>}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
