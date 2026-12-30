import type { DriverKind } from "./types";
import { t } from "./i18n";

/** Bloco de um Doc (caderno): texto (markdown) ou SQL. */
export interface DocCell {
  id: string;
  kind: "md" | "sql" | "chart";
  text: string;
  chart?: { label: number; value: number; type: "bar" | "line" | "pie" };
  /** Notebook cross-engine: conexão PRÓPRIA do bloco (persistida). Ausente =
   *  herda a conexão do caderno. Permite um doc consultar Postgres num bloco e
   *  Redis/Kafka no seguinte, com a escolha sobrevivendo ao salvar/reabrir. */
  profileId?: string;
  /** Biblioteca em pasta: nome da conexão do bloco (`conn=<nome>`) que NÃO
   *  existe nesta máquina. Com ele presente o bloco não roda até escolher uma. */
  connName?: string;
}

export interface QueryVersion {
  sql: string;
  /** Docs: os blocos daquela versão (consultas normais deixam vazio). */
  cells?: DocCell[];
  savedAt: number;
}

export interface SavedQuery {
  id: string;
  name: string;
  /** "query" = SQL avulso · "doc" = caderno de blocos. Padrão "query". */
  kind?: "query" | "doc";
  /** Ícone do Doc (emoji). */
  emoji?: string;
  driver?: DriverKind;
  createdAt: number;
  updatedAt: number;
  /** Pasta onde a consulta vive; `null` = raiz da biblioteca. */
  folderId: string | null;
  tags: string[];
  description?: string;
  starred: boolean;
  /** Docs: últimos valores dos parâmetros (:nome) preenchidos, para o runbook
   *  reabrir reproduzível. São entradas, não conteúdo versionado. */
  params?: Record<string, string>;
  /** Versões, mais recente primeiro (versions[0] é a atual). */
  versions: QueryVersion[];
  /** Biblioteca em pasta: o arquivo tem marcadores de conflito do Git; o app
   *  não grava nele até o conflito ser resolvido por fora. */
  conflict?: boolean;
  /** Biblioteca em pasta: conexão padrão do caderno/consulta, pelo NOME. */
  conn?: string;
}

/** Pasta da biblioteca (aninhável via parentId). */
export interface QueryFolder {
  id: string;
  name: string;
  parentId: string | null;
  color?: string;
  createdAt: number;
}

const KEY = "beltran.savedQueries";
const FOLDERS_KEY = "beltran.queryFolders";

/** SQL atual (versão mais recente) de uma consulta salva. */
export function currentSql(q: SavedQuery): string {
  return q.versions[0]?.sql ?? "";
}

/** Blocos atuais (versão mais recente) de um Doc. */
export function currentCells(q: SavedQuery): DocCell[] {
  return q.versions[0]?.cells ?? [];
}

export function isDoc(q: SavedQuery): boolean {
  return q.kind === "doc";
}

interface LegacySavedQuery {
  id: string;
  name: string;
  kind?: "query" | "doc";
  emoji?: string;
  sql?: string;
  driver?: DriverKind;
  createdAt: number;
  updatedAt?: number;
  folderId?: string | null;
  tags?: string[];
  description?: string;
  starred?: boolean;
  params?: Record<string, string>;
  versions?: QueryVersion[];
}

/** Migra entradas antigas (sql avulso / sem pasta-tags-estrela) para o formato atual. */
function normalize(raw: LegacySavedQuery): SavedQuery {
  const versions =
    Array.isArray(raw.versions) && raw.versions.length > 0
      ? raw.versions
      : [{ sql: raw.sql ?? "", savedAt: raw.createdAt }];
  return {
    id: raw.id,
    name: raw.name,
    kind: raw.kind ?? "query",
    emoji: raw.emoji,
    driver: raw.driver,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt ?? versions[0]?.savedAt ?? raw.createdAt,
    folderId: raw.folderId ?? null,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    description: raw.description,
    starred: raw.starred ?? false,
    params: raw.params,
    versions,
  };
}

export function loadSavedQueries(): SavedQuery[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.map(normalize) : [];
  } catch {
    return [];
  }
}

function persist(list: SavedQuery[]): SavedQuery[] {
  localStorage.setItem(KEY, JSON.stringify(list));
  return list;
}

const patch = (id: string, fn: (q: SavedQuery) => SavedQuery): SavedQuery[] =>
  persist(loadSavedQueries().map((q) => (q.id === id ? fn(q) : q)));

/**
 * Salva a consulta. Se já existir uma com o mesmo nome, adiciona uma NOVA
 * VERSÃO (a não ser que o SQL seja idêntico ao topo). Caso contrário cria uma
 * nova consulta salva. `folderId` só se aplica à criação. Retorna a lista.
 */
export function saveQuery(
  name: string,
  sql: string,
  driver?: DriverKind,
  folderId: string | null = null,
): SavedQuery[] {
  const trimmed = name.trim();
  const now = Date.now();
  const list = loadSavedQueries();
  const existing = list.find((q) => q.name.toLowerCase() === trimmed.toLowerCase());
  if (existing) {
    if (currentSql(existing) === sql) return list; // sem mudança → não versiona
    existing.versions = [{ sql, savedAt: now }, ...existing.versions];
    existing.updatedAt = now;
    if (driver) existing.driver = driver;
    return persist([existing, ...list.filter((q) => q.id !== existing.id)]);
  }
  return persist([
    {
      id: crypto.randomUUID(),
      name: trimmed,
      driver,
      createdAt: now,
      updatedAt: now,
      folderId,
      tags: [],
      starred: false,
      versions: [{ sql, savedAt: now }],
    },
    ...list,
  ]);
}

/** Cria um Doc (caderno) novo com um id dado. Diferente de saveQuery, não casa
 *  por nome — Docs são criados explicitamente e versionados por id. */
export function createDoc(
  id: string,
  name: string,
  cells: DocCell[],
  driver?: DriverKind,
  folderId: string | null = null,
  emoji = "📓",
): SavedQuery[] {
  const now = Date.now();
  return persist([
    {
      id,
      name: name.trim() || t("lib.untitled"),
      kind: "doc",
      emoji,
      driver,
      createdAt: now,
      updatedAt: now,
      folderId,
      tags: [],
      starred: false,
      versions: [{ sql: "", cells, savedAt: now }],
    },
    ...loadSavedQueries(),
  ]);
}

/** Salva uma nova versão de um Doc (só se os blocos mudaram). */
export function updateDoc(id: string, cells: DocCell[]): SavedQuery[] {
  return patch(id, (q) => {
    if (JSON.stringify(q.versions[0]?.cells ?? []) === JSON.stringify(cells)) return q;
    return { ...q, updatedAt: Date.now(), versions: [{ sql: "", cells, savedAt: Date.now() }, ...q.versions] };
  });
}

export function setEmoji(id: string, emoji: string): SavedQuery[] {
  return patch(id, (q) => ({ ...q, emoji, updatedAt: Date.now() }));
}

/** Salva os valores dos parâmetros do Doc (entradas do runbook). Não versiona nem
 *  bumpa updatedAt: são inputs, não conteúdo. */
export function setDocParams(id: string, params: Record<string, string>): SavedQuery[] {
  return patch(id, (q) => ({ ...q, params }));
}

export function removeSavedQuery(id: string): SavedQuery[] {
  return persist(loadSavedQueries().filter((q) => q.id !== id));
}

export function renameSavedQuery(id: string, name: string): SavedQuery[] {
  return patch(id, (q) => ({ ...q, name: name.trim(), updatedAt: Date.now() }));
}

/** Restaura uma versão antiga como a atual (adiciona no topo, sem perder histórico). */
export function restoreVersion(id: string, versionIndex: number): SavedQuery[] {
  return patch(id, (q) => {
    const v = q.versions[versionIndex];
    if (!v) return q;
    return {
      ...q,
      updatedAt: Date.now(),
      versions: [{ sql: v.sql, cells: v.cells, savedAt: Date.now() }, ...q.versions],
    };
  });
}

export function moveQuery(id: string, folderId: string | null): SavedQuery[] {
  return patch(id, (q) => ({ ...q, folderId, updatedAt: Date.now() }));
}

/**
 * Reordena a lista movendo `draggedId` para logo ANTES de `targetId`. A ordem
 * manual da biblioteca é a própria ordem do array persistido.
 */
export function reorderQuery(draggedId: string, targetId: string): SavedQuery[] {
  if (draggedId === targetId) return loadSavedQueries();
  const list = loadSavedQueries();
  const from = list.findIndex((q) => q.id === draggedId);
  if (from < 0) return list;
  const [moved] = list.splice(from, 1);
  const to = list.findIndex((q) => q.id === targetId);
  if (to < 0) return persist([...list, moved]); // alvo sumiu → vai pro fim
  list.splice(to, 0, moved);
  return persist(list);
}

export function setQueryTags(id: string, tags: string[]): SavedQuery[] {
  const clean = [...new Set(tags.map((t) => t.trim()).filter(Boolean))];
  return patch(id, (q) => ({ ...q, tags: clean, updatedAt: Date.now() }));
}

export function toggleStar(id: string): SavedQuery[] {
  return patch(id, (q) => ({ ...q, starred: !q.starred, updatedAt: Date.now() }));
}

export function setDescription(id: string, description: string): SavedQuery[] {
  const d = description.trim();
  return patch(id, (q) => ({ ...q, description: d || undefined, updatedAt: Date.now() }));
}

export function duplicateQuery(id: string): SavedQuery[] {
  const list = loadSavedQueries();
  const src = list.find((q) => q.id === id);
  if (!src) return list;
  const now = Date.now();
  const copy: SavedQuery = {
    ...src,
    id: crypto.randomUUID(),
    name: t("lib.copyOf", { name: src.name }),
    createdAt: now,
    updatedAt: now,
    starred: false,
    versions: [...src.versions],
  };
  return persist([copy, ...list]);
}

/** Todas as tags distintas em uso, ordenadas. */
export function allTags(list: SavedQuery[]): string[] {
  return [...new Set(list.flatMap((q) => q.tags))].sort((a, b) => a.localeCompare(b));
}

/* ---------------- pastas ---------------- */

export function loadFolders(): QueryFolder[] {
  try {
    const list = JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function persistFolders(list: QueryFolder[]): QueryFolder[] {
  localStorage.setItem(FOLDERS_KEY, JSON.stringify(list));
  return list;
}

export function createFolder(name: string, parentId: string | null = null): QueryFolder[] {
  return persistFolders([
    ...loadFolders(),
    { id: crypto.randomUUID(), name: name.trim() || t("library.newFolder"), parentId, createdAt: Date.now() },
  ]);
}

export function renameFolder(id: string, name: string): QueryFolder[] {
  return persistFolders(
    loadFolders().map((f) => (f.id === id ? { ...f, name: name.trim() || f.name } : f)),
  );
}

export function setFolderColor(id: string, color: string | undefined): QueryFolder[] {
  return persistFolders(loadFolders().map((f) => (f.id === id ? { ...f, color } : f)));
}

/**
 * Remove a pasta; subpastas e consultas dela sobem para o pai (ou raiz).
 * Retorna a nova lista de pastas — a realocação das consultas é feita à parte.
 */
export function removeFolder(id: string): QueryFolder[] {
  const folders = loadFolders();
  const target = folders.find((f) => f.id === id);
  const parent = target?.parentId ?? null;
  const next = folders
    .filter((f) => f.id !== id)
    .map((f) => (f.parentId === id ? { ...f, parentId: parent } : f));
  // consultas que apontavam para a pasta sobem para o pai
  persist(loadSavedQueries().map((q) => (q.folderId === id ? { ...q, folderId: parent } : q)));
  return persistFolders(next);
}
