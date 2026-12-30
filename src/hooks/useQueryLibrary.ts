import { useCallback, useEffect, useRef, useState } from "react";
import type { ConnectionProfile, DriverKind } from "../types";
import { loadFolders, loadSavedQueries } from "../savedqueries";
import type { DocCell, QueryFolder, SavedQuery } from "../savedqueries";
import { buildLibrary, cellsSignature, connNameFor, joinRel, type LibraryFile } from "../libraryfs";
import { loadLocal } from "../librarylocal";
import { absPath, tauriLibraryFs, type LibraryFs, type LibrarySettings } from "../libraryio";
import { defaultLibraryDb, memoryLibraryDb, type LibraryDb } from "../librarydb";
import { t } from "../i18n";

/** Pasta da biblioteca antiga (ausente = `<Documents>/belt.ran`) — só para importar. */
export const ROOT_KEY = "beltran.library.root";
/** A importação para o banco já rodou (pasta + localStorage antigo). */
export const DB_IMPORTED_KEY = "beltran.library.dbImported";
const OLD_QUERIES_KEY = "beltran.savedQueries";
const OLD_FOLDERS_KEY = "beltran.queryFolders";

type Profiles = Pick<ConnectionProfile, "id" | "name">[];

/** Lê a biblioteca em pasta antiga (subpastas + .md/.sql); null se a pasta não existe. */
async function readFolderLibrary(fs: LibraryFs, profiles: Profiles): Promise<{ queries: SavedQuery[]; folders: QueryFolder[] } | null> {
  let base = localStorage.getItem(ROOT_KEY);
  try {
    base ??= absPath(await fs.documentDir(), "belt.ran");
    const dirs: string[] = [];
    const files: LibraryFile[] = [];
    const walk = async (rel: string | null) => {
      for (const e of await fs.listDir(absPath(base!, rel))) {
        const child = joinRel(rel, e.name);
        if (e.is_dir) {
          dirs.push(child);
          await walk(child);
        } else if (/\.(md|sql)$/i.test(e.name)) {
          files.push({ relPath: child, content: await fs.readText(absPath(base!, child)) });
        }
      }
    };
    await walk(null);
    const view = buildLibrary(files, dirs, loadLocal(), profiles, Date.now());
    return { queries: view.queries.map(({ conflict: _c, ...q }) => q), folders: view.folders };
  } catch {
    return null; // sem pasta (ou sem permissão): nada a importar
  }
}

/** Cópia para gravar: sem o que é só de tela; blocos levam o NOME da conexão (é o que o agente usa). */
function forDb(q: SavedQuery, profiles: Profiles): SavedQuery {
  const { conflict: _c, ...rest } = q;
  if (rest.kind !== "doc") return rest;
  return {
    ...rest,
    versions: rest.versions.map((v) => ({
      ...v,
      cells: v.cells?.map((c) => {
        const connLabel = connNameFor(c.profileId, c.connName, profiles);
        return connLabel ? ({ ...c, connLabel } as DocCell) : c;
      }),
    })),
  };
}

/** Tira o `connLabel` (só existe no banco) dos blocos lidos. */
function fromDb(q: SavedQuery): SavedQuery {
  if (q.kind !== "doc") return q;
  return {
    ...q,
    versions: q.versions.map((v) => ({
      ...v,
      cells: v.cells?.map((c) => {
        const { connLabel: _l, ...cell } = c as DocCell & { connLabel?: string };
        return cell;
      }),
    })),
  };
}

const MAX_VERSIONS = 50;
/** Importação da biblioteca antiga em andamento (compartilhada entre montagens). */
let importing: Promise<number> | null = null;

/**
 * Biblioteca de consultas salvas — mora no banco interno do app (`beltran.db`), junto do
 * histórico; o servidor MCP dos agentes lê do mesmo banco. Na primeira abertura, o que estava na
 * biblioteca em pasta (e no localStorage, de versões ainda mais antigas) é importado; a pasta fica
 * intacta como cópia. Fonte única — o App consome daqui.
 */
export function useQueryLibrary(
  profiles: ConnectionProfile[] = [],
  fs: LibraryFs = tauriLibraryFs,
  database?: LibraryDb,
) {
  const [queries, setQueries] = useState<SavedQuery[]>([]);
  const [folders, setFolders] = useState<QueryFolder[]>([]);
  const [agentDocs, setAgentDocsState] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Consultas importadas da pasta antiga nesta execução (0 = nenhuma). */
  const [migrated, setMigrated] = useState(0);

  const dbRef = useRef<LibraryDb>(null as unknown as LibraryDb);
  if (!dbRef.current) dbRef.current = database ?? defaultLibraryDb();
  const queriesRef = useRef(queries);
  queriesRef.current = queries;
  const foldersRef = useRef(folders);
  foldersRef.current = folders;
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;

  /** Erro de gravação vira aviso na tela (o estado em memória fica). */
  const run = useCallback(async (fn: (db: LibraryDb) => Promise<unknown>) => {
    try {
      await fn(dbRef.current);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  }, []);

  /** Lê o banco; erro de verdade (banco ocupado, disco) tenta de novo e depois sobe. */
  const reload = useCallback(async () => {
    let snap: Awaited<ReturnType<LibraryDb["load"]>> | null = null;
    for (let attempt = 0; ; attempt++) {
      try {
        snap = await dbRef.current.load();
        break;
      } catch (e) {
        if (attempt >= 2) {
          setError(e instanceof Error ? e.message : String(e));
          throw e;
        }
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      }
    }
    if (!snap || !Array.isArray(snap.queries)) {
      // backend sem os comandos do banco (navegador/QA, que responde null): segue em memória
      dbRef.current = memoryLibraryDb();
      snap = await dbRef.current.load();
    }
    setQueries(snap.queries.map(fromDb));
    setFolders(snap.folders);
    setAgentDocsState(snap.agentDocs);
    setLoaded(true);
  }, []);

  /** Uma vez só: biblioteca em pasta + localStorage antigo → banco. */
  const importLegacy = useCallback(async () => {
    if (localStorage.getItem(DB_IMPORTED_KEY) === "1") return 0;
    const fromFolder = await readFolderLibrary(fs, profilesRef.current);
    const oldQueries = loadSavedQueries();
    const oldFolders = loadFolders();
    const n = await dbRef.current.importAll(
      [...(fromFolder?.folders ?? []), ...oldFolders],
      [...(fromFolder?.queries ?? []), ...oldQueries].map((q) => forDb(q, profilesRef.current)),
    );
    try {
      const raw = await fs.loadSettings();
      if (raw && (JSON.parse(raw) as Partial<LibrarySettings>).agentDocs) await dbRef.current.setAgentDocs(true);
    } catch {
      /* sem library.json antigo */
    }
    for (const k of [OLD_QUERIES_KEY, OLD_FOLDERS_KEY]) {
      const raw = localStorage.getItem(k);
      if (raw !== null) {
        localStorage.setItem(`${k}.bak`, raw);
        localStorage.removeItem(k);
      }
    }
    localStorage.setItem(DB_IMPORTED_KEY, "1");
    return n;
  }, [fs]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        await reload();
      } catch {
        return; // sem banco: não importa nada (a importação fica para a próxima abertura)
      }
      try {
        // uma importação por vez, mesmo com o efeito rodando duas vezes (StrictMode)
        importing ??= importLegacy().finally(() => (importing = null));
        const n = await importing;
        if (alive) {
          if (n > 0) setMigrated(n);
          await reload();
        }
      } catch (e) {
        if (alive) setError(String(e));
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ------------------------------------------------------------- escrita --

  const find = (id: string) => queriesRef.current.find((q) => q.id === id);

  /** Troca (ou acrescenta) o item na tela e grava. */
  const put = (q: SavedQuery) => {
    const next = { ...q, versions: q.versions.slice(0, MAX_VERSIONS) };
    setQueries((prev) => (prev.some((x) => x.id === q.id) ? prev.map((x) => (x.id === q.id ? next : x)) : [...prev, next]));
    queriesRef.current = queriesRef.current.some((x) => x.id === q.id)
      ? queriesRef.current.map((x) => (x.id === q.id ? next : x))
      : [...queriesRef.current, next];
    return run((db) => db.upsert(forDb(next, profilesRef.current)));
  };

  /** Altera um item existente (e marca a hora da mudança). */
  const patch = (id: string, fn: (q: SavedQuery) => SavedQuery) => {
    const q = find(id);
    return q ? put({ ...fn(q), updatedAt: Date.now() }) : Promise.resolve(false);
  };

  const save = useCallback(
    (name: string, sql: string, driver?: DriverKind, folderId: string | null = null) => {
      const trimmed = name.trim() || t("lib.untitled");
      const now = Date.now();
      const existing = queriesRef.current.find((q) => q.kind !== "doc" && q.name === trimmed);
      if (existing) {
        if (existing.versions[0]?.sql.trim() === sql.trim()) return Promise.resolve(true);
        return patch(existing.id, (q) => ({ ...q, versions: [{ sql, savedAt: now }, ...q.versions] }));
      }
      return put({
        id: crypto.randomUUID(),
        name: trimmed,
        kind: "query",
        driver,
        createdAt: now,
        updatedAt: now,
        folderId,
        tags: [],
        starred: false,
        versions: [{ sql, savedAt: now }],
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  // Docs (cadernos): criar com id próprio e versionar por id.
  const saveDoc = useCallback(
    (id: string, name: string, cells: DocCell[], driver?: DriverKind, folderId: string | null = null, emoji = "📓") => {
      const now = Date.now();
      return put({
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
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  const updateDocCells = useCallback(
    (id: string, cells: DocCell[]) => {
      const q = find(id);
      if (!q) return Promise.resolve(false);
      if (cellsSignature(q.versions[0]?.cells ?? []) === cellsSignature(cells)) return Promise.resolve(true);
      return patch(id, (x) => ({ ...x, versions: [{ sql: "", cells, savedAt: Date.now() }, ...x.versions] }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  const updateDocParams = useCallback(
    (id: string, params: Record<string, string>) => void patch(id, (q) => ({ ...q, params })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  const setDocEmoji = useCallback(
    (id: string, emoji: string) => patch(id, (q) => ({ ...q, emoji })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  const rename = useCallback(
    (id: string, name: string) => (name.trim() ? patch(id, (q) => ({ ...q, name: name.trim() })) : Promise.resolve(false)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  const remove = useCallback(
    (id: string) => {
      setQueries((prev) => prev.filter((q) => q.id !== id));
      return run((db) => db.remove(id));
    },
    [run],
  );

  const restore = useCallback(
    (id: string, versionIndex: number) => {
      const v = find(id)?.versions[versionIndex];
      if (!v) return Promise.resolve(false);
      return patch(id, (q) => ({ ...q, versions: [{ ...v, savedAt: Date.now() }, ...q.versions] }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  const move = useCallback(
    (id: string, folderId: string | null) => patch(id, (q) => ({ ...q, folderId })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  /** Ordem manual: arrasta `draggedId` para a posição de `targetId`. */
  const reorder = useCallback(
    (draggedId: string, targetId: string) => {
      const list = [...queriesRef.current];
      const from = list.findIndex((q) => q.id === draggedId);
      const to = list.findIndex((q) => q.id === targetId);
      if (from < 0 || to < 0 || from === to) return;
      const [item] = list.splice(from, 1);
      list.splice(to, 0, item);
      const ordered = list.map((q, i) => ({ ...q, position: i }));
      setQueries(ordered);
      void run((db) => db.reorder(ordered.map((q) => q.id)));
    },
    [run],
  );

  const setTags = useCallback(
    (id: string, tags: string[]) => {
      const seen = new Set<string>();
      const clean = tags
        .map((x) => x.trim())
        .filter((x) => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
      return patch(id, (q) => ({ ...q, tags: clean }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  /** Favoritar não conta como edição (não mexe em `updatedAt`). */
  const star = useCallback(
    (id: string) => {
      const q = find(id);
      if (q) void put({ ...q, starred: !q.starred });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  const describe = useCallback(
    (id: string, text: string) => patch(id, (q) => ({ ...q, description: text.trim() || undefined })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  const duplicate = useCallback(
    (id: string) => {
      const q = find(id);
      if (!q) return Promise.resolve(false);
      const now = Date.now();
      return put({
        ...q,
        id: crypto.randomUUID(),
        name: t("lib.copyOf", { name: q.name }),
        starred: false,
        createdAt: now,
        updatedAt: now,
        versions: q.versions.slice(0, 1).map((v) => ({ ...v, savedAt: now })),
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  const putFolder = (f: QueryFolder) => {
    setFolders((prev) => (prev.some((x) => x.id === f.id) ? prev.map((x) => (x.id === f.id ? f : x)) : [...prev, f]));
    return run((db) => db.upsertFolder(f));
  };

  const addFolder = useCallback(
    (name: string, parentId: string | null = null) =>
      name.trim()
        ? putFolder({ id: crypto.randomUUID(), name: name.trim(), parentId, createdAt: Date.now() })
        : Promise.resolve(false),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  const renameFolder = useCallback(
    (id: string, name: string) => {
      const f = foldersRef.current.find((x) => x.id === id);
      return f && name.trim() ? putFolder({ ...f, name: name.trim() }) : Promise.resolve(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  const colorFolder = useCallback(
    (id: string, color: string | undefined) => {
      const f = foldersRef.current.find((x) => x.id === id);
      if (f) void putFolder({ ...f, color });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run],
  );

  /** Apaga a pasta e as subpastas; as consultas de dentro vão para a raiz (nada se perde). */
  const deleteFolder = useCallback(
    (id: string) => {
      const gone = new Set([id]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const f of foldersRef.current) if (f.parentId && gone.has(f.parentId) && !gone.has(f.id)) (gone.add(f.id), (grew = true));
      }
      setFolders((prev) => prev.filter((f) => !gone.has(f.id)));
      setQueries((prev) => prev.map((q) => (q.folderId && gone.has(q.folderId) ? { ...q, folderId: null } : q)));
      return run((db) => db.deleteFolder(id));
    },
    [run],
  );

  /** Liga/desliga a leitura da biblioteca pelos agentes (`list_docs`/`read_doc`/`run_doc`). */
  const setAgentDocs = useCallback(
    async (on: boolean) => {
      setAgentDocsState(on);
      await run((db) => db.setAgentDocs(on));
    },
    [run],
  );

  /** Blocos atuais do caderno no banco (null = não existe mais). */
  const readDiskCells = useCallback(async (id: string): Promise<DocCell[] | null> => {
    const q = queriesRef.current.find((x) => x.id === id);
    return q ? q.versions[0]?.cells ?? [] : null;
  }, []);

  return {
    queries,
    folders,
    loaded,
    error,
    /** Consultas importadas da biblioteca antiga nesta execução (0 = nenhuma). */
    migrated,
    reload,
    agentDocs,
    setAgentDocs,
    readDiskCells,
    save,
    saveDoc,
    updateDocCells,
    updateDocParams,
    setDocEmoji,
    rename,
    remove,
    restore,
    move,
    reorder,
    setTags,
    star,
    describe,
    duplicate,
    addFolder,
    renameFolder,
    colorFolder,
    deleteFolder,
  };
}

export type QueryLibrary = ReturnType<typeof useQueryLibrary>;
