import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  resolveKey,
  tabbableKey,
  nodeAria,
  reconcileFocus,
  type NavNode,
} from "./treenav";

// Árvore de exemplo (ordem visual = ordem do array):
//  p1 (nível 1, expandido)
//    p1/s1 (2, colapsado, expansível)
//    p1/s2 (2, expandido, expansível)
//      p1/s2/tables (3, expandido, expansível)
//        p1/s2/tables/t1 (4, folha)
//  p2 (1, colapsado, expansível)
const tree = (): NavNode[] => [
  { key: "p1", level: 1, expandable: true, expanded: true },
  { key: "p1/s1", level: 2, expandable: true, expanded: false },
  { key: "p1/s2", level: 2, expandable: true, expanded: true },
  { key: "p1/s2/tables", level: 3, expandable: true, expanded: true },
  { key: "p1/s2/tables/t1", level: 4, expandable: false, expanded: false },
  { key: "p2", level: 1, expandable: true, expanded: false },
];

describe("treenav — move foco ↑↓ Home End", () => {
  const t = tree();
  it("ArrowDown/ArrowUp andam nos nós visíveis, sem wrap", () => {
    expect(resolveKey(t, "p1", "ArrowDown")).toEqual({ type: "focus", key: "p1/s1" });
    expect(resolveKey(t, "p1/s1", "ArrowUp")).toEqual({ type: "focus", key: "p1" });
    expect(resolveKey(t, "p1", "ArrowUp")).toEqual({ type: "none" }); // primeiro: para
    expect(resolveKey(t, "p2", "ArrowDown")).toEqual({ type: "none" }); // último: para
  });
  it("Home/End vão ao primeiro/último visível", () => {
    expect(resolveKey(t, "p2", "Home")).toEqual({ type: "focus", key: "p1" });
    expect(resolveKey(t, "p1", "End")).toEqual({ type: "focus", key: "p2" });
  });
  it("sem foco definido, parte do primeiro nó", () => {
    expect(resolveKey(t, null, "ArrowDown")).toEqual({ type: "focus", key: "p1/s1" });
  });
});

describe("treenav — seta direita", () => {
  const t = tree();
  it("colapsado → toggle (expande); expandido → primeiro filho; folha → nada", () => {
    expect(resolveKey(t, "p1/s1", "ArrowRight")).toEqual({ type: "toggle", key: "p1/s1" });
    expect(resolveKey(t, "p1", "ArrowRight")).toEqual({ type: "focus", key: "p1/s1" });
    expect(resolveKey(t, "p1/s2/tables/t1", "ArrowRight")).toEqual({ type: "none" });
  });
});

describe("treenav — seta esquerda", () => {
  const t = tree();
  it("expandido → toggle (colapsa); colapsado/folha → foco no pai", () => {
    expect(resolveKey(t, "p1/s2", "ArrowLeft")).toEqual({ type: "toggle", key: "p1/s2" });
    expect(resolveKey(t, "p1/s1", "ArrowLeft")).toEqual({ type: "focus", key: "p1" });
    expect(resolveKey(t, "p1/s2/tables/t1", "ArrowLeft")).toEqual({
      type: "focus",
      key: "p1/s2/tables",
    });
    expect(resolveKey(t, "p2", "ArrowLeft")).toEqual({ type: "none" }); // raiz colapsada, sem pai
  });
});

describe("treenav — ativação", () => {
  const t = tree();
  it("Enter/Espaço: expansível → toggle; folha → activate", () => {
    expect(resolveKey(t, "p1", "Enter")).toEqual({ type: "toggle", key: "p1" });
    expect(resolveKey(t, "p1", " ")).toEqual({ type: "toggle", key: "p1" });
    expect(resolveKey(t, "p1/s2/tables/t1", "Enter")).toEqual({
      type: "activate",
      key: "p1/s2/tables/t1",
    });
    expect(resolveKey(t, "p1/s2/tables/t1", " ")).toEqual({
      type: "activate",
      key: "p1/s2/tables/t1",
    });
  });
  it("tecla não mapeada → none", () => {
    expect(resolveKey(t, "p1", "a")).toEqual({ type: "none" });
    expect(resolveKey([], null, "ArrowDown")).toEqual({ type: "none" });
  });
});

describe("treenav — tabIndex roving", () => {
  const t = tree();
  it("exatamente um nó tabbable (o focado, ou o primeiro se nenhum/inválido)", () => {
    expect(tabbableKey(t, "p1/s2")).toBe("p1/s2");
    expect(tabbableKey(t, null)).toBe("p1");
    expect(tabbableKey(t, "inexistente")).toBe("p1");
    const tab = tabbableKey(t, "p1/s2");
    const zeros = t.filter((n) => nodeAria(n, tab).tabIndex === 0);
    expect(zeros.map((n) => n.key)).toEqual(["p1/s2"]);
    expect(t.every((n) => nodeAria(n, tab).tabIndex === (n.key === "p1/s2" ? 0 : -1))).toBe(true);
  });
  it("aria-expanded só em expansíveis; aria-level = profundidade", () => {
    const leaf = nodeAria(t[4], null);
    expect("aria-expanded" in leaf).toBe(false);
    expect(leaf["aria-level"]).toBe(4);
    expect(nodeAria(t[1], null)["aria-expanded"]).toBe(false);
    expect(nodeAria(t[0], null)["aria-expanded"]).toBe(true);
    expect(nodeAria(t[0], null).role).toBe("treeitem");
  });
});

describe("treenav — reconcilia foco", () => {
  it("mantém o focado se ainda visível", () => {
    const t = tree();
    expect(reconcileFocus(t, t, "p1/s2")).toBe("p1/s2");
  });
  it("focado sumiu (pai colapsado) → ancestral/irmão visível mais próximo", () => {
    const prev = tree();
    // Colapsa p1/s2 → some tables e t1.
    const next: NavNode[] = [
      { key: "p1", level: 1, expandable: true, expanded: true },
      { key: "p1/s1", level: 2, expandable: true, expanded: false },
      { key: "p1/s2", level: 2, expandable: true, expanded: false },
      { key: "p2", level: 1, expandable: true, expanded: false },
    ];
    expect(reconcileFocus(next, prev, "p1/s2/tables/t1")).toBe("p1/s2");
  });
  it("nada aproveitável → primeiro nó; lista vazia → null", () => {
    const prev = tree();
    const next: NavNode[] = [{ key: "z", level: 1, expandable: false, expanded: false }];
    expect(reconcileFocus(next, prev, "p1/s2/tables/t1")).toBe("z");
    expect(reconcileFocus([], prev, "p1")).toBeNull();
  });
});

describe("treenav — estilo de foco no CSS", () => {
  it("App.css define foco visível do treeitem via token (sem outline:none sem substituto)", () => {
    const css = readFileSync(resolve(process.cwd(), "src/App.css"), "utf8");
    expect(css).toMatch(/\[role="treeitem"\][^{]*:focus/);
    // Usa token de destaque/hover, não hex solto.
    const block = css.slice(css.indexOf('[role="treeitem"]'));
    expect(block).toMatch(/var\(--accent|var\(--bg-hover/);
  });
});
