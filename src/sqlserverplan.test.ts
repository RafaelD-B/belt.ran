import { describe, expect, it, vi } from "vitest";
import { findPlanXml, hasScan, msPlanSummary, parseSqlServerPlan, runSqlServerPlan } from "./sqlserverplan";
import type { QueryOutcome } from "./types";

const NS = 'xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan"';

const PLAN = `<ShowPlanXML ${NS} Version="1.6"><BatchSequence><Batch><Statements>
<StmtSimple StatementText="select * from a join b on a.id=b.a_id" StatementSubTreeCost="1.25" StatementEstRows="120">
<QueryPlan><MissingIndexes><MissingIndexGroup Impact="63"><MissingIndex Database="[d]" Schema="[dbo]" Table="[b]">
<ColumnGroup Usage="EQUALITY"><Column Name="[a_id]" ColumnId="2"/></ColumnGroup><ColumnGroup Usage="INCLUDE"><Column Name="[valor]" ColumnId="3"/></ColumnGroup>
</MissingIndex></MissingIndexGroup></MissingIndexes>
<Warnings><PlanAffectingConvert ConvertIssue="Seek Plan" Expression="CONVERT_IMPLICIT(...)"/></Warnings>
<RelOp NodeId="0" PhysicalOp="Nested Loops" LogicalOp="Inner Join" EstimateRows="120" EstimatedTotalSubtreeCost="1.25">
<OutputList/>
<RunTimeInformation><RunTimeCountersPerThread Thread="0" ActualRows="100"/><RunTimeCountersPerThread Thread="1" ActualRows="20"/></RunTimeInformation>
<NestedLoops>
<RelOp NodeId="1" PhysicalOp="Clustered Index Scan" LogicalOp="Clustered Index Scan" EstimateRows="500" EstimatedTotalSubtreeCost="0.5">
<IndexScan><Object Database="[d]" Schema="[dbo]" Table="[a]" Index="[PK_a]"/>
<Predicate><ScalarOperator ScalarString="[d].[dbo].[a].[ativo]=(1)"/></Predicate></IndexScan></RelOp>
<RelOp NodeId="2" PhysicalOp="Index Seek" LogicalOp="Index Seek" EstimateRows="1" EstimatedTotalSubtreeCost="0.003">
<IndexScan><Object Database="[d]" Schema="[dbo]" Table="[b]" Index="[IX_b]"/></IndexScan></RelOp>
</NestedLoops></RelOp></QueryPlan></StmtSimple></Statements></Batch></BatchSequence></ShowPlanXML>`;

describe("parseSqlServerPlan", () => {
  const p = parseSqlServerPlan(PLAN)!;
  it("lê a raiz e a árvore", () => {
    expect(p.root.physicalOp).toBe("Nested Loops");
    expect(p.root.logicalOp).toBe("Inner Join");
    expect(p.root.children.map((c) => c.physicalOp)).toEqual(["Clustered Index Scan", "Index Seek"]);
  });
  it("custos e linhas estimadas", () => {
    expect(p.statementCost).toBe(1.25);
    expect(p.statementEstRows).toBe(120);
    expect(p.root.children[0].estRows).toBe(500);
    expect(p.root.children[1].subtreeCost).toBe(0.003);
  });
  it("soma as linhas reais entre as threads", () => expect(p.root.actualRows).toBe(120));
  it("nó sem estatística de execução não tem linhas reais", () => expect(p.root.children[0].actualRows).toBeUndefined());
  it("objeto e índice sem colchetes", () => {
    expect(p.root.children[0].object).toBe("dbo.a");
    expect(p.root.children[0].index).toBe("PK_a");
  });
  it("predicado do operador", () => expect(p.root.children[0].predicate).toBe("[d].[dbo].[a].[ativo]=(1)"));
  it("marca varredura completa, não seek", () => {
    expect(p.root.children[0].scan).toBe(true);
    expect(p.root.children[1].scan).toBe(false);
    expect(hasScan(p.root)).toBe(true);
  });
  it("índice ausente sugerido", () => expect(p.missingIndexes).toEqual(["b (a_id, valor)"]));
  it("avisos do plano", () => expect(p.warnings).toContain("PlanAffectingConvert"));
  it("resumo", () => expect(msPlanSummary(p)).toMatchObject({ estCost: 1.25, estRows: 120, actualRows: 120, spill: false }));
});

describe("parseSqlServerPlan — bordas", () => {
  it("texto vazio e XML inválido", () => {
    expect(parseSqlServerPlan("")).toBeNull();
    expect(parseSqlServerPlan("<a><b></a>")).toBeNull();
  });
  it("XML sem RelOp", () => expect(parseSqlServerPlan(`<ShowPlanXML ${NS}/>`)).toBeNull());
  it("com vários statements escolhe o mais caro", () => {
    const stmt = (cost: string, op: string) =>
      `<StmtSimple StatementSubTreeCost="${cost}"><QueryPlan><RelOp PhysicalOp="${op}" LogicalOp="${op}" EstimateRows="1" EstimatedTotalSubtreeCost="${cost}"><Top/></RelOp></QueryPlan></StmtSimple>`;
    const xml = `<ShowPlanXML ${NS}><BatchSequence><Batch><Statements>${stmt("0.1", "Barato")}${stmt("9", "Caro")}</Statements></Batch></BatchSequence></ShowPlanXML>`;
    expect(parseSqlServerPlan(xml)!.root.physicalOp).toBe("Caro");
  });
  it("spill para o tempdb entra no resumo", () => {
    const xml = `<ShowPlanXML ${NS}><StmtSimple StatementSubTreeCost="1"><QueryPlan><Warnings><SpillToTempDb/></Warnings><RelOp PhysicalOp="Sort" LogicalOp="Sort" EstimateRows="1" EstimatedTotalSubtreeCost="1"><Sort/></RelOp></QueryPlan></StmtSimple></ShowPlanXML>`;
    expect(msPlanSummary(parseSqlServerPlan(xml)!).spill).toBe(true);
  });
});

const outcome = (rows: unknown[][][]): QueryOutcome =>
  ({ result_sets: rows.map((r) => ({ columns: [], rows: r, truncated: false })), elapsed_ms: 1, messages: [], reconnected: false }) as unknown as QueryOutcome;

describe("findPlanXml", () => {
  it("acha o XML mesmo depois de outros resultados", () => {
    expect(findPlanXml(outcome([[["a"]], [[PLAN]]]))).toBe(PLAN);
  });
  it("ignora células que não são plano", () => expect(findPlanXml(outcome([[["<x/>"], [null]]]))).toBeNull());
  it("sem resultados", () => expect(findPlanXml(outcome([]))).toBeNull());
});

describe("runSqlServerPlan", () => {
  it("estimado: liga SHOWPLAN_XML, roda a query sem ';' final e desliga", async () => {
    const exec = vi.fn(async (sql: string) => (sql.startsWith("select") ? outcome([[[PLAN]]]) : outcome([])));
    await expect(runSqlServerPlan(exec, "estimated", "select 1;;")).resolves.toBe(PLAN);
    expect(exec.mock.calls.map((c) => c[0])).toEqual(["SET SHOWPLAN_XML ON", "select 1", "SET SHOWPLAN_XML OFF"]);
  });
  it("real: usa STATISTICS XML", async () => {
    const exec = vi.fn(async (sql: string) => (sql.startsWith("select") ? outcome([[["1"]], [[PLAN]]]) : outcome([])));
    await runSqlServerPlan(exec, "analyze", "select 1");
    expect(exec.mock.calls[0][0]).toBe("SET STATISTICS XML ON");
    expect(exec.mock.calls[2][0]).toBe("SET STATISTICS XML OFF");
  });
  it("desliga o showplan mesmo quando a query falha", async () => {
    const exec = vi.fn(async (sql: string) => {
      if (sql.startsWith("select")) throw new Error("sintaxe");
      return outcome([]);
    });
    await expect(runSqlServerPlan(exec, "estimated", "select x")).rejects.toThrow("sintaxe");
    expect(exec.mock.calls[exec.mock.calls.length - 1][0]).toBe("SET SHOWPLAN_XML OFF");
  });
  it("sem plano na resposta, erro claro (e ainda desliga)", async () => {
    const exec = vi.fn(async (_sql: string) => outcome([]));
    await expect(runSqlServerPlan(exec, "estimated", "select 1")).rejects.toThrow(/execution plan/);
    expect(exec.mock.calls[exec.mock.calls.length - 1][0]).toBe("SET SHOWPLAN_XML OFF");
  });
  it("falha ao desligar não esconde o erro/resultado", async () => {
    const exec = vi.fn(async (sql: string) => {
      if (sql.endsWith("OFF")) throw new Error("off");
      return sql.startsWith("select") ? outcome([[[PLAN]]]) : outcome([]);
    });
    await expect(runSqlServerPlan(exec, "estimated", "select 1")).resolves.toBe(PLAN);
  });
});

describe("leituras, CPU e tempo (plano real)", () => {
  const rt = (rows: number, l: number, ph: number, cpu: number, ms: number, thread = 0) =>
    `<RunTimeCountersPerThread Thread="${thread}" ActualRows="${rows}" ActualLogicalReads="${l}" ActualPhysicalReads="${ph}" ActualCPUms="${cpu}" ActualElapsedms="${ms}"/>`;
  const xml = `<ShowPlanXML ${NS}><StmtSimple StatementSubTreeCost="2"><QueryPlan>
<RelOp PhysicalOp="Nested Loops" LogicalOp="Inner Join" EstimateRows="1" EstimatedTotalSubtreeCost="2"><RunTimeInformation>${rt(5, 0, 0, 1, 40)}</RunTimeInformation>
<NestedLoops>
<RelOp PhysicalOp="Index Seek" LogicalOp="Index Seek" EstimateRows="1" EstimatedTotalSubtreeCost="1"><RunTimeInformation>${rt(5, 10, 2, 3, 5, 0)}${rt(0, 5, 1, 2, 9, 1)}</RunTimeInformation><IndexScan><Object Table="[t]" Index="[i]"/></IndexScan></RelOp>
<RelOp PhysicalOp="Clustered Index Scan" LogicalOp="Clustered Index Scan" EstimateRows="1" EstimatedTotalSubtreeCost="1"><RunTimeInformation>${rt(5, 100, 0, 7, 20)}</RunTimeInformation><IndexScan><Object Table="[u]"/></IndexScan></RelOp>
</NestedLoops></RelOp></QueryPlan></StmtSimple></ShowPlanXML>`;
  const p = parseSqlServerPlan(xml)!;
  it("soma as threads de um operador", () => {
    const seek = p.root.children[0];
    expect([seek.logicalReads, seek.physicalReads, seek.cpuMs]).toEqual([15, 3, 5]);
  });
  it("o tempo do operador é o da thread mais lenta", () => expect(p.root.children[0].elapsedMs).toBe(9));
  it("o sumário soma as leituras e a CPU de todos os operadores", () => {
    expect(msPlanSummary(p)).toMatchObject({ logicalReads: 115, physicalReads: 3, cpuMs: 13 });
  });
  it("o tempo de execução vem do operador raiz", () => expect(msPlanSummary(p).execMs).toBe(40));
  it("plano estimado não tem leituras nem CPU", () => {
    const est = parseSqlServerPlan(PLAN)!;
    expect(msPlanSummary(est)).toMatchObject({ logicalReads: undefined, physicalReads: undefined, cpuMs: undefined });
  });
  it("versões antigas sem contadores de leitura ficam sem o dado (não zero)", () => {
    const old = `<ShowPlanXML ${NS}><StmtSimple StatementSubTreeCost="1"><QueryPlan><RelOp PhysicalOp="Sort" LogicalOp="Sort" EstimateRows="1" EstimatedTotalSubtreeCost="1"><RunTimeInformation><RunTimeCountersPerThread Thread="0" ActualRows="3"/></RunTimeInformation><Sort/></RelOp></QueryPlan></StmtSimple></ShowPlanXML>`;
    const s = msPlanSummary(parseSqlServerPlan(old)!);
    expect(s.logicalReads).toBeUndefined();
    expect(s.actualRows).toBe(3);
  });
});

describe("operadores com MemoryFractions (Sort, Hash)", () => {
  const XML = `<ShowPlanXML ${NS} Version="1.6"><BatchSequence><Batch><Statements><StmtSimple StatementSubTreeCost="2"><QueryPlan>
<RelOp NodeId="0" PhysicalOp="Parallelism" LogicalOp="Gather Streams" EstimateRows="10" EstimatedTotalSubtreeCost="2"><OutputList/>
<RunTimeInformation><RunTimeCountersPerThread Thread="0" ActualRows="10"/></RunTimeInformation>
<Parallelism><RelOp NodeId="1" PhysicalOp="Sort" LogicalOp="Sort" EstimateRows="10" EstimatedTotalSubtreeCost="1.9"><OutputList/>
<MemoryFractions Input="0.5" Output="1"/><RunTimeInformation><RunTimeCountersPerThread Thread="1" ActualRows="10"/></RunTimeInformation>
<Sort><RelOp NodeId="2" PhysicalOp="Hash Match" LogicalOp="Inner Join" EstimateRows="10" EstimatedTotalSubtreeCost="1.5"><OutputList/>
<MemoryFractions Input="0.2" Output="0.2"/><RunTimePartitionSummary/><Hash>
<RelOp NodeId="3" PhysicalOp="Table Scan" LogicalOp="Table Scan" EstimateRows="5" EstimatedTotalSubtreeCost="0.5"><TableScan><Object Schema="[dbo]" Table="[a]"/></TableScan></RelOp>
<RelOp NodeId="4" PhysicalOp="Table Scan" LogicalOp="Table Scan" EstimateRows="5" EstimatedTotalSubtreeCost="0.5"><TableScan><Object Schema="[dbo]" Table="[b]"/></TableScan></RelOp>
</Hash></RelOp></Sort></RelOp></Parallelism></RelOp></QueryPlan></StmtSimple></Statements></Batch></BatchSequence></ShowPlanXML>`;
  it("não perde os filhos do Sort/Hash", () => {
    const r = parseSqlServerPlan(XML)!.root;
    const sort = r.children[0];
    expect(sort.physicalOp).toBe("Sort");
    expect(sort.children[0].physicalOp).toBe("Hash Match");
    expect(sort.children[0].children.map((c) => c.object)).toEqual(["dbo.a", "dbo.b"]);
  });
});
