import { describe, it, expect } from "vitest";
import { diffLines, diffStat } from "./linediff";

describe("diffLines", () => {
  it("iguais → tudo contexto", () => {
    const d = diffLines("a\nb", "a\nb");
    expect(d.every((l) => l.kind === "ctx")).toBe(true);
  });

  it("linha alterada → del + add", () => {
    const d = diffLines("a\nb\nc", "a\nB\nc");
    expect(d).toEqual([
      { kind: "ctx", text: "a" },
      { kind: "del", text: "b" },
      { kind: "add", text: "B" },
      { kind: "ctx", text: "c" },
    ]);
  });

  it("inserção pura", () => {
    const d = diffLines("a\nc", "a\nb\nc");
    expect(diffStat(d)).toEqual({ add: 1, del: 0 });
  });

  it("remoção pura", () => {
    const d = diffLines("a\nb\nc", "a\nc");
    expect(diffStat(d)).toEqual({ add: 0, del: 1 });
  });
});
