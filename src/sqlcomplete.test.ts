import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { buildCompletions, collectAliases, collectCtes } from "./sqlcomplete";
import type { CompletionCatalog } from "./catalog";
import { setLang } from "./i18n";

// Detalhes conferidos em pt-BR.
beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));

/** Catálogo de teste: schema public com users(id,email,name) e orders(id,user_id,total). */
function catalog(): CompletionCatalog {
  return {
    namespaces: new Set(["public", "sales"]),
    tables: new Map([
      ["public", new Set(["users", "orders"])],
      ["sales", new Set(["invoices"])],
    ]),
    columns: new Map([
      ["public.users", [
        { name: "id", type: "int4" },
        { name: "email", type: "varchar" },
        { name: "name", type: "text" },
      ]],
      ["public.orders", [
        { name: "id", type: "int4" },
        { name: "user_id", type: "int4" },
        { name: "total", type: "numeric" },
      ]],
      ["sales.invoices", [
        { name: "id", type: "int4" },
        { name: "amount", type: "numeric" },
      ]],
    ]),
    fks: new Map([
      ["orders", [{ table: "orders", column: "user_id", refTable: "users", refColumn: "id" }]],
    ]),
  };
}

/** Só os labels de um dado kind, na ordem em que Monaco mostraria (por sortText). */
function labelsOfKind(items: ReturnType<typeof buildCompletions>, kind: string): string[] {
  return items
    .filter((i) => i.kind === kind)
    .sort((a, b) => a.sortText.localeCompare(b.sortText))
    .map((i) => i.label);
}

/** Catálogo com um namespace de sistema `sys` (estilo SQL Server). */
function catalogWithSys(): CompletionCatalog {
  const c = catalog();
  c.namespaces.add("sys");
  c.tables.set("sys", new Set(["objects", "columns"]));
  c.columns.set("sys.objects", [{ name: "object_id", type: "int" }, { name: "name", type: "nvarchar" }]);
  c.systemNamespaces = new Set(["sys"]);
  return c;
}

describe("buildCompletions — namespace de sistema (sys)", () => {
  it("não sugere tabelas de sistema na sugestão geral", () => {
    const items = buildCompletions({
      catalog: catalogWithSys(),
      fullText: "SELECT * FROM ",
      lineBefore: "SELECT * FROM ",
    });
    const tables = labelsOfKind(items, "table");
    expect(tables).toContain("users"); // usuário aparece
    expect(tables).not.toContain("objects"); // sys.* fica fora da geral
  });

  it("sugere tabelas de sistema quando qualifica com sys.", () => {
    const items = buildCompletions({
      catalog: catalogWithSys(),
      fullText: "SELECT * FROM sys.",
      lineBefore: "SELECT * FROM sys.",
    });
    const tables = labelsOfKind(items, "table");
    expect(tables).toContain("objects");
    expect(tables).toContain("columns");
  });
});

describe("collectAliases", () => {
  it("resolve alias e nome nu, ignorando palavras reservadas", () => {
    const a = collectAliases("SELECT * FROM public.users u LEFT JOIN orders o ON u.id = o.user_id");
    expect(a.get("u")).toBe("public.users");
    expect(a.get("users")).toBe("public.users");
    expect(a.get("o")).toBe("orders");
    expect(a.has("left")).toBe(false);
    expect(a.has("on")).toBe(false);
  });
});

describe("collectCtes", () => {
  it("captura nomes de CTE", () => {
    const c = collectCtes("WITH recentes AS (SELECT 1), antigos AS (SELECT 2) SELECT * FROM recentes");
    expect(c.has("recentes")).toBe(true);
    expect(c.has("antigos")).toBe(true);
  });
});

describe("buildCompletions — colunas em escopo", () => {
  it("sugere colunas das tabelas do FROM no topo, com tipo no detail", () => {
    const items = buildCompletions({
      catalog: catalog(),
      fullText: "SELECT  FROM users",
      lineBefore: "SELECT ",
    });
    const cols = items.filter((i) => i.kind === "column" && i.sortText.startsWith("0"));
    const byName = Object.fromEntries(cols.map((c) => [c.label, c]));
    expect(Object.keys(byName).sort()).toEqual(["email", "id", "name"]);
    expect(byName.email.detail).toBe("coluna de users · varchar");
  });

  it("cobre colunas de todas as tabelas do FROM/JOIN", () => {
    const items = buildCompletions({
      catalog: catalog(),
      fullText: "SELECT * FROM users u JOIN orders o ON u.id = o.user_id WHERE ",
      lineBefore: "SELECT * FROM users u JOIN orders o ON u.id = o.user_id WHERE ",
    });
    const inScope = labelsOfKind(items.filter((i) => i.sortText.startsWith("0")), "column");
    // dedupe de homônimas (id aparece uma vez), mas cobre email/name/user_id/total
    expect(inScope).toContain("email");
    expect(inScope).toContain("total");
    expect(inScope).toContain("user_id");
    expect(inScope.filter((c) => c === "id")).toHaveLength(1);
  });
});

describe("buildCompletions — rede de segurança (colunas sem FROM)", () => {
  it("sugere colunas do banco mesmo escrevendo SELECT antes do FROM", () => {
    const items = buildCompletions({
      catalog: catalog(),
      fullText: "SELECT ",
      lineBefore: "SELECT ",
    });
    const cols = labelsOfKind(items, "column");
    expect(cols).toContain("email");
    expect(cols).toContain("amount");
    // homônima em várias tabelas → detail agregado
    const id = items.find((i) => i.kind === "column" && i.label === "id");
    expect(id?.detail).toBe("coluna · várias tabelas");
  });
});

describe("buildCompletions — posição de tabela", () => {
  it("logo após FROM não sugere colunas, só tabelas/schemas", () => {
    const items = buildCompletions({
      catalog: catalog(),
      fullText: "SELECT * FROM ",
      lineBefore: "SELECT * FROM ",
    });
    expect(labelsOfKind(items, "column")).toHaveLength(0);
    expect(labelsOfKind(items, "table")).toContain("users");
    expect(labelsOfKind(items, "schema")).toContain("public");
  });
});

describe("buildCompletions — contexto do ponto", () => {
  it("alias. → só as colunas daquela tabela", () => {
    const items = buildCompletions({
      catalog: catalog(),
      fullText: "SELECT u. FROM users u",
      lineBefore: "SELECT u.",
    });
    const cols = labelsOfKind(items, "column");
    expect(cols).toEqual(["email", "id", "name"]);
    // nada de outras tabelas, keywords ou tabelas soltas
    expect(items.every((i) => i.kind === "column")).toBe(true);
  });

  it("schema. → tabelas do schema", () => {
    const items = buildCompletions({
      catalog: catalog(),
      fullText: "SELECT * FROM sales.",
      lineBefore: "SELECT * FROM sales.",
    });
    expect(labelsOfKind(items, "table")).toEqual(["invoices"]);
  });
});

describe("buildCompletions — JOIN por FK", () => {
  it("oferece o JOIN completo a partir da tabela no FROM", () => {
    const items = buildCompletions({
      catalog: catalog(),
      fullText: "SELECT * FROM orders o ",
      lineBefore: "SELECT * FROM orders o ",
    });
    const join = items.find((i) => i.kind === "join");
    expect(join?.insertText).toBe("JOIN users ON o.user_id = users.id");
  });
});

describe("buildCompletions — sem catálogo", () => {
  it("ainda entrega keywords", () => {
    const items = buildCompletions({ catalog: undefined, fullText: "SEL", lineBefore: "SEL" });
    expect(labelsOfKind(items, "keyword")).toContain("SELECT");
    expect(items.every((i) => i.kind === "keyword")).toBe(true);
  });
});

describe("buildCompletions — funções built-in", () => {
  const fns = [
    { name: "COALESCE", args: true, detail: "COALESCE(a, b, …)" },
    { name: "NOW", args: false, detail: "NOW() · agora" },
  ] as const;

  it("sugere funções e monta o insertText como snippet", () => {
    const items = buildCompletions({
      catalog: catalog(),
      fullText: "SELECT ",
      lineBefore: "SELECT ",
      functions: fns,
    });
    const coalesce = items.find((i) => i.kind === "function" && i.label === "COALESCE");
    const now = items.find((i) => i.kind === "function" && i.label === "NOW");
    expect(coalesce?.insertText).toBe("COALESCE($0)"); // args → cursor dentro
    expect(now?.insertText).toBe("NOW()"); // sem args → parênteses vazios
  });

  it("não sugere funções numa posição de tabela (após FROM)", () => {
    const items = buildCompletions({
      catalog: catalog(),
      fullText: "SELECT * FROM ",
      lineBefore: "SELECT * FROM ",
      functions: fns,
    });
    expect(labelsOfKind(items, "function")).toHaveLength(0);
  });

  it("sem a lista de funções, nenhuma função aparece", () => {
    const items = buildCompletions({ catalog: catalog(), fullText: "SELECT ", lineBefore: "SELECT " });
    expect(labelsOfKind(items, "function")).toHaveLength(0);
  });
});
