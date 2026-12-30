import { describe, it, expect } from "vitest";
import { alignedDiff, alignedGrid, charSpans, diffCounts, gridCounts, resultToLines } from "./resultdiff";

describe("alignedGrid", () => {
  const A = [["1", "Alice", "admin"], ["2", "Bob", "user"], ["3", "Carol", "user"]];
  const B = [["1", "Alice", "admin"], ["2", "Bob", "manager"], ["4", "Chad", "user"], ["3", "Carol", "user"]];

  it("marca célula modificada (só a coluna que mudou)", () => {
    const rows = alignedGrid(A, B);
    const mod = rows.find((r) => r.kind === "mod")!;
    expect(mod.lnA).toBe(2);
    expect(mod.lnB).toBe(2);
    expect(mod.changed).toEqual([2]); // só o "role" mudou (user -> manager)
  });

  it("linha adicionada tem filler no A", () => {
    const rows = alignedGrid(A, B);
    const add = rows.find((r) => r.kind === "add")!;
    expect(add.a).toBeNull();
    expect(add.b).toEqual(["4", "Chad", "user"]);
    expect(gridCounts(rows)).toEqual({ add: 1, del: 0, mod: 1 });
  });

  it("iguais quando A === A", () => {
    const rows = alignedGrid(A, A);
    expect(rows.every((r) => r.kind === "eq")).toBe(true);
  });

  it("ignoreWs iguala diferença só de espaço", () => {
    const rows = alignedGrid([["a  b"]], [["a b"]], { ignoreWs: true });
    expect(rows.every((r) => r.kind === "eq")).toBe(true);
  });
});

describe("charSpans", () => {
  it("marca só o trecho que mudou", () => {
    const [a, b] = charSpans("bob@corp.com", "bob@newco.com");
    expect(a.map((s) => s.text).join("")).toBe("bob@corp.com");
    expect(b.map((s) => s.text).join("")).toBe("bob@newco.com");
    // "bob@" e ".com" comuns; o miolo (corp/newco) é marcado como changed
    expect(a[0].changed).toBe(false); // prefixo "bob@" comum
    expect(a.some((s) => s.changed)).toBe(true);
    expect(b.some((s) => s.changed)).toBe(true);
    expect(a[a.length - 1].changed).toBe(false); // sufixo ".com" comum
  });

  it("linha muito longa: marca tudo (guarda de performance)", () => {
    const [a, b] = charSpans("x".repeat(400), "y".repeat(400));
    expect(a).toEqual([{ text: "x".repeat(400), changed: true }]);
    expect(b).toEqual([{ text: "y".repeat(400), changed: true }]);
  });
});

describe("alignedDiff", () => {
  const A = ["id\tnome", "1\tAlice", "2\tBob", "3\tCarol"];
  const B = ["id\tnome", "1\tAlice", "2\tBobby", "4\tChad", "3\tCarol"];

  it("pareia iguais, modificadas, adicionadas", () => {
    const rows = alignedDiff(A, B);
    const kinds = rows.map((r) => r.kind);
    expect(kinds).toContain("eq");
    expect(kinds).toContain("mod"); // Bob -> Bobby
    expect(kinds).toContain("add"); // Chad
    const counts = diffCounts(rows);
    expect(counts.mod).toBe(1);
    expect(counts.add).toBe(1);
    expect(counts.del).toBe(0);
  });

  it("linha modificada preserva os dois números de linha", () => {
    const rows = alignedDiff(A, B);
    const mod = rows.find((r) => r.kind === "mod")!;
    expect(mod.lnA).toBe(3);
    expect(mod.lnB).toBe(3);
  });

  it("removida vira filler no lado B", () => {
    const rows = alignedDiff(["a", "b", "c"], ["a", "c"]);
    const del = rows.find((r) => r.kind === "del")!;
    expect(del.lnA).toBe(2);
    expect(del.lnB).toBeNull();
    expect(del.b).toEqual([]);
  });

  it("ignoreWs trata diferença só de espaços como igual", () => {
    const rows = alignedDiff(["a  b"], ["a b"], { ignoreWs: true });
    expect(rows.every((r) => r.kind === "eq")).toBe(true);
  });

  it("iguais quando A === B", () => {
    const rows = alignedDiff(A, A);
    expect(rows.every((r) => r.kind === "eq")).toBe(true);
    expect(diffCounts(rows)).toEqual({ add: 0, del: 0, mod: 0 });
  });
});

describe("resultToLines", () => {
  it("cabeçalho + linhas TSV, null vira vazio", () => {
    const lines = resultToLines(["id", "nome"], [["1", "Alice"], ["2", null]]);
    expect(lines).toEqual(["id\tnome", "1\tAlice", "2\t"]);
  });
});
