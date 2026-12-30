import { describe, it, expect } from "vitest";
import { decideSave, reconcileDocTab } from "./docsync";
import { cellsSignature } from "./libraryfs";
import type { SavedQuery } from "./savedqueries";

const item = (text: string, over: Partial<SavedQuery> = {}): SavedQuery => ({
  id: "d1",
  name: "Doc",
  kind: "doc",
  createdAt: 1,
  updatedAt: 1,
  folderId: null,
  tags: [],
  starred: false,
  versions: [{ sql: "", cells: [{ id: "c1", kind: "sql", text }], savedAt: 1 }],
  ...over,
});
const sig = (text: string) => cellsSignature([{ kind: "sql", text }]);

describe("docsync — aba aberta × arquivo no disco", () => {
  it("sem edição local recarrega do disco", () => {
    const tab = { docId: "d1", cells: [{ id: "x", kind: "sql" as const, text: "SELECT 1" }], docBase: sig("SELECT 1") };
    const patch = reconcileDocTab(tab, item("SELECT 2"));
    expect(patch?.docBase).toBe(sig("SELECT 2"));
    expect(patch?.cells?.map((c) => c.text)).toEqual(["SELECT 2"]);
    // nada mudou no disco → nada a fazer
    expect(reconcileDocTab(tab, item("SELECT 1"))).toBeNull();
  });

  it("editada e mudada por fora diverge no salvar", () => {
    const tab = { docId: "d1", cells: [{ id: "x", kind: "sql" as const, text: "SELECT minha" }], docBase: sig("SELECT 1") };
    // a releitura NÃO sobrescreve a edição local
    expect(reconcileDocTab(tab, item("SELECT 2"))).toBeNull();
    // ao salvar, o disco (SELECT 2) difere da base (SELECT 1) → divergência
    expect(decideSave(tab, [{ id: "c", kind: "sql", text: "SELECT 2" }])).toBe("diverged");
    // disco igual à base → grava normalmente
    expect(decideSave(tab, [{ id: "c", kind: "sql", text: "SELECT 1" }])).toBe("write");
  });

  it("arquivo apagado vira rascunho", () => {
    const tab = { docId: "d1", cells: [{ id: "x", kind: "sql" as const, text: "SELECT 1" }], docBase: sig("SELECT 1") };
    expect(reconcileDocTab(tab, undefined)).toEqual({ docRemoved: true });
    expect(reconcileDocTab({ ...tab, docRemoved: true }, undefined)).toBeNull();
    expect(decideSave({ ...tab, docRemoved: true }, null)).toBe("recreate");
    // o arquivo voltou (ex.: git checkout) → deixa de ser rascunho
    expect(reconcileDocTab({ ...tab, docRemoved: true }, item("SELECT 1"))).toEqual({ docRemoved: false });
  });

  it("conflito do Git marca a aba e bloqueia o salvar", () => {
    const tab = { docId: "d1", cells: [], docBase: cellsSignature([]) };
    expect(reconcileDocTab(tab, item("x", { conflict: true }))?.docConflict).toBe(true);
    expect(decideSave({ ...tab, docConflict: true }, [])).toBe("conflict");
  });
});
