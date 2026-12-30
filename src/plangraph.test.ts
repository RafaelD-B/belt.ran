import { describe, expect, it } from "vitest";
import { edgeWidth, layoutGraph, toGraphPlan, compact } from "./plangraph";
import type { GraphNode } from "./plangraph";

const names = (n: GraphNode): string[] => [n.title, ...n.children.flatMap(names)];

describe("PostgreSQL → grafo", () => {
  const pg = JSON.stringify([
    {
      Plan: {
        "Node Type": "Hash Join", "Join Type": "Inner", "Total Cost": 100, "Plan Rows": 10, "Actual Total Time": 50, "Actual Rows": 10, "Actual Loops": 1,
        "Hash Cond": "(a.id = b.id)",
        Plans: [
          { "Node Type": "Seq Scan", "Relation Name": "a", "Total Cost": 80, "Plan Rows": 5000, "Actual Total Time": 40, "Actual Rows": 90000, "Actual Loops": 1 },
          { "Node Type": "Hash", "Total Cost": 10, "Plan Rows": 5, "Actual Total Time": 2, "Actual Rows": 5, "Actual Loops": 1,
            Plans: [{ "Node Type": "Index Scan", "Relation Name": "b", "Index Name": "b_pk", "Total Cost": 8, "Plan Rows": 5, "Actual Total Time": 1, "Actual Rows": 5, "Actual Loops": 1 }] },
        ],
      },
    },
  ]);
  const g = toGraphPlan("postgres", pg)!;
  it("converte a árvore inteira", () => {
    expect(names(g.root)).toEqual(["Hash Join", "Seq Scan", "Hash", "Index Scan"]);
    expect(g.byTime).toBe(true);
  });
  it("calor = tempo próprio sobre o da raiz; seq scan grande vira «scan» e estimativa fora é marcada", () => {
    const seq = g.root.children[0];
    expect(seq.heat).toBeCloseTo(0.8, 2);
    expect(seq.badges).toEqual(expect.arrayContaining(["scan", "estimate"]));
    expect(g.root.heat).toBeCloseTo(0.16, 2); // 50 − 40 − 2
    expect(seq.subtitle).toBe("a");
  });
});

describe("spill do Postgres não sobe para os ancestrais", () => {
  it("só o nó que gravou temporário é marcado", () => {
    const pg = JSON.stringify([{ Plan: { "Node Type": "Limit", "Total Cost": 5, "Plan Rows": 1, "Temp Written Blocks": 40, Plans: [
      { "Node Type": "Sort", "Total Cost": 4, "Plan Rows": 1, "Temp Written Blocks": 40, "Sort Space Type": "Disk" }] } }]);
    const g = toGraphPlan("postgres", pg)!;
    expect(g.root.badges).not.toContain("spill");
    expect(g.root.children[0].badges).toContain("spill");
  });
});

describe("MySQL → grafo", () => {
  it("EXPLAIN FORMAT=JSON: nested loop com tabelas e ordenação", () => {
    const j = JSON.stringify({
      query_block: {
        select_id: 1, cost_info: { query_cost: "120.5" },
        ordering_operation: {
          using_filesort: true,
          nested_loop: [
            { table: { table_name: "c", access_type: "ALL", rows_examined_per_scan: 5000, rows_produced_per_join: 5000, cost_info: { read_cost: "50", eval_cost: "10", prefix_cost: "60" }, attached_condition: "(c.x > 1)" } },
            { table: { table_name: "p", access_type: "ref", key: "ix_c", rows_examined_per_scan: 2, rows_produced_per_join: 10000, cost_info: { read_cost: "40", eval_cost: "20", prefix_cost: "120" } } },
          ],
        },
      },
    });
    const g = toGraphPlan("mysql", j)!;
    expect(names(g.root)).toEqual(["Query", "Sort", "Nested loop", "Table scan", "Index lookup"]);
    expect(g.byTime).toBe(false);
    const scan = g.root.children[0].children[0].children[0];
    expect(scan.badges).toContain("scan");
    expect(scan.subtitle).toBe("c");
    expect(g.root.children[0].children[0].children[1].subtitle).toBe("p · ix_c");
    expect(scan.heat).toBeCloseTo(60 / 120.5, 2);
  });

  it("EXPLAIN ANALYZE (texto): recuo vira árvore e lê tempo/linhas reais", () => {
    const txt = [
      "-> Nested loop inner join  (cost=10.5 rows=100) (actual time=0.1..20.0 rows=95 loops=1)",
      "    -> Table scan on c  (cost=2.0 rows=2000) (actual time=0.05..5.0 rows=2000 loops=1)",
      "    -> Index lookup on p using ix_c (c_id=c.id)  (cost=0.5 rows=1) (actual time=0.004..0.006 rows=0 loops=2000)",
    ].join("\n");
    const g = toGraphPlan("mysql", txt)!;
    expect(names(g.root)).toEqual(["Nested loop inner join", "Table scan", "Index lookup"]);
    expect(toGraphPlan("mysql", "-> Sort: c DESC, limit input to 20 row(s)  (actual time=1..2 rows=20 loops=1)")!.root.subtitle).toBe("c DESC, limit input to 20 row(s)");
    expect(g.byTime).toBe(true);
    const lookup = g.root.children[1];
    expect(lookup.subtitle).toContain("p using ix_c");
    expect(lookup.rows).toBe(0);
    expect(lookup.loops).toBe(2000);
    expect(lookup.timeMs).toBeCloseTo(12, 5);
    expect(g.root.children[0].badges).toContain("scan");
  });
});

describe("ClickHouse → grafo", () => {
  it("indentação de 2 espaços; propriedades do `actions = 1` viram detalhes", () => {
    const txt = [
      "Expression ((Projection + Before ORDER BY))",
      "Actions: INPUT :: 0 -> x UInt64 : 0",
      "  Aggregating",
      "    Expression (Before GROUP BY)",
      "      ReadFromMergeTree (db.t)",
      "      ReadType: Default",
      "      Granules: 500/500",
      "      Indexes:",
      "        PrimaryKey",
      "          Keys:",
      "            id",
    ].join("\n");
    const g = toGraphPlan("clickhouse", txt)!;
    expect(names(g.root)).toEqual(["Expression", "Aggregating", "Expression", "ReadFromMergeTree"]);
    expect(g.root.details[0][0]).toBe("Actions");
    const read = g.root.children[0].children[0].children[0];
    expect(read.subtitle).toBe("db.t");
    expect(read.badges).toContain("scan"); // leu 500/500 granulos
    expect(read.details.some(([k]) => k === "ReadType")).toBe(true);
    expect(names(g.root)).not.toContain("PrimaryKey");
  });
  it("texto vazio → null", () => {
    expect(toGraphPlan("clickhouse", "")).toBeNull();
  });
});

describe("SQL Server → grafo", () => {
  const NS = 'xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan"';
  const XML = `<ShowPlanXML ${NS}><BatchSequence><Batch><Statements><StmtSimple StatementSubTreeCost="3"><QueryPlan>
<RelOp NodeId="0" PhysicalOp="Sort" LogicalOp="Sort" EstimateRows="10" EstimatedTotalSubtreeCost="3"><OutputList/><MemoryFractions Input="1" Output="1"/>
<Sort><RelOp NodeId="1" PhysicalOp="Clustered Index Scan" LogicalOp="Clustered Index Scan" EstimateRows="50000" EstimatedTotalSubtreeCost="2.5"><IndexScan><Object Schema="[dbo]" Table="[t]" Index="[PK]"/></IndexScan></RelOp></Sort></RelOp>
</QueryPlan></StmtSimple></Statements></Batch></BatchSequence></ShowPlanXML>`;
  it("estimado: custo próprio e varredura marcada", () => {
    const g = toGraphPlan("sqlserver", XML)!;
    expect(names(g.root)).toEqual(["Sort", "Clustered Index Scan"]);
    expect(g.byTime).toBe(false);
    expect(g.root.children[0].badges).toContain("scan");
    expect(g.root.children[0].heat).toBeCloseTo(2.5 / 3, 2);
  });
});

describe("outros", () => {
  it("engine sem adaptador → null", () => {
    expect(toGraphPlan("sqlite", "SCAN t")).toBeNull();
  });
  it("lixo → null", () => {
    expect(toGraphPlan("postgres", "não é json")).toBeNull();
  });
});

describe("layout", () => {
  const leaf = (id: string): GraphNode => ({ id, title: id, badges: [], details: [], children: [], heat: 0 });
  const root: GraphNode = { ...leaf("r"), children: [{ ...leaf("a"), children: [leaf("a1"), leaf("a2")] }, leaf("b")] };
  it("folhas empilhadas, pai centralizado e profundidade em x", () => {
    const l = layoutGraph(root, new Set());
    const by = Object.fromEntries(l.nodes.map((n) => [n.node.id, n]));
    expect(l.nodes).toHaveLength(5);
    expect(by.a1.y).toBeLessThan(by.a2.y);
    expect(by.a2.y).toBeLessThan(by.b.y);
    expect(by.a.y).toBeCloseTo((by.a1.y + by.a2.y) / 2);
    expect(by.r.x).toBe(0);
    expect(by.a.x).toBeGreaterThan(by.r.x);
    expect(l.edges).toHaveLength(4);
  });
  it("recolher esconde a subárvore", () => {
    const l = layoutGraph(root, new Set(["a"]));
    expect(l.nodes.map((n) => n.node.id).sort()).toEqual(["a", "b", "r"]);
    expect(l.nodes.find((n) => n.node.id === "a")!.folded).toBe(true);
  });
  it("espessura e número compacto", () => {
    expect(edgeWidth(undefined)).toBe(1);
    expect(edgeWidth(1_000_000)).toBeGreaterThan(edgeWidth(100));
    expect(edgeWidth(1e15)).toBe(9);
    expect(compact(1500)).toBe("1.5K");
    expect(compact(2_300_000)).toBe("2.3M");
  });
});
