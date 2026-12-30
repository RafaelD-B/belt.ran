import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Fronteira com o backend: cada teste instala o seu "servidor" de metadados.
const execute = vi.fn();
vi.mock("./api", () => ({ execute: (...a: unknown[]) => execute(...a) }));

import {
  completionCatalogFor,
  noteSchemaChange,
  onCatalogChange,
  prefetchCompletionCatalog,
} from "./catalog";

type Row = (string | null)[];
const outcome = (rows: Row[]) => ({
  result_sets: [{ columns: [], rows, truncated: false, affected_rows: null }],
  elapsed_ms: 1,
  messages: [],
  reconnected: false,
});

/** "Servidor" Postgres mínimo: colunas por schema + lista de schemas. */
function fakePg(tablesBySchema: Record<string, string[]>) {
  const colRows = (only?: string): Row[] =>
    Object.entries(tablesBySchema)
      .filter(([ns]) => !only || ns === only)
      .flatMap(([ns, tabs]) => tabs.map((t) => [ns, t, "id", "integer"] as Row));
  execute.mockImplementation(async (_sid: string, sql: string) => {
    if (sql.includes("pg_attribute")) {
      const m = /n\.nspname = '([^']+)'/.exec(sql);
      return outcome(colRows(m?.[1]));
    }
    if (sql.includes("table_constraints")) return outcome([]);
    if (sql.includes("pg_namespace")) return outcome(Object.keys(tablesBySchema).map((n) => [n]));
    return outcome([]);
  });
}

const colSqls = () =>
  execute.mock.calls.map((c) => c[1] as string).filter((s) => s.includes("pg_attribute"));

let pid = 0;
let profileId: string;
beforeEach(() => {
  execute.mockReset();
  profileId = `p${++pid}`;
});
afterEach(() => vi.useRealTimers());

describe("prefetchCompletionCatalog", () => {
  it("cargas concorrentes do mesmo perfil dividem uma só consulta", async () => {
    fakePg({ public: ["clientes"] });
    await Promise.all([
      prefetchCompletionCatalog("s1", "postgres", profileId),
      prefetchCompletionCatalog("s2", "postgres", profileId),
    ]);
    expect(colSqls()).toHaveLength(1);
    expect(completionCatalogFor(profileId)?.tables.get("public")).toEqual(new Set(["clientes"]));
  });

  it("tabelas e colunas ficam disponíveis antes das FKs terminarem", async () => {
    let releaseFk!: () => void;
    execute.mockImplementation(async (_sid: string, sql: string) => {
      if (sql.includes("pg_attribute")) return outcome([["public", "t", "id", "integer"]]);
      if (sql.includes("table_constraints")) {
        await new Promise<void>((r) => (releaseFk = r));
        return outcome([]);
      }
      return outcome([]);
    });
    const done = prefetchCompletionCatalog("s", "postgres", profileId);
    await vi.waitFor(() => expect(releaseFk).toBeTypeOf("function"));
    expect(completionCatalogFor(profileId)?.columns.get("public.t")).toHaveLength(1);
    releaseFk();
    await done;
  });

  it("ao bater no teto, recarrega schema a schema em vez de truncar", async () => {
    const big: Row[] = Array.from({ length: 50_000 }, (_, i) => ["a", `t${i}`, "id", "int"]);
    execute.mockImplementation(async (_sid: string, sql: string) => {
      if (sql.includes("pg_attribute")) {
        const m = /n\.nspname = '([^']+)'/.exec(sql);
        if (!m) return outcome(big); // carga única: exatamente no teto → suspeita de corte
        return outcome([[m[1], `tabela_${m[1]}`, "id", "int"]]);
      }
      if (sql.includes("table_constraints")) return outcome([]);
      if (sql.includes("pg_namespace")) return outcome([["a"], ["z"]]);
      return outcome([]);
    });
    await prefetchCompletionCatalog("s", "postgres", profileId);
    const cat = completionCatalogFor(profileId)!;
    expect(cat.tables.get("z")).toEqual(new Set(["tabela_z"])); // não foi perdida
    expect(cat.namespaces).toEqual(new Set(["a", "z"]));
  });
});

describe("noteSchemaChange", () => {
  it("CREATE TABLE aparece no catálogo na hora e avisa os ouvintes", async () => {
    fakePg({ public: ["clientes"] });
    await prefetchCompletionCatalog("s", "postgres", profileId);
    const ouvinte = vi.fn();
    const off = onCatalogChange(ouvinte);

    noteSchemaChange(profileId, "postgres", "s", "create table pedidos (id int)");

    expect(completionCatalogFor(profileId)?.tables.get("public")?.has("pedidos")).toBe(true);
    expect(ouvinte).toHaveBeenCalled();
    off();
  });

  it("DROP TABLE some do catálogo na hora", async () => {
    fakePg({ public: ["clientes", "pedidos"] });
    await prefetchCompletionCatalog("s", "postgres", profileId);
    noteSchemaChange(profileId, "postgres", "s", "drop table public.pedidos");
    const cat = completionCatalogFor(profileId)!;
    expect(cat.tables.get("public")?.has("pedidos")).toBe(false);
    expect(cat.columns.has("public.pedidos")).toBe(false);
  });

  it("relê só o schema afetado, depois de uma pausa (DDLs em sequência viram uma releitura)", async () => {
    fakePg({ public: ["clientes"], vendas: ["nota"] });
    await prefetchCompletionCatalog("s", "postgres", profileId);
    execute.mockClear();
    vi.useFakeTimers();

    noteSchemaChange(profileId, "postgres", "s", "create table vendas.pedido (id int)");
    noteSchemaChange(profileId, "postgres", "s", "alter table vendas.pedido add c int");
    expect(colSqls()).toHaveLength(0); // ainda não: espera juntar

    // o servidor agora enxerga a tabela nova (com as colunas reais)
    fakePg({ public: ["clientes"], vendas: ["nota", "pedido"] });
    await vi.advanceTimersByTimeAsync(400);
    vi.useRealTimers();

    const sqls = colSqls();
    expect(sqls).toHaveLength(1);
    expect(sqls[0]).toContain("n.nspname = 'vendas'");
    const cat = completionCatalogFor(profileId)!;
    expect(cat.columns.get("vendas.pedido")).toEqual([{ name: "id", type: "integer" }]);
    expect(cat.tables.get("public")).toEqual(new Set(["clientes"])); // o resto intacto
  });

  it("sem catálogo carregado, ou SQL que não é DDL, não faz nada", () => {
    noteSchemaChange("nunca-carregado", "postgres", "s", "create table x (id int)");
    expect(execute).not.toHaveBeenCalled();
  });
});
