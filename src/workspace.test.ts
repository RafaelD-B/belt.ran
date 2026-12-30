import { beforeAll, afterAll, describe, expect, it } from "vitest";
import {
  buildRestoredTab,
  restoreWorkspace,
  workspacePayload,
  migrateWorkspaces,
  createWorkspace,
  renameWorkspace,
  removeWorkspace,
  setCurrent,
  saveIntoCurrent,
  type WorkspacesFile,
} from "./workspace";
import type { QueryTab } from "./types";
import { setLang } from "./i18n";

// Frases conferidas em pt-BR.
beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));

function qtab(over: Partial<QueryTab>): QueryTab {
  return {
    id: "t",
    kind: "query",
    title: "aba",
    profileId: "p1",
    sessionId: "sess",
    sql: "SELECT 1",
    maxRows: 500,
    color: null,
    groupId: null,
    ...over,
  } as QueryTab;
}

describe("buildRestoredTab", () => {
  it("volta DESCONECTADA e com defaults", () => {
    const t = buildRestoredTab({ id: "a", title: "x", profileId: "p1" });
    expect(t.sessionId).toBeNull();
    expect(t.executing).toBe(false);
    expect(t.sql).toBe("");
    expect(t.maxRows).toBe(10_000);
    expect(t.kind).toBe("query");
  });
  it("preserva sql/maxRows/cor/grupo quando salvos", () => {
    const t = buildRestoredTab({ id: "a", title: "x", profileId: "p1", sql: "SELECT 2", maxRows: 50, groupId: "g" });
    expect(t.sql).toBe("SELECT 2");
    expect(t.maxRows).toBe(50);
    expect(t.groupId).toBe("g");
  });
});

describe("workspacePayload — só o essencial, sem estado de conexão", () => {
  it("descarta sessão/execução e abas não-query (monitor)", () => {
    const tabs = [
      qtab({ id: "a", sessionId: "s", executing: true }),
      qtab({ id: "m", kind: "monitor" }),
    ];
    const p = workspacePayload(tabs, "a", []);
    expect(p.tabs).toHaveLength(1);
    expect(p.tabs[0]).toEqual({ id: "a", kind: "query", title: "aba", profileId: "p1", sql: "SELECT 1", maxRows: 500, color: null, groupId: null });
    expect(p.activeTabId).toBe("a");
    // não vaza sessionId/executing
    expect(JSON.stringify(p)).not.toContain("sessionId");
  });

  it("notebook: persiste células (só texto) e restaura desconectado", () => {
    const nb = qtab({
      id: "nb",
      kind: "notebook",
      cells: [
        { id: "c1", kind: "md", text: "# título" },
        { id: "c2", kind: "sql", text: "SELECT 1", outcome: { result_sets: [], elapsed_ms: 1, messages: [], reconnected: false }, executing: true },
      ],
    });
    const p = workspacePayload([nb], "nb", []);
    expect(p.tabs).toHaveLength(1);
    expect(p.tabs[0].kind).toBe("notebook");
    // resultados não são persistidos, só id/kind/text.
    expect(p.tabs[0].cells).toEqual([
      { id: "c1", kind: "md", text: "# título" },
      { id: "c2", kind: "sql", text: "SELECT 1" },
    ]);
    // restaura desconectado, sem outcome nas células.
    const restored = buildRestoredTab(p.tabs[0]);
    expect(restored.kind).toBe("notebook");
    expect(restored.sessionId).toBeNull();
    expect(restored.cells?.[1]).toMatchObject({ id: "c2", kind: "sql", text: "SELECT 1", outcome: null });
  });

  it("preserva a conexão por célula do notebook (híbrido) ao salvar e restaurar", () => {
    const nb = qtab({
      id: "nb",
      kind: "notebook",
      profileId: "pg",
      cells: [
        { id: "c1", kind: "sql", text: "SELECT 1", profileId: "mssql" }, // conexão própria
        { id: "c2", kind: "sql", text: "SELECT 2" }, // herda a do caderno
      ],
    });
    const p = workspacePayload([nb], "nb", []);
    expect(p.tabs[0].cells?.[0]).toMatchObject({ id: "c1", profileId: "mssql" });
    expect("profileId" in (p.tabs[0].cells![1])).toBe(false);
    const restored = buildRestoredTab(p.tabs[0]);
    expect(restored.cells?.[0].profileId).toBe("mssql");
    expect(restored.cells?.[1].profileId).toBeUndefined();
  });

  it("notebook antigo sem conexão por célula restaura herdando, sem erro", () => {
    const restored = buildRestoredTab({
      id: "nb",
      kind: "notebook",
      title: "antigo",
      profileId: "pg",
      cells: [{ id: "c1", kind: "sql", text: "SELECT 1" }], // sem profileId (formato antigo)
    });
    expect(restored.cells?.[0].profileId).toBeUndefined();
    expect(restored.cells?.[0]).toMatchObject({ id: "c1", kind: "sql", text: "SELECT 1" });
  });
});

describe("restoreWorkspace — não restaura estado quebrado", () => {
  const ids = new Set(["p1", "p2"]);

  it("null quando não há abas salvas", () => {
    expect(restoreWorkspace(null, ids)).toBeNull();
    expect(restoreWorkspace({ tabs: [] }, ids)).toBeNull();
  });

  it("descarta abas cujo perfil não existe mais", () => {
    const ws = { tabs: [
      { id: "a", title: "x", profileId: "p1" },
      { id: "b", title: "y", profileId: "sumiu" },
    ], activeTabId: "a" };
    const res = restoreWorkspace(ws, ids)!;
    expect(res.tabs.map((t) => t.id)).toEqual(["a"]);
  });

  it("null quando TODAS as abas são órfãs", () => {
    const ws = { tabs: [{ id: "a", title: "x", profileId: "sumiu" }] };
    expect(restoreWorkspace(ws, ids)).toBeNull();
  });

  it("aba ativa salva ainda válida → mantém; inválida → última", () => {
    const ws1 = { tabs: [{ id: "a", title: "x", profileId: "p1" }, { id: "b", title: "y", profileId: "p2" }], activeTabId: "a" };
    expect(restoreWorkspace(ws1, ids)!.activeTabId).toBe("a");
    const ws2 = { ...ws1, activeTabId: "sumiu" };
    expect(restoreWorkspace(ws2, ids)!.activeTabId).toBe("b"); // última
  });

  it("grupos ausentes viram []", () => {
    const ws = { tabs: [{ id: "a", title: "x", profileId: "p1" }] };
    expect(restoreWorkspace(ws, ids)!.groups).toEqual([]);
  });
});

// ---- Coleção nomeada (v2) + migração ----

const v1 = () => ({
  activeTabId: "a",
  groups: [{ id: "g1", name: "Grupo", color: "#abc" }],
  tabs: [
    { id: "a", title: "T1", profileId: "p1" },
    { id: "b", title: "T2", profileId: "p1" },
  ],
});

describe("migrateWorkspaces — migra v1 para Padrão sem perder abas", () => {
  it("embrulha o WorkspaceFile v1 num único workspace 'Padrão', preservando tudo", () => {
    const out = migrateWorkspaces(v1());
    expect(out.version).toBe(2);
    expect(out.workspaces).toHaveLength(1);
    const ws = out.workspaces[0];
    expect(ws.name).toBe("Padrão");
    expect(out.currentId).toBe(ws.id);
    expect(ws.tabs).toHaveLength(2);
    expect(ws.groups).toHaveLength(1);
    expect(ws.activeTabId).toBe("a");
  });
});

describe("migrateWorkspaces — migração é idempotente em v2", () => {
  it("um valor já v2 volta com os mesmos workspaces e currentId", () => {
    const once = migrateWorkspaces(v1());
    const twice = migrateWorkspaces(once);
    expect(twice.workspaces.map((w) => w.id)).toEqual(once.workspaces.map((w) => w.id));
    expect(twice.currentId).toBe(once.currentId);
    expect(twice.workspaces[0].tabs).toHaveLength(2);
  });
  it("currentId inválido no v2 é corrigido para o primeiro", () => {
    const base = migrateWorkspaces(v1());
    const broken: WorkspacesFile = { ...base, currentId: "nao-existe" };
    expect(migrateWorkspaces(broken).currentId).toBe(base.workspaces[0].id);
  });
});

describe("migrateWorkspaces — sem estado gera um Padrão vazio", () => {
  it("null → exatamente um workspace 'Padrão' com tabs vazias, atual", () => {
    const out = migrateWorkspaces(null);
    expect(out.workspaces).toHaveLength(1);
    expect(out.workspaces[0].name).toBe("Padrão");
    expect(out.workspaces[0].tabs).toEqual([]);
    expect(out.currentId).toBe(out.workspaces[0].id);
  });
});

describe("createWorkspace — criar adiciona e vira o atual", () => {
  it("adiciona um workspace vazio nomeado, vira o current, mantém os anteriores", () => {
    const base = migrateWorkspaces(v1());
    const out = createWorkspace(base, "Projeto X");
    expect(out.workspaces).toHaveLength(2);
    const novo = out.workspaces[1];
    expect(novo.name).toBe("Projeto X");
    expect(novo.tabs).toEqual([]);
    expect(out.currentId).toBe(novo.id);
    // O anterior segue intacto (com suas 2 abas).
    expect(out.workspaces[0].tabs).toHaveLength(2);
  });
});

describe("workspaces — salvar no atual e alternar preservam as abas de cada um", () => {
  it("saveIntoCurrent grava só no atual; setCurrent só troca o current", () => {
    const base = createWorkspace(migrateWorkspaces(v1()), "B"); // atual = B (vazio)
    const wsA = base.workspaces[0].id;
    const wsB = base.workspaces[1].id;
    // Salva 1 aba em B (atual).
    const saved = saveIntoCurrent(base, {
      activeTabId: "z",
      groups: [],
      tabs: [{ id: "z", title: "Zeta", profileId: "p1" }],
    });
    expect(saved.workspaces.find((w) => w.id === wsB)!.tabs).toHaveLength(1);
    // A não foi tocado (ainda com 2 abas).
    expect(saved.workspaces.find((w) => w.id === wsA)!.tabs).toHaveLength(2);
    // Alternar pra A não muda as abas de ninguém.
    const switched = setCurrent(saved, wsA);
    expect(switched.currentId).toBe(wsA);
    expect(switched.workspaces.find((w) => w.id === wsA)!.tabs).toHaveLength(2);
    expect(switched.workspaces.find((w) => w.id === wsB)!.tabs).toHaveLength(1);
  });
});

describe("removeWorkspace — remover o atual reaponta o current", () => {
  it("remove o atual e current vai pra outro; coleção vazia recria Padrão", () => {
    const base = createWorkspace(migrateWorkspaces(v1()), "B"); // atual = B
    const wsA = base.workspaces[0].id;
    const wsB = base.workspaces[1].id;
    const afterRemoveB = removeWorkspace(base, wsB);
    expect(afterRemoveB.workspaces.map((w) => w.id)).toEqual([wsA]);
    expect(afterRemoveB.currentId).toBe(wsA);
    // Remover o último recria um Padrão.
    const empty = removeWorkspace(afterRemoveB, wsA);
    expect(empty.workspaces).toHaveLength(1);
    expect(empty.workspaces[0].name).toBe("Padrão");
    expect(empty.currentId).toBe(empty.workspaces[0].id);
  });
});

describe("renameWorkspace — renomear muda só o nome", () => {
  it("muda name e preserva id/abas", () => {
    const base = migrateWorkspaces(v1());
    const id = base.workspaces[0].id;
    const out = renameWorkspace(base, id, "Migração");
    expect(out.workspaces[0].name).toBe("Migração");
    expect(out.workspaces[0].id).toBe(id);
    expect(out.workspaces[0].tabs).toHaveLength(2);
  });
});
