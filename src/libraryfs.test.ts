import { describe, it, expect } from "vitest";
import {
  buildLibrary,
  parseLibraryFile,
  planMigration,
  serializeDoc,
  serializeQuery,
  uniqueFileName,
} from "./libraryfs";
import { emptyLocal } from "./librarylocal";
import type { SavedQuery } from "./savedqueries";

const profiles = [
  { id: "p-loja", name: "loja-producao" },
  { id: "p-demo", name: "Demo (local)" },
];

describe("biblioteca em pasta — formato dos arquivos", () => {
  it("serializa caderno com frontmatter e corpo", () => {
    const out = serializeDoc(
      { id: "doc-1", emoji: "📈", driver: "postgres", conn: "loja-producao", tags: ["vendas", "mensal"], description: "Recompra: por canal" },
      [
        { id: "a", kind: "md", text: "# Recompra" },
        { id: "b", kind: "sql", text: "SELECT 1" },
      ],
      profiles,
    );
    expect(out).toBe(
      [
        "---",
        "id: doc-1",
        "emoji: 📈",
        "driver: postgres",
        "conn: loja-producao",
        "tags: [vendas, mensal]",
        'description: "Recompra: por canal"',
        "---",
        "",
        "# Recompra",
        "",
        "```sql",
        "SELECT 1",
        "```",
        "",
      ].join("\n"),
    );
    const back = parseLibraryFile("Recompra por canal.md", out, profiles);
    expect(back.name).toBe("Recompra por canal");
    expect(back.kind).toBe("doc");
    expect(back.meta).toEqual({
      id: "doc-1",
      emoji: "📈",
      driver: "postgres",
      conn: "loja-producao",
      tags: ["vendas", "mensal"],
      description: "Recompra: por canal",
    });
    expect(back.cells.map((c) => [c.kind, c.text])).toEqual([
      ["md", "# Recompra"],
      ["sql", "SELECT 1"],
    ]);
  });

  it("consulta .sql com cabeçalho faz ida e volta", () => {
    const out = serializeQuery({ id: "q-9", driver: "mysql", tags: ["top", "clientes vip"] }, "SELECT *\nFROM clientes");
    expect(out.split("\n")[0]).toBe('-- belt.ran: id=q-9 driver=mysql tags="top,clientes vip"');
    expect(out.endsWith("SELECT *\nFROM clientes\n")).toBe(true);
    const back = parseLibraryFile("Top clientes.sql", out, profiles);
    expect(back).toMatchObject({
      name: "Top clientes",
      kind: "query",
      sql: "SELECT *\nFROM clientes",
      meta: { id: "q-9", driver: "mysql", tags: ["top", "clientes vip"] },
    });
  });

  it("arquivo sem metadados vira item pelo nome do arquivo", () => {
    const md = parseLibraryFile("Notas/Runbook.md", "# Passos\n\n```sql\nSELECT 2\n```\n", profiles);
    expect(md).toMatchObject({ name: "Runbook", kind: "doc", dir: "Notas", meta: null });
    expect(md.cells.map((c) => c.text)).toEqual(["# Passos", "SELECT 2"]);
    const sql = parseLibraryFile("Avulsa.sql", "SELECT 3;\n", profiles);
    expect(sql).toMatchObject({ name: "Avulsa", kind: "query", meta: null, sql: "SELECT 3;" });
    const view = buildLibrary([{ relPath: "Avulsa.sql", content: "SELECT 3;\n" }], [], emptyLocal(), profiles, 1);
    expect(view.queries[0]).toMatchObject({ id: "file:Avulsa.sql", name: "Avulsa", kind: "query" });
  });

  it("cerca grava conn pelo nome do perfil", () => {
    const out = serializeDoc(
      { id: "d", tags: [] },
      [
        { id: "a", kind: "sql", text: "SELECT 1", profileId: "p-loja" },
        { id: "b", kind: "sql", text: "SELECT 2", profileId: "p-demo" },
      ],
      profiles,
    );
    expect(out).toContain("```sql conn=loja-producao\nSELECT 1\n```");
    expect(out).toContain('```sql conn="Demo (local)"\nSELECT 2\n```');
    expect(out).not.toContain("p-loja");
  });

  it("conn por nome resolve para o perfil local", () => {
    const f = parseLibraryFile(
      "x.md",
      '```sql conn=loja-producao\nSELECT 1\n```\n\n```sql conn="Demo (local)"\nSELECT 2\n```\n\n```sql conn=p-loja\nSELECT 3\n```\n',
      profiles,
    );
    expect(f.cells.map((c) => c.profileId)).toEqual(["p-loja", "p-demo", "p-loja"]);
    expect(f.cells.every((c) => c.connName === undefined)).toBe(true);
  });

  it("conn sem perfil vira connName", () => {
    const f = parseLibraryFile("x.md", "```sql conn=analytics-eu\nSELECT 1\n```\n", profiles);
    expect(f.cells[0].profileId).toBeUndefined();
    expect(f.cells[0].connName).toBe("analytics-eu");
    // e ao gravar de volta o nome pendente é preservado
    expect(serializeDoc({ id: "x", tags: [] }, f.cells, profiles)).toContain("```sql conn=analytics-eu");
  });

  it("marcadores de conflito marcam o item", () => {
    const content = "---\nid: d1\n---\n\n<<<<<<< HEAD\nSELECT 1\n=======\nSELECT 2\n>>>>>>> origin/main\n";
    const view = buildLibrary([{ relPath: "D.md", content }], [], emptyLocal(), profiles, 1);
    expect(view.queries[0]).toMatchObject({ id: "d1", conflict: true });
    const clean = buildLibrary([{ relPath: "E.md", content: "---\nid: e1\n---\n\nok\n" }], [], emptyLocal(), profiles, 1);
    expect(clean.queries[0].conflict).toBeUndefined();
  });

  it("nome de arquivo único e sanitizado", () => {
    expect(uniqueFileName("Top clientes", "sql", [])).toBe("Top clientes.sql");
    expect(uniqueFileName("Top clientes", "sql", ["top clientes.sql"])).toBe("Top clientes-2.sql");
    expect(uniqueFileName("Top clientes", "sql", ["Top clientes.sql", "Top clientes-2.sql"])).toBe("Top clientes-3.sql");
    expect(uniqueFileName('a/b\\c:d*e?f"g<h>i|j', "md", [])).toBe("a_b_c_d_e_f_g_h_i_j.md");
    expect(uniqueFileName("Relatório ção", "md", [])).toBe("Relatório ção.md");
    expect(uniqueFileName(".oculto", "md", [])).toBe("_oculto.md");
  });
});

describe("biblioteca em pasta — plano de migração", () => {
  const q = (over: Partial<SavedQuery>): SavedQuery => ({
    id: "x",
    name: "x",
    kind: "query",
    createdAt: 1,
    updatedAt: 1,
    folderId: null,
    tags: [],
    starred: false,
    versions: [{ sql: "SELECT 1", savedAt: 1 }],
    ...over,
  });

  it("árvore de pastas vira subdiretórios e itens mantêm o id", () => {
    const plan = planMigration(
      [
        q({ id: "q1", name: "Top", folderId: "f2" }),
        q({ id: "d1", name: "Doc", kind: "doc", versions: [{ sql: "", cells: [{ id: "c", kind: "sql", text: "SELECT 9", profileId: "p-loja" }], savedAt: 5 }] }),
      ],
      [
        { id: "f1", name: "Relatórios", parentId: null, createdAt: 0, color: "#ff0000" },
        { id: "f2", name: "Mensal", parentId: "f1", createdAt: 0 },
      ],
      profiles,
    );
    expect(plan.dirs.sort()).toEqual(["Relatórios", "Relatórios/Mensal"]);
    expect(plan.files.map((f) => f.relPath).sort()).toEqual(["Doc.md", "Relatórios/Mensal/Top.sql"]);
    expect(plan.files.find((f) => f.relPath === "Doc.md")!.content).toContain("id: d1");
    expect(plan.files.find((f) => f.relPath === "Doc.md")!.content).toContain("```sql conn=loja-producao");
    expect(plan.local.folderColors).toEqual({ Relatórios: "#ff0000" });
  });
});
