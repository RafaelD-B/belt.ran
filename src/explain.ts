import type { DriverKind, QueryOutcome } from "./types";
import { runSqlServerPlan } from "./sqlserverplan";

export type PlanMode = "estimated" | "analyze";

/** Monta o comando EXPLAIN nativo de cada engine. */
export function explainSql(driver: DriverKind, mode: PlanMode, sql: string): string {
  const clean = sql.trim().replace(/;+\s*$/, "");
  if (driver === "postgres") {
    return mode === "analyze"
      ? `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${clean}`
      : `EXPLAIN (FORMAT JSON) ${clean}`;
  }
  if (driver === "clickhouse") {
    // EXPLAIN não executa a query; devolve o plano em linhas de texto.
    return mode === "analyze" ? `EXPLAIN actions = 1 ${clean}` : `EXPLAIN ${clean}`;
  }
  if (driver === "doris") {
    // Doris não aceita FORMAT=JSON; o plano vem em texto (como o ClickHouse).
    // VERBOSE dá mais detalhe sem executar a query.
    return mode === "analyze" ? `EXPLAIN VERBOSE ${clean}` : `EXPLAIN ${clean}`;
  }
  if (driver === "sqlite") {
    // SQLite: plano em texto (não tem FORMAT=JSON nem ANALYZE de plano).
    return `EXPLAIN QUERY PLAN ${clean}`;
  }
  return mode === "analyze"
    ? `EXPLAIN ANALYZE ${clean}`
    : `EXPLAIN FORMAT=JSON ${clean}`;
}

/** Executa o plano do engine e devolve o texto cru (JSON/linhas/XML). O SQL Server precisa de mais de
 *  um passo (liga o showplan da sessão, roda, desliga), então o roteamento mora aqui. */
export async function explainRaw(
  driver: DriverKind,
  mode: PlanMode,
  sql: string,
  exec: (sql: string) => Promise<QueryOutcome>,
): Promise<string> {
  if (driver === "sqlserver") return runSqlServerPlan(exec, mode, sql);
  const outcome = await exec(explainSql(driver, mode, sql));
  return (outcome.result_sets[0]?.rows ?? []).map((r) => r[0] ?? "").join("\n");
}

/* ---------------- Modelo do plano do Postgres ---------------------- */

export interface PgPlanNode {
  nodeType: string;
  relation?: string;
  indexName?: string;
  joinType?: string;
  condition?: string;
  totalCost: number;
  planRows: number;
  actualTimeMs?: number;
  actualRows?: number;
  loops?: number;
  /** Buffers (cumulativos no nó): blocos no cache / lidos do disco / temp escritos. */
  sharedHit?: number;
  sharedRead?: number;
  tempWritten?: number;
  /** "Disk" quando um sort/hash derramou em disco. */
  sortSpaceType?: string;
  children: PgPlanNode[];
}

export interface PgPlan {
  root: PgPlanNode;
  planningTimeMs?: number;
  executionTimeMs?: number;
}

interface RawPgNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Join Type"?: string;
  Filter?: string;
  "Index Cond"?: string;
  "Hash Cond"?: string;
  "Merge Cond"?: string;
  "Total Cost": number;
  "Plan Rows": number;
  "Actual Total Time"?: number;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
  "Temp Written Blocks"?: number;
  "Sort Space Type"?: string;
  Plans?: RawPgNode[];
}

function convertPgNode(raw: RawPgNode): PgPlanNode {
  return {
    nodeType: raw["Node Type"],
    relation: raw["Relation Name"],
    indexName: raw["Index Name"],
    joinType: raw["Join Type"],
    condition: raw["Index Cond"] ?? raw["Hash Cond"] ?? raw["Merge Cond"] ?? raw.Filter,
    totalCost: raw["Total Cost"],
    planRows: raw["Plan Rows"],
    actualTimeMs:
      raw["Actual Total Time"] != null
        ? raw["Actual Total Time"] * (raw["Actual Loops"] ?? 1)
        : undefined,
    actualRows: raw["Actual Rows"],
    loops: raw["Actual Loops"],
    sharedHit: raw["Shared Hit Blocks"],
    sharedRead: raw["Shared Read Blocks"],
    tempWritten: raw["Temp Written Blocks"],
    sortSpaceType: raw["Sort Space Type"],
    children: (raw.Plans ?? []).map(convertPgNode),
  };
}

/** Algum nó do plano derramou em disco (sort/hash externo)? */
function spilledToDisk(node: PgPlanNode): boolean {
  if (node.sortSpaceType === "Disk" || (node.tempWritten ?? 0) > 0) return true;
  return node.children.some(spilledToDisk);
}

export function parsePgPlan(raw: string): PgPlan | null {
  try {
    const arr = JSON.parse(raw);
    const entry = Array.isArray(arr) ? arr[0] : arr;
    return {
      root: convertPgNode(entry.Plan),
      planningTimeMs: entry["Planning Time"],
      executionTimeMs: entry["Execution Time"],
    };
  } catch {
    return null;
  }
}

/* ------------------- Sumário para os cards de estimativa ---------------- */

/** Números-chave do plano, para a faixa de estimativa (custo/linhas/tempo). */
export interface PlanSummary {
  /** Custo estimado do nó raiz (unidade abstrata do planejador). */
  estCost?: number;
  /** Linhas estimadas pelo planejador. */
  estRows?: number;
  /** Linhas reais (só no modo ANALYZE). */
  actualRows?: number;
  /** Tempo de planejamento em ms (PG ANALYZE). */
  planningMs?: number;
  /** Tempo de execução em ms (PG ANALYZE). */
  execMs?: number;
  /** Blocos servidos do cache (PG ANALYZE + BUFFERS) — "leituras lógicas". */
  sharedHit?: number;
  /** Blocos lidos do disco (PG ANALYZE + BUFFERS) — "leituras físicas". */
  sharedRead?: number;
  /** Leituras lógicas / físicas de página (SQL Server, plano real) e CPU em ms. */
  logicalReads?: number;
  physicalReads?: number;
  cpuMs?: number;
  /** Algum sort/hash derramou em disco (spill). */
  spill?: boolean;
}

export function pgPlanSummary(plan: PgPlan): PlanSummary {
  return {
    estCost: plan.root.totalCost,
    estRows: plan.root.planRows,
    actualRows: plan.root.actualRows,
    planningMs: plan.planningTimeMs,
    execMs: plan.executionTimeMs,
    // buffers são cumulativos: o nó raiz carrega o total da query
    sharedHit: plan.root.sharedHit,
    sharedRead: plan.root.sharedRead,
    spill: spilledToDisk(plan.root),
  };
}

/** Sumário do EXPLAIN FORMAT=JSON do MySQL (query_cost do bloco raiz). */
export function parseMyPlanSummary(raw: string): PlanSummary | null {
  try {
    const j = JSON.parse(raw);
    const qb = j.query_block;
    if (!qb) return null;
    const cost = qb.cost_info?.query_cost;
    const est = cost != null ? Number(cost) : undefined;
    return { estCost: Number.isFinite(est) ? est : undefined };
  } catch {
    return null;
  }
}
