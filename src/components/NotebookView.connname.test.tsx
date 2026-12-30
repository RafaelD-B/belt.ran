import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";

const execute = vi.fn();
vi.mock("../api", () => ({ execute: (...a: unknown[]) => execute(...a) }));

import { NotebookView } from "./NotebookView";
import { setLang } from "../i18n";
import type { QueryTab } from "../types";

afterEach(cleanup);
beforeEach(() => {
  setLang("pt");
  execute.mockReset();
});

const tab = {
  id: "t1",
  kind: "notebook",
  title: "Doc",
  profileId: "p-demo",
  sessionId: "s1",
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
  cells: [{ id: "c1", kind: "sql", text: "SELECT 1", connName: "loja-producao" }],
} as QueryTab;

describe("NotebookView — conexão do arquivo que não existe aqui", () => {
  it("bloco com conexão inexistente avisa e não roda", () => {
    const patchTab = vi.fn();
    const { container, getByText } = render(
      <NotebookView
        tab={tab}
        patchTab={patchTab}
        onReconnect={vi.fn()}
        profiles={[{ id: "p-demo", name: "Demo (local)", driver: "sqlite" } as never]}
        onEnsureCellSession={vi.fn(async () => "s2")}
        onSave={vi.fn()}
        zen={false}
        onToggleZen={vi.fn()}
        library={{ queries: [] } as never}
        onRestoreVersion={vi.fn()}
        onOpenMention={vi.fn()}
        onExport={vi.fn()}
      />,
    );
    expect(getByText("Conexão «loja-producao» não encontrada")).toBeTruthy();
    const select = container.querySelector(".nb-cell-conn-select") as HTMLSelectElement;
    expect(select.value).toBe("__missing__");
    fireEvent.click(container.querySelector(".nb-run") as HTMLButtonElement);
    expect(execute).not.toHaveBeenCalled();
    const patched = patchTab.mock.calls.map((c) => c[1]).find((p) => p.cells);
    expect(patched.cells[0].error).toBe("Conexão «loja-producao» não encontrada");
  });
});

describe("NotebookView — avisos do arquivo do caderno", () => {
  const base = {
    patchTab: vi.fn(),
    onReconnect: vi.fn(),
    profiles: [],
    onEnsureCellSession: vi.fn(async () => null),
    onSave: vi.fn(),
    zen: false,
    onToggleZen: vi.fn(),
    library: { queries: [] } as never,
    onRestoreVersion: vi.fn(),
    onOpenMention: vi.fn(),
    onExport: vi.fn(),
  };

  it("aviso de arquivo removido e de conflito", () => {
    const removed = render(<NotebookView {...base} tab={{ ...tab, cells: [], docRemoved: true }} />);
    expect(removed.container.querySelector(".nb-file-banner")?.textContent).toMatch(/^Arquivo removido da pasta/);
    expect(removed.container.querySelector(".notebook")).toBeTruthy();
    cleanup();
    const conflict = render(<NotebookView {...base} tab={{ ...tab, cells: [], docConflict: true }} />);
    expect(conflict.container.querySelector(".nb-file-banner")?.textContent).toBe("Conflito no Git: resolva no arquivo");
  });
});
