import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useQueryLibrary, DB_IMPORTED_KEY } from "./useQueryLibrary";
import { memoryLibraryDb, type LibraryDb } from "../librarydb";
import type { FsEntry, LibraryFs } from "../libraryio";
import type { ConnectionProfile } from "../types";
import { setLang } from "../i18n";

/** Sistema de arquivos em memória (caminhos absolutos com "/"). */
class MemFs implements LibraryFs {
  files = new Map<string, string>();
  dirs = new Set<string>();
  trashed: string[] = [];
  writes = 0;
  /** Caminhos onde mkdir/list falham (pasta sem permissão). */
  deny = new Set<string>();
  trashFails = false;

  async documentDir() {
    return "/Users/ana/Documents";
  }
  private parent(p: string) {
    return p.slice(0, p.lastIndexOf("/")) || "/";
  }
  async listDir(path: string): Promise<FsEntry[]> {
    if (this.deny.has(path) || !this.dirs.has(path)) throw new Error(`ENOENT ${path}`);
    const out: FsEntry[] = [];
    for (const d of this.dirs) if (d !== path && this.parent(d) === path) out.push({ name: d.slice(path.length + 1), is_dir: true });
    for (const f of this.files.keys()) if (this.parent(f) === path) out.push({ name: f.slice(path.length + 1), is_dir: false });
    return out.filter((e) => !e.name.startsWith("."));
  }
  async readText(path: string) {
    const c = this.files.get(path);
    if (c === undefined) throw new Error(`ENOENT ${path}`);
    return c;
  }
  async writeText(path: string, content: string) {
    if (!this.dirs.has(this.parent(path))) throw new Error(`ENOENT ${this.parent(path)}`);
    this.writes++;
    this.files.set(path, content);
  }
  async mkdir(path: string) {
    if (this.deny.has(path)) throw new Error(`EACCES ${path}`);
    let p = path;
    while (p && p !== "/") {
      this.dirs.add(p);
      p = this.parent(p);
    }
  }
  async rename(from: string, to: string) {
    if (this.files.has(to) || this.dirs.has(to)) throw new Error("destino já existe");
    await this.mkdir(this.parent(to));
    if (this.files.has(from)) {
      this.files.set(to, this.files.get(from)!);
      this.files.delete(from);
      return;
    }
    for (const d of [...this.dirs]) if (d === from || d.startsWith(`${from}/`)) {
      this.dirs.delete(d);
      this.dirs.add(to + d.slice(from.length));
    }
    for (const [f, c] of [...this.files]) if (f.startsWith(`${from}/`)) {
      this.files.delete(f);
      this.files.set(to + f.slice(from.length), c);
    }
  }
  async trash(path: string) {
    if (this.trashFails) throw new Error("Lixeira indisponível");
    this.trashed.push(path);
    this.files.delete(path);
    for (const d of [...this.dirs]) if (d === path || d.startsWith(`${path}/`)) this.dirs.delete(d);
    for (const f of [...this.files.keys()]) if (f.startsWith(`${path}/`)) this.files.delete(f);
  }
  async reveal() {}
  settings = "";
  async loadSettings() {
    return this.settings;
  }
  async saveSettings(content: string) {
    this.settings = content;
  }
}

const ROOT = "/Users/ana/Documents/belt.ran";
const profiles = [{ id: "p-loja", name: "loja-producao", driver: "postgres" }] as ConnectionProfile[];

/** Banco em memória que conta as gravações. */
function memDb() {
  const db = memoryLibraryDb(null);
  const calls: string[] = [];
  const spy = new Proxy(db, {
    get: (target, key: keyof LibraryDb) => {
      const fn = target[key];
      return (...args: unknown[]) => {
        calls.push(String(key));
        return (fn as (...a: unknown[]) => unknown)(...args);
      };
    },
  }) as LibraryDb;
  return { db: spy, calls };
}

async function mount(fs = new MemFs(), db: LibraryDb = memDb().db) {
  const h = renderHook(() => useQueryLibrary(profiles, fs, db));
  await waitFor(() => expect(h.result.current.loaded).toBe(true));
  return { ...h, fs, db };
}

afterEach(cleanup);
beforeEach(() => {
  localStorage.clear();
  setLang("pt");
});

describe("useQueryLibrary — o banco é a biblioteca", () => {
  it("salvar, renomear, mover, tags e favorito persistem e voltam ao reabrir", async () => {
    const { db } = memDb();
    const { result } = await mount(new MemFs(), db);
    await act(() => result.current.addFolder("Relatórios"));
    const folderId = result.current.folders[0].id;
    await act(() => result.current.save("Top clientes", "select * from clientes", "postgres"));
    const id = result.current.queries[0].id;
    await act(() => result.current.rename(id, "Top 10"));
    await act(() => result.current.move(id, folderId));
    await act(() => result.current.setTags(id, ["vendas", "VENDAS", " agent "]));
    act(() => result.current.star(id));

    cleanup();
    const again = await mount(new MemFs(), db);
    const q = again.result.current.queries[0];
    expect(q).toMatchObject({ name: "Top 10", folderId, tags: ["vendas", "agent"], starred: true, driver: "postgres" });
  });

  it("salvar com o mesmo nome cria versão nova (e igual não grava)", async () => {
    const { db, calls } = memDb();
    const { result } = await mount(new MemFs(), db);
    await act(() => result.current.save("Q", "select 1"));
    await act(() => result.current.save("Q", "select 2"));
    const before = calls.filter((c) => c === "upsert").length;
    await act(() => result.current.save("Q", "select 2 "));
    expect(calls.filter((c) => c === "upsert").length).toBe(before);
    expect(result.current.queries).toHaveLength(1);
    expect(result.current.queries[0].versions.map((v) => v.sql)).toEqual(["select 2", "select 1"]);
    await act(() => result.current.restore(result.current.queries[0].id, 1));
    expect(result.current.queries[0].versions[0].sql).toBe("select 1");
  });

  it("apagar pasta devolve as consultas para a raiz", async () => {
    const { result } = await mount();
    await act(() => result.current.addFolder("A"));
    const a = result.current.folders[0].id;
    await act(() => result.current.addFolder("B", a));
    const b = result.current.folders.find((f) => f.name === "B")!.id;
    await act(() => result.current.save("x", "select 1", undefined, b));
    await act(() => result.current.deleteFolder(a));
    expect(result.current.folders).toEqual([]);
    expect(result.current.queries[0].folderId).toBeNull();
  });

  it("ordem manual persiste", async () => {
    const { db } = memDb();
    const { result } = await mount(new MemFs(), db);
    for (const n of ["a", "b", "c"]) await act(() => result.current.save(n, `select '${n}'`));
    const [a, , c] = result.current.queries;
    act(() => result.current.reorder(c.id, a.id));
    expect(result.current.queries.map((q) => q.name)).toEqual(["c", "a", "b"]);
    cleanup();
    const again = await mount(new MemFs(), db);
    expect(again.result.current.queries.map((q) => q.name)).toEqual(["c", "a", "b"]);
  });

  it("opt-in dos agentes desligado por padrão e persistido", async () => {
    const { db } = memDb();
    const { result } = await mount(new MemFs(), db);
    expect(result.current.agentDocs).toBe(false);
    await act(() => result.current.setAgentDocs(true));
    cleanup();
    expect((await mount(new MemFs(), db)).result.current.agentDocs).toBe(true);
  });

  it("caderno grava o nome da conexão de cada bloco (é o que o agente usa)", async () => {
    const { db } = memDb();
    const { result } = await mount(new MemFs(), db);
    await act(() => result.current.saveDoc("d1", "Recompra", [{ id: "c1", kind: "sql", text: "select 1", profileId: "p-loja" }]));
    const stored = (await db.load()).queries[0].versions[0].cells?.[0] as unknown as Record<string, unknown>;
    expect(stored.connLabel).toBe("loja-producao");
    // na tela o bloco volta sem o rótulo
    cleanup();
    const again = await mount(new MemFs(), db);
    expect(again.result.current.queries[0].versions[0].cells?.[0]).not.toHaveProperty("connLabel");
  });
});

describe("useQueryLibrary — importação da biblioteca antiga", () => {
  const folderLib = () => {
    const fs = new MemFs();
    fs.dirs.add(ROOT);
    fs.dirs.add(`${ROOT}/Relatórios`);
    fs.files.set(`${ROOT}/Relatórios/Top clientes.sql`, "-- belt.ran: id=q1 conn=loja-producao tags=vip\nselect * from clientes\n");
    fs.files.set(`${ROOT}/Recompra.md`, "---\nid: d1\n---\n\n```sql\nselect 1\n```\n");
    fs.settings = JSON.stringify({ root: ROOT, agentDocs: true });
    return fs;
  };

  it("importa a pasta (mesmos ids, pastas e tags) e o opt-in, uma vez só", async () => {
    const { db, calls } = memDb();
    const { result } = await mount(folderLib(), db);
    await waitFor(() => expect(result.current.queries).toHaveLength(2));
    expect(result.current.migrated).toBe(2);
    const q1 = result.current.queries.find((q) => q.id === "q1")!;
    expect(q1).toMatchObject({ name: "Top clientes", tags: ["vip"], conn: "loja-producao", folderId: "Relatórios" });
    expect(result.current.folders.map((f) => f.name)).toEqual(["Relatórios"]);
    expect(result.current.agentDocs).toBe(true);
    expect(localStorage.getItem(DB_IMPORTED_KEY)).toBe("1");
    cleanup();
    const n = calls.filter((c) => c === "importAll").length;
    await mount(folderLib(), db);
    expect(calls.filter((c) => c === "importAll").length).toBe(n);
  });

  it("importa o localStorage ainda mais antigo e guarda backup", async () => {
    localStorage.setItem(
      "beltran.savedQueries",
      JSON.stringify([{ id: "old1", name: "Antiga", sql: "select 42", createdAt: 1 }]),
    );
    const { result } = await mount();
    await waitFor(() => expect(result.current.queries.map((q) => q.id)).toEqual(["old1"]));
    expect(result.current.queries[0].versions[0].sql).toBe("select 42");
    expect(localStorage.getItem("beltran.savedQueries")).toBeNull();
    expect(localStorage.getItem("beltran.savedQueries.bak")).not.toBeNull();
  });

  it("sem pasta antiga: abre vazio, sem erro", async () => {
    const { result } = await mount();
    expect(result.current.queries).toEqual([]);
    expect(result.current.error).toBeNull();
  });
});

describe("useQueryLibrary — banco com erro", () => {
  it("erro passageiro: tenta de novo e abre normalmente", async () => {
    const { db } = memDb();
    let fails = 1;
    const flaky: LibraryDb = { ...db, load: () => (fails-- > 0 ? Promise.reject(new Error("database is locked")) : db.load()) };
    const { result } = await mount(new MemFs(), flaky);
    expect(result.current.error).toBeNull();
  });

  it("erro que persiste: mostra o erro e NÃO marca a importação como feita", async () => {
    const { db, calls } = memDb();
    const broken: LibraryDb = { ...db, load: () => Promise.reject(new Error("disk I/O error")) };
    const h = renderHook(() => useQueryLibrary(profiles, new MemFs(), broken));
    await waitFor(() => expect(h.result.current.error).toBe("disk I/O error"), { timeout: 3000 });
    expect(calls).not.toContain("importAll");
    expect(localStorage.getItem(DB_IMPORTED_KEY)).toBeNull();
  });
});
