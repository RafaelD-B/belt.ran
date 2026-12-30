// Plano de execução do SQL Server (XML do showplan). O estimado (`SET SHOWPLAN_XML ON`) NÃO executa a
// query; o real (`SET STATISTICS XML ON`) executa e acrescenta o plano com linhas reais ao final.
// Ambos valem para a SESSÃO inteira, então sempre voltam a OFF (mesmo se a query falhar).

import type { PlanMode, PlanSummary } from "./explain";
import type { QueryOutcome } from "./types";

export interface MsPlanNode {
  /** Operador físico («Clustered Index Scan», «Hash Match»…). */
  physicalOp: string;
  logicalOp: string;
  /** Tabela/índice alvo, quando o operador acessa um objeto. */
  object?: string;
  index?: string;
  /** Custo estimado da subárvore (unidade do otimizador). */
  subtreeCost: number;
  estRows: number;
  /** Linhas reais somadas entre as threads (só no plano real). */
  actualRows?: number;
  /** Leituras lógicas / físicas, CPU e tempo (ms) do operador, somados entre as threads (plano real, SQL Server 2016 SP1+). */
  logicalReads?: number;
  physicalReads?: number;
  cpuMs?: number;
  elapsedMs?: number;
  /** Predicado/filtro, quando há. */
  predicate?: string;
  /** Operador de varredura completa (tabela/índice inteiro) — o que costuma pedir índice. */
  scan: boolean;
  children: MsPlanNode[];
}

export interface MsPlan {
  root: MsPlanNode;
  /** Custo da instrução inteira (`StatementSubTreeCost`). */
  statementCost?: number;
  statementEstRows?: number;
  /** Índices que o otimizador sugeriu criar (`MissingIndex`), já como «tabela (colunas)». */
  missingIndexes: string[];
  /** Avisos do plano (conversão implícita, spill…), em texto cru do SQL Server. */
  warnings: string[];
}

const num = (v: string | null | undefined): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const elems = (el: Element): Element[] => Array.from(el.children);
const named = (el: Element, name: string): Element[] => elems(el).filter((c) => c.localName === name);

/** Objeto acessado: `[db].[schema].[tabela]` sem colchetes redundantes. */
function objectName(o: Element): string {
  return ["Schema", "Table"].map((a) => o.getAttribute(a)).filter(Boolean).map((s) => s!.replace(/^\[|\]$/g, "")).join(".");
}

function readPredicate(op: Element): string | undefined {
  for (const holder of elems(op)) {
    for (const p of named(holder, "Predicate").concat(named(holder, "SeekPredicates"))) {
      const so = p.getElementsByTagName("*");
      for (const e of Array.from(so)) {
        const s = e.getAttribute("ScalarString");
        if (s) return s;
      }
    }
  }
  return undefined;
}

const NOT_OPERATOR = new Set(["OutputList", "RunTimeInformation", "Warnings", "MemoryFractions", "RunTimePartitionSummary", "InternalInfo"]);

function convert(relOp: Element): MsPlanNode {
  const physicalOp = relOp.getAttribute("PhysicalOp") ?? "";
  const logicalOp = relOp.getAttribute("LogicalOp") ?? "";
  // O operador é o único filho (NestedLoops, IndexScan…); os RelOp filhos moram dentro dele.
  // Os irmãos que NÃO são o operador (Sort/Hash trazem MemoryFractions, paralelos trazem RunTimePartitionSummary…).
  const holder = elems(relOp).find((c) => !NOT_OPERATOR.has(c.localName));
  const children = holder ? named(holder, "RelOp").map(convert) : [];
  const obj = holder ? named(holder, "Object")[0] : undefined;
  let actual: number | undefined;
  let logicalReads: number | undefined;
  let physicalReads: number | undefined;
  let cpuMs: number | undefined;
  let elapsedMs: number | undefined;
  const rt = named(relOp, "RunTimeInformation")[0];
  if (rt) {
    const th = named(rt, "RunTimeCountersPerThread");
    const sum = (attr: string) => (th.some((c) => c.hasAttribute(attr)) ? th.reduce((s, c) => s + num(c.getAttribute(attr)), 0) : undefined);
    actual = th.reduce((s, c) => s + num(c.getAttribute("ActualRows")), 0);
    logicalReads = sum("ActualLogicalReads");
    physicalReads = sum("ActualPhysicalReads");
    cpuMs = sum("ActualCPUms");
    // Threads rodam em paralelo: o tempo do operador é o da mais lenta.
    elapsedMs = th.some((c) => c.hasAttribute("ActualElapsedms")) ? Math.max(...th.map((c) => num(c.getAttribute("ActualElapsedms")))) : undefined;
  }
  return {
    physicalOp,
    logicalOp,
    object: obj ? objectName(obj) || undefined : undefined,
    index: obj?.getAttribute("Index")?.replace(/^\[|\]$/g, "") || undefined,
    subtreeCost: num(relOp.getAttribute("EstimatedTotalSubtreeCost")),
    estRows: num(relOp.getAttribute("EstimateRows")),
    actualRows: actual,
    logicalReads,
    physicalReads,
    cpuMs,
    elapsedMs,
    predicate: readPredicate(relOp),
    scan: /\bScan\b/.test(physicalOp) && !/Seek/.test(physicalOp),
    children,
  };
}

/** Primeiro RelOp de um StmtSimple (a raiz da árvore). */
function firstRelOp(el: Element): Element | null {
  for (const e of Array.from(el.getElementsByTagName("*"))) if (e.localName === "RelOp") return e;
  return null;
}

/** Interpreta o XML do showplan; null se não for um plano (XML inválido, sem RelOp). */
export function parseSqlServerPlan(xml: string): MsPlan | null {
  if (typeof DOMParser === "undefined" || !xml.trim()) return null;
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) return null;
  const all = Array.from(doc.getElementsByTagName("*"));
  const stmts = all.filter((e) => e.localName === "StmtSimple" && firstRelOp(e));
  // Com vários statements no lote, mostra o mais caro.
  const stmt = [...stmts].sort((a, b) => num(b.getAttribute("StatementSubTreeCost")) - num(a.getAttribute("StatementSubTreeCost")))[0];
  const rel = stmt ? firstRelOp(stmt) : all.find((e) => e.localName === "RelOp") ?? null;
  if (!rel) return null;
  const scope = stmt ?? doc.documentElement;
  const missing = Array.from(scope.getElementsByTagName("*"))
    .filter((e) => e.localName === "MissingIndex")
    .map((mi) => {
      const cols = named(mi, "ColumnGroup").flatMap((g) => named(g, "Column").map((c) => c.getAttribute("Name")?.replace(/^\[|\]$/g, "") ?? ""));
      return `${mi.getAttribute("Table")?.replace(/^\[|\]$/g, "") ?? ""} (${cols.filter(Boolean).join(", ")})`;
    });
  const warnings = Array.from(scope.getElementsByTagName("*"))
    .filter((e) => e.localName === "Warnings" || e.localName === "PlanAffectingConvert" || e.localName === "SpillToTempDb")
    .map((e) => (e.localName === "Warnings" ? Array.from(e.children).map((c) => c.localName).join(", ") : e.localName))
    .filter(Boolean);
  return {
    root: convert(rel),
    statementCost: stmt ? num(stmt.getAttribute("StatementSubTreeCost")) : undefined,
    statementEstRows: stmt ? num(stmt.getAttribute("StatementEstRows")) : undefined,
    missingIndexes: missing,
    warnings: [...new Set(warnings)],
  };
}

function sumNodes(n: MsPlanNode, pick: (x: MsPlanNode) => number | undefined): number | undefined {
  const own = pick(n);
  const kids = n.children.map((c) => sumNodes(c, pick));
  const all = [own, ...kids].filter((v): v is number => v !== undefined);
  return all.length ? all.reduce((a, b) => a + b, 0) : undefined;
}

export function msPlanSummary(p: MsPlan): PlanSummary {
  return {
    estCost: p.statementCost ?? p.root.subtreeCost,
    estRows: p.statementEstRows ?? p.root.estRows,
    actualRows: p.root.actualRows,
    // O operador raiz acumula o tempo da subárvore; as leituras e a CPU são por operador, então soma.
    execMs: p.root.elapsedMs,
    cpuMs: sumNodes(p.root, (n) => n.cpuMs),
    logicalReads: sumNodes(p.root, (n) => n.logicalReads),
    physicalReads: sumNodes(p.root, (n) => n.physicalReads),
    spill: p.warnings.includes("SpillToTempDb"),
  };
}

/** Algum nó faz varredura completa? */
export function hasScan(n: MsPlanNode): boolean {
  return n.scan || n.children.some(hasScan);
}

type Exec = (sql: string) => Promise<QueryOutcome>;

/** Acha o XML do plano nos resultados (a coluna começa com `<ShowPlanXML`). */
export function findPlanXml(outcome: QueryOutcome): string | null {
  for (const rs of [...outcome.result_sets].reverse()) {
    for (const row of rs.rows) {
      const cell = row[0];
      if (typeof cell === "string" && cell.trimStart().startsWith("<ShowPlanXML")) return cell;
    }
  }
  return null;
}

/** Liga o showplan na sessão, roda a query e SEMPRE desliga. Devolve o XML do plano. */
export async function runSqlServerPlan(exec: Exec, mode: PlanMode, sql: string): Promise<string> {
  const flag = mode === "analyze" ? "STATISTICS XML" : "SHOWPLAN_XML";
  await exec(`SET ${flag} ON`);
  try {
    const out = await exec(sql.trim().replace(/;+\s*$/, ""));
    const xml = findPlanXml(out);
    if (!xml) throw new Error("SQL Server did not return an execution plan");
    return xml;
  } finally {
    await exec(`SET ${flag} OFF`).catch(() => {});
  }
}
