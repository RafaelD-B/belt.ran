import { describe, it, expect } from "vitest";
import { explainSql, parsePgPlan, pgPlanSummary, parseMyPlanSummary } from "./explain";

describe("explainSql", () => {
  it("Postgres estimado usa FORMAT JSON", () => {
    expect(explainSql("postgres", "estimated", "SELECT 1")).toBe(
      "EXPLAIN (FORMAT JSON) SELECT 1",
    );
  });

  it("Postgres analyze inclui ANALYZE + BUFFERS", () => {
    expect(explainSql("postgres", "analyze", "SELECT 1")).toBe(
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT 1",
    );
  });

  it("MySQL usa a sintaxe própria", () => {
    expect(explainSql("mysql", "estimated", "SELECT 1")).toBe("EXPLAIN FORMAT=JSON SELECT 1");
    expect(explainSql("mysql", "analyze", "SELECT 1")).toBe("EXPLAIN ANALYZE SELECT 1");
  });

  it("Doris usa EXPLAIN texto (não aceita FORMAT=JSON)", () => {
    expect(explainSql("doris", "estimated", "SELECT 1")).toBe("EXPLAIN SELECT 1");
    expect(explainSql("doris", "analyze", "SELECT 1")).toBe("EXPLAIN VERBOSE SELECT 1");
  });

  it("remove ';' final do SQL antes de embrulhar", () => {
    expect(explainSql("postgres", "estimated", "SELECT 1;  ")).toBe(
      "EXPLAIN (FORMAT JSON) SELECT 1",
    );
  });
});

describe("parsePgPlan", () => {
  it("converte um plano simples", () => {
    const raw = JSON.stringify([
      {
        Plan: {
          "Node Type": "Seq Scan",
          "Relation Name": "users",
          "Total Cost": 18.5,
          "Plan Rows": 100,
          "Actual Total Time": 2.5,
          "Actual Loops": 1,
          "Actual Rows": 100,
        },
        "Planning Time": 0.3,
        "Execution Time": 3.1,
      },
    ]);
    const plan = parsePgPlan(raw);
    expect(plan).not.toBeNull();
    expect(plan!.root.nodeType).toBe("Seq Scan");
    expect(plan!.root.relation).toBe("users");
    expect(plan!.root.totalCost).toBe(18.5);
    expect(plan!.root.actualTimeMs).toBe(2.5); // total time * loops
    expect(plan!.executionTimeMs).toBe(3.1);
  });

  it("multiplica o tempo pelo número de loops", () => {
    const raw = JSON.stringify([
      { Plan: { "Node Type": "Index Scan", "Total Cost": 1, "Plan Rows": 1, "Actual Total Time": 0.5, "Actual Loops": 4 } },
    ]);
    expect(parsePgPlan(raw)!.root.actualTimeMs).toBe(2); // 0.5 * 4
  });

  it("popula os filhos e a condição de join", () => {
    const raw = JSON.stringify([
      {
        Plan: {
          "Node Type": "Hash Join",
          "Join Type": "Inner",
          "Hash Cond": "a.id = b.id",
          "Total Cost": 50,
          "Plan Rows": 10,
          Plans: [{ "Node Type": "Seq Scan", "Relation Name": "a", "Total Cost": 10, "Plan Rows": 5 }],
        },
      },
    ]);
    const plan = parsePgPlan(raw)!;
    expect(plan.root.condition).toBe("a.id = b.id");
    expect(plan.root.children).toHaveLength(1);
    expect(plan.root.children[0].relation).toBe("a");
  });

  it("JSON inválido → null", () => {
    expect(parsePgPlan("not json")).toBeNull();
  });
});

describe("pgPlanSummary", () => {
  it("extrai custo/linhas estimadas e tempos do nó raiz", () => {
    const raw = JSON.stringify([
      {
        Plan: {
          "Node Type": "Seq Scan",
          "Total Cost": 42.7,
          "Plan Rows": 1240000,
          "Actual Rows": 100,
        },
        "Planning Time": 2.0,
        "Execution Time": 42.0,
      },
    ]);
    const s = pgPlanSummary(parsePgPlan(raw)!);
    expect(s.estCost).toBe(42.7);
    expect(s.estRows).toBe(1240000);
    expect(s.actualRows).toBe(100);
    expect(s.planningMs).toBe(2.0);
    expect(s.execMs).toBe(42.0);
  });

  it("agrega buffers do nó raiz (cumulativos) e detecta spill em disco", () => {
    const raw = JSON.stringify([
      {
        Plan: {
          "Node Type": "Sort",
          "Total Cost": 100,
          "Plan Rows": 1000,
          "Shared Hit Blocks": 125842,
          "Shared Read Blocks": 1256,
          "Sort Space Type": "Disk",
          Plans: [
            { "Node Type": "Seq Scan", "Relation Name": "orders", "Total Cost": 80, "Plan Rows": 1000 },
          ],
        },
        "Execution Time": 42,
      },
    ]);
    const s = pgPlanSummary(parsePgPlan(raw)!);
    expect(s.sharedHit).toBe(125842);
    expect(s.sharedRead).toBe(1256);
    expect(s.spill).toBe(true);
  });

  it("sem sort externo nem temp → sem spill", () => {
    const raw = JSON.stringify([
      { Plan: { "Node Type": "Seq Scan", "Total Cost": 10, "Plan Rows": 5, "Shared Hit Blocks": 3 } },
    ]);
    const s = pgPlanSummary(parsePgPlan(raw)!);
    expect(s.spill).toBe(false);
    expect(s.sharedHit).toBe(3);
    expect(s.sharedRead).toBeUndefined();
  });
});

describe("parseMyPlanSummary", () => {
  it("lê o query_cost do bloco raiz", () => {
    const raw = JSON.stringify({ query_block: { select_id: 1, cost_info: { query_cost: "123.45" } } });
    expect(parseMyPlanSummary(raw)).toEqual({ estCost: 123.45 });
  });

  it("sem cost_info → estCost indefinido (sem inventar número)", () => {
    const raw = JSON.stringify({ query_block: { select_id: 1 } });
    expect(parseMyPlanSummary(raw)).toEqual({ estCost: undefined });
  });

  it("JSON inválido → null", () => {
    expect(parseMyPlanSummary("nope")).toBeNull();
  });
});
