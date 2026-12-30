import { describe, it, expect } from "vitest";
import { searchObjects, type SearchEntry } from "./objectsearch";
import type { CompletionCatalog } from "./catalog";

function cat(tables: Record<string, string[]>, columns: Record<string, string[]> = {}): CompletionCatalog {
  return {
    namespaces: new Set(Object.keys(tables)),
    tables: new Map(Object.entries(tables).map(([ns, t]) => [ns, new Set(t)])),
    columns: new Map(
      Object.entries(columns).map(([k, cs]) => [k, cs.map((name) => ({ name, type: "" }))]),
    ),
    fks: new Map(),
  };
}

const entries: SearchEntry[] = [
  { id: "p1", connLabel: "prod", catalog: cat({ public: ["pedidos", "clientes"] }, { "public.pedidos": ["id", "cliente_id"] }) },
  { id: "p2", connLabel: "dev", catalog: cat({ loja: ["pedido_item"] }) },
];

describe("searchObjects", () => {
  it("query vazia → nada", () => {
    expect(searchObjects(entries, "")).toEqual([]);
  });

  it("casa por nome de tabela em múltiplos schemas/conexões", () => {
    const r = searchObjects(entries, "pedido");
    const tables = r.map((h) => h.table);
    expect(tables).toContain("pedidos");
    expect(tables).toContain("pedido_item");
    // matches de tabela (sem coluna) vêm no topo, antes de qualquer coluna
    expect(r[0].column).toBeUndefined();
  });

  it("acha em múltiplas conexões", () => {
    const r = searchObjects(entries, "pedido");
    expect(new Set(r.map((h) => h.connLabel))).toEqual(new Set(["prod", "dev"]));
  });

  it("casa colunas (score menor que tabela)", () => {
    const r = searchObjects(entries, "cliente");
    // 'clientes' (tabela) deve ranquear acima de 'cliente_id' (coluna)
    const first = r[0];
    expect(first.table).toBe("clientes");
    expect(r.some((h) => h.column === "cliente_id")).toBe(true);
  });
});
