import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";
import { ObjectExplorer } from "./ObjectExplorer";
import type { ConnectionProfile } from "../types";

// happy-dom não implementa scrollIntoView — stub para observar as chamadas.
beforeAll(() => {
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView ?? function () {};
});

afterEach(cleanup);

const profile = (id: string, name: string): ConnectionProfile => ({
  id,
  name,
  driver: "postgres",
  host: "localhost",
  port: 5432,
  user: "u",
  password: "",
  database: "loja", // com database: não entra no ramo "Databases" (fica simples)
  tls: "disable",
});

const renderExplorer = (over: Partial<Parameters<typeof ObjectExplorer>[0]> = {}) => {
  const noop = () => {};
  const props: Parameters<typeof ObjectExplorer>[0] = {
    profiles: [profile("p1", "Alpha"), profile("p2", "Beta")],
    explorerSessions: {},
    onConnect: vi.fn().mockResolvedValue(undefined),
    onNewTab: noop,
    onNewQueryForDb: noop,
    onOpenTable: noop,
    onOpenDefinition: noop,
    onOpenMonitor: noop,
    onOpenCount: noop,
    onOpenSqlTab: noop,
    onManagePerms: noop,
    onBackup: noop,
    onImportCsv: noop,
    onErDiagram: noop,
    onDesignTable: noop,
    onAlterTable: noop,
    onGenerateData: noop,
    onDataDiff: noop,
    onOpenSqlFile: noop,
    onDisconnect: noop,
    onEditProfile: noop,
    onSetColor: noop,
    onSetFolder: noop,
    onNewFolder: noop,
    connFolders: [],
    onCreateFolder: noop,
    onRenameFolder: noop,
    onDeleteFolder: noop,
    onNewSubfolder: noop,
    onMoveFolder: noop,
    onAddProfile: noop,
    onBrowseCatalog: noop,
    onProfileColumn: noop,
    onDeleteProfile: noop,
    showMenu: noop,
    ...over,
  };
  return render(<ObjectExplorer {...props} />);
};

const nodes = (c: HTMLElement) =>
  Array.from(c.querySelectorAll<HTMLElement>('[role="treeitem"]'));
const tree = (c: HTMLElement) => c.querySelector<HTMLElement>('.explorer-tree')!;

describe("ObjectExplorer teclado — semântica ARIA", () => {
  it("container role=tree; nós são treeitem com aria-level e aria-expanded", () => {
    const { container } = renderExplorer();
    expect(tree(container).getAttribute("role")).toBe("tree");
    const ns = nodes(container);
    expect(ns.length).toBe(2);
    for (const n of ns) {
      expect(n.getAttribute("aria-level")).toBe("1");
      // perfis colapsados são expansíveis → aria-expanded="false"
      expect(n.getAttribute("aria-expanded")).toBe("false");
      expect(n.getAttribute("data-node-key")).toBeTruthy();
    }
  });
});

describe("ObjectExplorer teclado — um único tabIndex 0", () => {
  it("exatamente um treeitem tabbable (o primeiro, sem foco definido)", () => {
    const { container } = renderExplorer();
    const zeros = nodes(container).filter((n) => n.getAttribute("tabindex") === "0");
    expect(zeros.length).toBe(1);
    expect(zeros[0].getAttribute("data-node-key")).toBe("p1");
  });
});

describe("ObjectExplorer teclado — preventDefault", () => {
  it("tecla de navegação é prevenida; tecla comum não", () => {
    const { container } = renderExplorer();
    const el = tree(container);
    // fireEvent retorna false quando preventDefault foi chamado.
    expect(fireEvent.keyDown(el, { key: "ArrowDown" })).toBe(false);
    expect(fireEvent.keyDown(el, { key: "x" })).toBe(true);
  });
});

describe("ObjectExplorer teclado — Enter ativa o nó", () => {
  it("Enter num perfil colapsado dispara o toggle (conecta/expande)", () => {
    const onConnect = vi.fn().mockResolvedValue(undefined);
    const { container } = renderExplorer({ onConnect });
    fireEvent.keyDown(tree(container), { key: "Enter" });
    expect(onConnect).toHaveBeenCalledTimes(1);
  });
});

describe("ObjectExplorer teclado — clique define o foco", () => {
  it("mousedown num nó o torna o tabbable", () => {
    const { container } = renderExplorer();
    const second = nodes(container).find((n) => n.getAttribute("data-node-key") === "p2")!;
    fireEvent.mouseDown(second);
    const zeros = nodes(container).filter((n) => n.getAttribute("tabindex") === "0");
    expect(zeros.map((n) => n.getAttribute("data-node-key"))).toEqual(["p2"]);
  });
});

describe("ObjectExplorer teclado — lazy-load mantém o foco no pai", () => {
  it("ArrowRight num perfil não carregado dispara o load e o foco fica no perfil", () => {
    const onConnect = vi.fn().mockResolvedValue(undefined);
    const { container } = renderExplorer({ onConnect });
    fireEvent.keyDown(tree(container), { key: "ArrowRight" });
    expect(onConnect).toHaveBeenCalledTimes(1);
    const zeros = nodes(container).filter((n) => n.getAttribute("tabindex") === "0");
    expect(zeros.map((n) => n.getAttribute("data-node-key"))).toEqual(["p1"]);
  });
});

describe("ObjectExplorer teclado — scrollIntoView", () => {
  it("mover o foco rola o nó para dentro com block:nearest", () => {
    const spy = vi.spyOn(Element.prototype, "scrollIntoView");
    const { container } = renderExplorer();
    fireEvent.keyDown(tree(container), { key: "ArrowDown" });
    expect(spy).toHaveBeenCalledWith({ block: "nearest" });
    spy.mockRestore();
  });
});
