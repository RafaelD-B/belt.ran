import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

import { useDocFiles } from "./useDocFiles";
import { cellsSignature } from "../libraryfs";
import { setLang } from "../i18n";
import type { DocCell } from "../savedqueries";
import type { QueryTab } from "../types";

const tab = (over: Partial<QueryTab>): QueryTab =>
  ({
    id: "t1",
    kind: "notebook",
    title: "Doc",
    profileId: "p1",
    sessionId: null,
    sql: "",
    executing: false,
    outcome: null,
    error: null,
    activeResultSet: 0,
    maxRows: 1000,
    runSeq: 0,
    source: null,
    plan: null,
    stream: null,
    color: null,
    groupId: null,
    autocommit: true,
    txnActive: false,
    docId: "d1",
    docName: "Doc",
    cells: [{ id: "c", kind: "sql", text: "SELECT minha" }],
    docBase: cellsSignature([{ kind: "sql", text: "SELECT 1" }]),
    ...over,
  }) as QueryTab;

function setup(t: QueryTab, disk: DocCell[] | null) {
  const library = {
    queries: [],
    loaded: false,
    saveDoc: vi.fn(async () => true),
    updateDocCells: vi.fn(async () => true),
    updateDocParams: vi.fn(),
    readDiskCells: vi.fn(async () => disk),
  };
  let resolveChoice: (v: "primary" | "secondary" | null) => void = () => {};
  const askChoice = vi.fn(() => new Promise<"primary" | "secondary" | null>((r) => (resolveChoice = r)));
  const patchTab = vi.fn();
  const note = vi.fn();
  const { result } = renderHook(() =>
    useDocFiles({
      tabs: [t],
      activeTabId: t.id,
      profiles: [{ id: "p1", name: "loja", driver: "postgres" } as never],
      library: library as never,
      patchTab,
      newTab: vi.fn(async () => "t2"),
      askText: vi.fn(),
      askChoice,
      note,
    }),
  );
  return { result, library, askChoice, patchTab, note, choose: (v: "primary" | "secondary" | null) => resolveChoice(v) };
}

afterEach(cleanup);
beforeEach(() => setLang("pt"));

describe("useDocFiles — salvar contra o disco", () => {
  it("salvar com divergência pergunta antes de gravar", async () => {
    const s = setup(tab({}), [{ id: "x", kind: "sql", text: "SELECT 2" }]);
    let saving: Promise<void> = Promise.resolve();
    await act(async () => {
      saving = s.result.current.saveActiveDoc();
      await Promise.resolve();
    });
    expect(s.askChoice).toHaveBeenCalledWith("O arquivo mudou na pasta", expect.any(String), {
      primary: "Manter a minha",
      secondary: "Carregar a do disco",
    });
    // pergunta aberta: nada gravado ainda
    expect(s.library.updateDocCells).not.toHaveBeenCalled();
    await act(async () => {
      s.choose("primary");
      await saving;
    });
    expect(s.library.updateDocCells).toHaveBeenCalledWith("d1", [{ id: "c", kind: "sql", text: "SELECT minha" }]);

    // «Carregar a do disco»: troca as células e não grava
    const s2 = setup(tab({}), [{ id: "x", kind: "sql", text: "SELECT 2" }]);
    let saving2: Promise<void> = Promise.resolve();
    await act(async () => {
      saving2 = s2.result.current.saveActiveDoc();
      await Promise.resolve();
    });
    await act(async () => {
      s2.choose("secondary");
      await saving2;
    });
    expect(s2.library.updateDocCells).not.toHaveBeenCalled();
    const calls = s2.patchTab.mock.calls;
    const patch = calls[calls.length - 1][1] as Partial<QueryTab>;
    expect(patch.cells?.map((c) => c.text)).toEqual(["SELECT 2"]);
    expect(patch.docBase).toBe(cellsSignature([{ kind: "sql", text: "SELECT 2" }]));
  });

  it("salvar rascunho removido recria o arquivo", async () => {
    const s = setup(tab({ docRemoved: true }), null);
    await act(() => s.result.current.saveActiveDoc());
    expect(s.askChoice).not.toHaveBeenCalled();
    expect(s.library.saveDoc).toHaveBeenCalledWith("d1", "Doc", [{ id: "c", kind: "sql", text: "SELECT minha" }], "postgres", null, "📓");
    expect(s.patchTab).toHaveBeenCalledWith("t1", expect.objectContaining({ docRemoved: false }));
  });

  it("caderno em conflito não é gravado", async () => {
    const s = setup(tab({ docConflict: true }), [{ id: "x", kind: "sql", text: "SELECT 1" }]);
    await act(() => s.result.current.saveActiveDoc());
    expect(s.library.updateDocCells).not.toHaveBeenCalled();
    expect(s.library.saveDoc).not.toHaveBeenCalled();
    expect(s.note).toHaveBeenCalledWith("Conflito no Git: resolva no arquivo", 5000);
  });
});

describe("useDocFiles — abas acompanham a pasta relida", () => {
  const item = (text: string) => ({
    id: "d1", name: "Doc", kind: "doc" as const, createdAt: 1, updatedAt: 1, folderId: null,
    tags: [], starred: false, versions: [{ sql: "", cells: [{ id: "c", kind: "sql" as const, text }], savedAt: 1 }],
  });
  const run = (t: QueryTab, queries: unknown[]) => {
    const patchTab = vi.fn();
    renderHook(() =>
      useDocFiles({
        tabs: [t],
        activeTabId: t.id,
        profiles: [],
        library: { queries, loaded: true, saveDoc: vi.fn(), updateDocCells: vi.fn(), updateDocParams: vi.fn(), readDiskCells: vi.fn() } as never,
        patchTab,
        newTab: vi.fn(),
        askText: vi.fn(),
        askChoice: vi.fn(),
        note: vi.fn(),
      }),
    );
    return patchTab;
  };

  it("arquivo apagado marca a aba aberta como rascunho", () => {
    const patchTab = run(tab({}), []);
    expect(patchTab).toHaveBeenCalledWith("t1", { docRemoved: true });
  });

  it("aba sem edição recarrega o arquivo alterado por fora", () => {
    const clean = tab({ cells: [{ id: "c", kind: "sql", text: "SELECT 1" }] });
    const patchTab = run(clean, [item("SELECT 2")]);
    const patch = patchTab.mock.calls[0][1] as Partial<QueryTab>;
    expect(patch.cells?.map((c) => c.text)).toEqual(["SELECT 2"]);
    expect(patch.docBase).toBe(cellsSignature([{ kind: "sql", text: "SELECT 2" }]));
  });
});
