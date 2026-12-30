import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  allTags,
  createDoc,
  createFolder,
  currentCells,
  currentSql,
  duplicateQuery,
  loadFolders,
  loadSavedQueries,
  moveQuery,
  removeFolder,
  removeSavedQuery,
  renameFolder,
  renameSavedQuery,
  reorderQuery,
  restoreVersion,
  saveQuery,
  setDescription,
  setDocParams,
  setQueryTags,
  toggleStar,
  updateDoc,
} from "./savedqueries";
import { setLang } from "./i18n";

// Frases conferidas em pt-BR.
beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));

beforeEach(() => localStorage.clear());

const firstId = () => loadSavedQueries()[0].id;

describe("saveQuery (versionamento — regressão do bug de salvar)", () => {
  it("salva e persiste", () => {
    saveQuery("q1", "SELECT 1");
    const list = loadSavedQueries();
    expect(list).toHaveLength(1);
    expect(currentSql(list[0])).toBe("SELECT 1");
    expect(list[0].versions).toHaveLength(1);
  });

  it("mesmo nome + SQL diferente cria nova versão", () => {
    saveQuery("q1", "SELECT 1");
    const list = saveQuery("q1", "SELECT 2");
    expect(list).toHaveLength(1);
    expect(list[0].versions).toHaveLength(2);
    expect(currentSql(list[0])).toBe("SELECT 2");
  });

  it("mesmo nome + mesmo SQL não versiona", () => {
    saveQuery("q1", "SELECT 1");
    const list = saveQuery("q1", "SELECT 1");
    expect(list[0].versions).toHaveLength(1);
  });

  it("nomes diferentes = entradas diferentes", () => {
    saveQuery("a", "SELECT 1");
    saveQuery("b", "SELECT 2");
    expect(loadSavedQueries()).toHaveLength(2);
  });
});

describe("restore / rename / remove", () => {
  it("restaura uma versão antiga como atual", () => {
    saveQuery("q", "V1");
    saveQuery("q", "V2");
    const id = loadSavedQueries()[0].id;
    const list = restoreVersion(id, 1); // índice 1 = V1
    expect(currentSql(list[0])).toBe("V1");
    expect(list[0].versions.length).toBe(3);
  });

  it("renomeia e remove", () => {
    saveQuery("q", "V1");
    const id = loadSavedQueries()[0].id;
    expect(renameSavedQuery(id, "novo")[0].name).toBe("novo");
    expect(removeSavedQuery(id)).toHaveLength(0);
  });
});

describe("migração de formato antigo", () => {
  it("entrada legada com campo sql avulso vira versionada", () => {
    localStorage.setItem(
      "beltran.savedQueries",
      JSON.stringify([{ id: "x", name: "old", sql: "SELECT 9", createdAt: 1 }]),
    );
    const list = loadSavedQueries();
    expect(list[0].versions).toHaveLength(1);
    expect(currentSql(list[0])).toBe("SELECT 9");
  });

  it("entrada legada recebe defaults de biblioteca (pasta/tags/estrela)", () => {
    localStorage.setItem(
      "beltran.savedQueries",
      JSON.stringify([{ id: "x", name: "old", sql: "SELECT 9", createdAt: 1 }]),
    );
    const q = loadSavedQueries()[0];
    expect(q.folderId).toBeNull();
    expect(q.tags).toEqual([]);
    expect(q.starred).toBe(false);
    expect(q.updatedAt).toBe(1);
  });
});

describe("biblioteca: tags, favoritos, descrição, duplicar", () => {
  it("define e normaliza tags (trim + dedup)", () => {
    saveQuery("q", "SELECT 1");
    const list = setQueryTags(firstId(), [" rel ", "rel", "prod", ""]);
    expect(list[0].tags).toEqual(["rel", "prod"]);
    expect(allTags(list)).toEqual(["prod", "rel"]);
  });

  it("alterna favorito", () => {
    saveQuery("q", "SELECT 1");
    expect(toggleStar(firstId())[0].starred).toBe(true);
    expect(toggleStar(firstId())[0].starred).toBe(false);
  });

  it("define descrição e limpa quando vazia", () => {
    saveQuery("q", "SELECT 1");
    expect(setDescription(firstId(), "  relatório  ")[0].description).toBe("relatório");
    expect(setDescription(firstId(), "   ")[0].description).toBeUndefined();
  });

  it("duplica com novo id e sufixo", () => {
    saveQuery("q", "SELECT 1");
    const list = duplicateQuery(firstId());
    expect(list).toHaveLength(2);
    expect(list[0].name).toBe("q (cópia)");
    expect(list[0].id).not.toBe(list[1].id);
  });
});

describe("biblioteca: ordem manual (reorder)", () => {
  const names = () => loadSavedQueries().map((q) => q.name);

  it("move a consulta arrastada para antes do alvo", () => {
    // saveQuery faz prepend → ordem inicial: c, b, a
    saveQuery("a", "1");
    saveQuery("b", "2");
    saveQuery("c", "3");
    const list = loadSavedQueries();
    const c = list.find((q) => q.name === "c")!.id;
    const a = list.find((q) => q.name === "a")!.id;
    reorderQuery(c, a); // c vai para antes de a
    expect(names()).toEqual(["b", "c", "a"]);
  });

  it("reordenar para si mesmo não muda nada", () => {
    saveQuery("a", "1");
    saveQuery("b", "2");
    const a = loadSavedQueries().find((q) => q.name === "a")!.id;
    reorderQuery(a, a);
    expect(names()).toEqual(["b", "a"]);
  });
});

describe("Doc cross-engine: conexão por bloco persiste (F5)", () => {
  it("salva e recarrega o profileId de cada bloco", () => {
    createDoc("d1", "Runbook", [
      { id: "c1", kind: "sql", text: "SELECT 1", profileId: "pg-prod" },
      { id: "c2", kind: "sql", text: "GET user:1", profileId: "redis-cache" },
      { id: "c3", kind: "sql", text: "SELECT 2" }, // sem conexão própria: herda
    ]);
    const cells = currentCells(loadSavedQueries()[0]);
    expect(cells[0].profileId).toBe("pg-prod");
    expect(cells[1].profileId).toBe("redis-cache");
    expect(cells[2].profileId).toBeUndefined();
  });

  it("updateDoc preserva o profileId dos blocos", () => {
    createDoc("d1", "Runbook", [{ id: "c1", kind: "sql", text: "SELECT 1" }]);
    updateDoc("d1", [
      { id: "c1", kind: "sql", text: "SELECT 1", profileId: "pg-prod" },
      { id: "c2", kind: "sql", text: "SCAN 0", profileId: "redis-cache" },
    ]);
    const cells = currentCells(loadSavedQueries()[0]);
    expect(cells.map((c) => c.profileId)).toEqual(["pg-prod", "redis-cache"]);
  });

  it("valores dos parâmetros persistem e recarregam (F6.2)", () => {
    createDoc("d1", "Runbook", [{ id: "c1", kind: "sql", text: "WHERE id = :id" }]);
    setDocParams("d1", { id: "42", regiao: "sul" });
    expect(loadSavedQueries()[0].params).toEqual({ id: "42", regiao: "sul" });
  });
});

describe("biblioteca: pastas", () => {
  it("cria, renomeia e move consulta para pasta", () => {
    saveQuery("q", "SELECT 1");
    const folders = createFolder("Relatórios");
    const fid = folders[0].id;
    expect(renameFolder(fid, "Relatórios 2025")[0].name).toBe("Relatórios 2025");
    const list = moveQuery(firstId(), fid);
    expect(list[0].folderId).toBe(fid);
  });

  it("remover pasta sobe consultas e subpastas para o pai", () => {
    createFolder("pai");
    const pai = loadFolders()[0].id;
    createFolder("filha", pai);
    const filha = loadFolders().find((f) => f.name === "filha")!.id;
    saveQuery("q", "SELECT 1");
    moveQuery(firstId(), filha);
    removeFolder(filha); // filha some; consulta sobe para "pai"
    expect(loadFolders().some((f) => f.id === filha)).toBe(false);
    expect(loadSavedQueries()[0].folderId).toBe(pai);
  });
});
