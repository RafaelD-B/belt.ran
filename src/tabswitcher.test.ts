import { describe, it, expect } from "vitest";
import { orderForSwitcher, filterTabs, type SwitcherEntry } from "./tabswitcher";
import type { QueryTab } from "./types";

const tab = (id: string, title: string): QueryTab =>
  ({ id, title, kind: "query", profileId: "p", sessionId: null } as QueryTab);

const entry = (id: string, title: string, conn: string): SwitcherEntry => ({
  tab: tab(id, title),
  conn,
});

describe("orderForSwitcher", () => {
  it("ordena por uso recente com a aba anterior no topo", () => {
    const tabs = [tab("A", "a"), tab("B", "b"), tab("C", "c")];
    // mru: C é a atual, A a anterior, B a mais antiga.
    const ordered = orderForSwitcher(tabs, ["C", "A", "B"]);
    expect(ordered.map((t) => t.id)).toEqual(["A", "C", "B"]);
  });

  it("uma aba só: devolve essa aba, sem lista vazia", () => {
    const only = [tab("X", "x")];
    expect(orderForSwitcher(only, []).map((t) => t.id)).toEqual(["X"]);
    expect(filterTabs([entry("X", "x", "conn")], "")).toHaveLength(1);
  });
});

describe("filterTabs", () => {
  it("filtra por título e conexão (fuzzy)", () => {
    const entries = [
      entry("1", "vendas do mês", "postgres@localhost"),
      entry("2", "usuarios", "loja_prod"), // casa por CONEXÃO
      entry("3", "relatório loja", "analytics"), // casa por TÍTULO
    ];
    const out = filterTabs(entries, "loja").map((e) => e.tab.id);
    expect(out).toContain("2");
    expect(out).toContain("3");
    expect(out).not.toContain("1");
  });
});
