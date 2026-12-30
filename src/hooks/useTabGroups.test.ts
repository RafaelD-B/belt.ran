import { describe, it, expect } from "vitest";
import { normalizeTabOrder } from "./useTabGroups";
import type { QueryTab } from "../types";

/** Cria uma aba mínima só com os campos que a ordenação usa. */
function tab(id: string, opts: { pinned?: boolean; groupId?: string | null } = {}): QueryTab {
  return { id, pinned: opts.pinned, groupId: opts.groupId ?? null } as QueryTab;
}

const ids = (tabs: QueryTab[]) => tabs.map((t) => t.id);

describe("normalizeTabOrder", () => {
  it("fixadas primeiro, depois agrupadas, por fim soltas", () => {
    const tabs = [
      tab("a"),
      tab("b", { groupId: "g1" }),
      tab("c", { pinned: true }),
      tab("d"),
      tab("e", { groupId: "g1" }),
    ];
    expect(ids(normalizeTabOrder(tabs))).toEqual(["c", "b", "e", "a", "d"]);
  });

  it("mantém as abas de um grupo contíguas, na ordem de aparição dos grupos", () => {
    const tabs = [
      tab("a", { groupId: "g2" }),
      tab("b", { groupId: "g1" }),
      tab("c", { groupId: "g2" }),
      tab("d", { groupId: "g1" }),
    ];
    // g2 aparece antes de g1; cada grupo fica contíguo
    expect(ids(normalizeTabOrder(tabs))).toEqual(["a", "c", "b", "d"]);
  });

  it("preserva a ordem relativa dentro de cada faixa", () => {
    const tabs = [tab("x", { pinned: true }), tab("y", { pinned: true }), tab("z")];
    expect(ids(normalizeTabOrder(tabs))).toEqual(["x", "y", "z"]);
  });

  it("sem grupos nem fixadas: ordem intacta", () => {
    const tabs = [tab("1"), tab("2"), tab("3")];
    expect(ids(normalizeTabOrder(tabs))).toEqual(["1", "2", "3"]);
  });
});
