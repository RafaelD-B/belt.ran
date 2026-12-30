import { describe, expect, it } from "vitest";
import { computeDrop, computeMoveToGroup, computeUngroup, normalizeTabOrder } from "./taborder";
import type { QueryTab } from "./types";

// Factory mínimo: as funções só leem id/pinned/groupId (o resto é preservado).
function tab(id: string, opts: { pinned?: boolean; groupId?: string | null } = {}): QueryTab {
  return { id, pinned: opts.pinned ?? false, groupId: opts.groupId ?? null } as unknown as QueryTab;
}
const ids = (tabs: QueryTab[]) => tabs.map((t) => t.id);

describe("normalizeTabOrder", () => {
  it("fixadas primeiro, grupos contíguos, soltas por fim", () => {
    const tabs = [
      tab("a"),
      tab("b", { groupId: "g1" }),
      tab("c", { pinned: true }),
      tab("d", { groupId: "g1" }),
      tab("e", { groupId: "g2" }),
    ];
    // c fixada; g1 (b,d) contíguo; g2 (e); a solta preservando ordem relativa.
    expect(ids(normalizeTabOrder(tabs))).toEqual(["c", "b", "d", "e", "a"]);
  });
});

describe("computeDrop — matemática do arrastar (off-by-one)", () => {
  const base = () => [tab("a"), tab("b"), tab("c"), tab("d")];

  it("mover para frente: alvo recua 1 (a para o índice 2)", () => {
    expect(ids(computeDrop(base(), "a", 2))).toEqual(["b", "a", "c", "d"]);
  });
  it("mover para trás: alvo direto (d para o índice 1)", () => {
    expect(ids(computeDrop(base(), "d", 1))).toEqual(["a", "d", "b", "c"]);
  });
  it("mover para o fim", () => {
    expect(ids(computeDrop(base(), "a", 4))).toEqual(["b", "c", "d", "a"]);
  });
  it("mover para o começo", () => {
    expect(ids(computeDrop(base(), "d", 0))).toEqual(["d", "a", "b", "c"]);
  });
  it("id inexistente não altera", () => {
    expect(ids(computeDrop(base(), "zzz", 1))).toEqual(["a", "b", "c", "d"]);
  });

  it("cair no MEIO de um grupo entra no grupo; na BORDA fica solta", () => {
    const tabs = [tab("x", { groupId: "g" }), tab("y", { groupId: "g" }), tab("z")];
    // z cai entre x e y (índice 1) → herda o grupo g.
    const inside = computeDrop(tabs, "z", 1);
    expect(inside.find((t) => t.id === "z")!.groupId).toBe("g");
    // z cai depois do grupo (índice 3=fim) → sem grupo.
    const outside = computeDrop(tabs, "z", 3);
    expect(outside.find((t) => t.id === "z")!.groupId).toBeNull();
  });
});

describe("computeMoveToGroup — mantém o grupo contíguo", () => {
  it("insere após a última aba do grupo", () => {
    const tabs = [tab("a", { groupId: "g" }), tab("b"), tab("c", { groupId: "g" }), tab("d")];
    const out = computeMoveToGroup(tabs, "d", "g");
    // d entra em g, logo após a última do grupo (c); normaliza contíguo.
    expect(ids(out)).toEqual(["a", "c", "d", "b"]);
    expect(out.find((t) => t.id === "d")!.groupId).toBe("g");
  });
  it("groupId null tira do grupo e joga pro fim", () => {
    const tabs = [tab("a", { groupId: "g" }), tab("b", { groupId: "g" })];
    const out = computeMoveToGroup(tabs, "a", null);
    expect(out.find((t) => t.id === "a")!.groupId).toBeNull();
    expect(ids(out)).toEqual(["b", "a"]);
  });
  it("id inexistente não altera", () => {
    const tabs = [tab("a"), tab("b")];
    expect(ids(computeMoveToGroup(tabs, "zzz", "g"))).toEqual(["a", "b"]);
  });
});

describe("computeUngroup", () => {
  it("zera o groupId de todas as abas do grupo", () => {
    const tabs = [tab("a", { groupId: "g" }), tab("b"), tab("c", { groupId: "g" })];
    const out = computeUngroup(tabs, "g");
    expect(out.every((t) => t.groupId === null)).toBe(true);
    expect(ids(out)).toEqual(["a", "b", "c"]);
  });
});
