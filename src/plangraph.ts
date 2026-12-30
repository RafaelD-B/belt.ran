// Modelo único do plano de execução para a visão em grafo. Cada engine tem um adaptador que converte o
// seu formato (JSON do Postgres/MySQL, XML do SQL Server, texto do ClickHouse/MySQL ANALYZE) neste
// modelo; o desenho (layout + componente) não sabe de qual engine veio.

import { parsePgPlan } from "./explain";
import type { PgPlanNode } from "./explain";
import { parseSqlServerPlan } from "./sqlserverplan";
import type { MsPlanNode } from "./sqlserverplan";
import type { DriverKind } from "./types";

export interface GraphNode {
  id: string;
  /** Operador («Hash Join», «Index Seek»…). */
  title: string;
  /** Objeto acessado («dbo.pedidos · ix_cliente»). */
  subtitle?: string;
  /** Alertas curtos: «scan», «spill», «estimativa fora». */
  badges: Array<"scan" | "spill" | "estimate">;
  /** Linhas reais (quando há) e estimadas. */
  rows?: number;
  estRows?: number;
  /** Tempo real do nó (inclui os filhos) e só dele. */
  timeMs?: number;
  selfTimeMs?: number;
  /** Custo do nó (inclui os filhos) e só dele. */
  cost?: number;
  selfCost?: number;
  loops?: number;
  details: Array<[string, string]>;
  children: GraphNode[];
  /** 0..1: fatia do tempo (ou do custo) gasta só neste nó. Preenchido por `finalize`. */
  heat: number;
}

export interface GraphPlan {
  root: GraphNode;
  /** O «calor» vem de tempo real (true) ou de custo estimado (false). */
  byTime: boolean;
}

type Draft = Omit<GraphNode, "id" | "heat" | "children" | "badges" | "details"> &
  Partial<Pick<GraphNode, "badges" | "details">> & { children?: Draft[] };

const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" ? Number(v) : (v as number);
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

const fmt = (n: number) => (Math.abs(n) >= 100 ? String(Math.round(n)) : String(Math.round(n * 100) / 100));

/** Estimativa do otimizador muito longe do real (≥10×) — o clássico sinal de estatística velha. */
function misestimated(est?: number, actual?: number): boolean {
  if (est == null || actual == null) return false;
  const a = Math.max(actual, 1);
  const e = Math.max(est, 1);
  return a / e >= 10 || e / a >= 10;
}

/** Calor = tempo próprio sobre o tempo da raiz; sem tempo real, custo próprio sobre o custo da raiz. */
function finalize(draft: Draft): GraphPlan {
  let seq = 0;
  const walk = (d: Draft): GraphNode => {
    const children = (d.children ?? []).map(walk);
    const badges = [...(d.badges ?? [])];
    if (misestimated(d.estRows, d.rows) && !badges.includes("estimate")) badges.push("estimate");
    return { ...d, id: `n${seq++}`, badges, details: d.details ?? [], children, heat: 0 };
  };
  const root = walk(draft);
  const byTime = root.timeMs != null && root.timeMs > 0;
  const total = byTime ? root.timeMs! : root.cost ?? 0;
  const heat = (n: GraphNode) => {
    const own = byTime ? n.selfTimeMs : n.selfCost;
    n.heat = total > 0 && own != null ? Math.max(0, Math.min(1, own / total)) : 0;
    n.children.forEach(heat);
  };
  heat(root);
  return { root, byTime };
}

const subtract = (total: number | undefined, kids: Array<number | undefined>): number | undefined =>
  total == null ? undefined : Math.max(0, total - kids.reduce<number>((s, k) => s + (k ?? 0), 0));

/* ---------------------------- PostgreSQL ---------------------------- */

function fromPgNode(n: PgPlanNode): Draft {
  const kids = n.children.map(fromPgNode);
  const details: Array<[string, string]> = [];
  if (n.joinType) details.push(["Join", n.joinType]);
  if (n.condition) details.push(["Cond", n.condition]);
  if (n.sharedHit != null) details.push(["Shared hit", String(n.sharedHit)]);
  if (n.sharedRead != null) details.push(["Shared read", String(n.sharedRead)]);
  if (n.tempWritten) details.push(["Temp written", String(n.tempWritten)]);
  const badges: Draft["badges"] = [];
  if (/Seq Scan/.test(n.nodeType) && (n.actualRows ?? n.planRows) > 1000) badges.push("scan");
  // Os blocos temporários são cumulativos: só marca o nó que gravou mais do que a soma dos filhos.
  const ownTemp = (n.tempWritten ?? 0) - n.children.reduce((sum, c) => sum + (c.tempWritten ?? 0), 0);
  if (n.sortSpaceType === "Disk" || ownTemp > 0) badges.push("spill");
  return {
    title: n.nodeType + (n.joinType && n.joinType !== "Inner" ? ` (${n.joinType})` : ""),
    subtitle: [n.relation, n.indexName].filter(Boolean).join(" · ") || undefined,
    badges,
    rows: n.actualRows != null ? n.actualRows * (n.loops ?? 1) : undefined,
    estRows: n.planRows,
    timeMs: n.actualTimeMs,
    selfTimeMs: subtract(n.actualTimeMs, kids.map((k) => k.timeMs)),
    cost: n.totalCost,
    selfCost: subtract(n.totalCost, kids.map((k) => k.cost)),
    loops: n.loops,
    details,
    children: kids,
  };
}

/* ----------------------------- SQL Server --------------------------- */

function fromMsNode(n: MsPlanNode): Draft {
  const kids = n.children.map(fromMsNode);
  const details: Array<[string, string]> = [];
  if (n.logicalOp && n.logicalOp !== n.physicalOp) details.push(["Logical", n.logicalOp]);
  if (n.predicate) details.push(["Predicate", n.predicate]);
  if (n.logicalReads != null) details.push(["Logical reads", String(n.logicalReads)]);
  if (n.physicalReads) details.push(["Physical reads", String(n.physicalReads)]);
  if (n.cpuMs != null) details.push(["CPU", `${fmt(n.cpuMs)} ms`]);
  return {
    title: n.physicalOp,
    subtitle: [n.object, n.index].filter(Boolean).join(" · ") || undefined,
    badges: n.scan && n.estRows > 1000 ? ["scan"] : [],
    rows: n.actualRows,
    estRows: n.estRows,
    timeMs: n.elapsedMs,
    selfTimeMs: subtract(n.elapsedMs, kids.map((k) => k.timeMs)),
    cost: n.subtreeCost,
    selfCost: subtract(n.subtreeCost, kids.map((k) => k.cost)),
    details,
    children: kids,
  };
}

/* ------------------------------- MySQL ------------------------------ */

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);

const MY_ACCESS: Record<string, string> = {
  ALL: "Table scan",
  index: "Index scan",
  range: "Index range scan",
  ref: "Index lookup",
  eq_ref: "Unique index lookup",
  ref_or_null: "Index lookup (+NULL)",
  const: "Constant row",
  system: "Constant row",
  fulltext: "Fulltext search",
  index_merge: "Index merge",
  unique_subquery: "Subquery lookup",
  index_subquery: "Subquery lookup",
};
const MY_OPS: Record<string, string> = {
  ordering_operation: "Sort",
  grouping_operation: "Group",
  duplicates_removal: "Distinct",
  windowing: "Window",
  buffer_result: "Buffer",
};

function myTable(t: Json): Draft {
  const cost = isObj(t.cost_info) ? t.cost_info : {};
  const read = num(cost.read_cost) ?? 0;
  const evalC = num(cost.eval_cost) ?? 0;
  const access = String(t.access_type ?? "");
  const details: Array<[string, string]> = [];
  if (t.attached_condition) details.push(["Condition", String(t.attached_condition)]);
  if (t.index_condition) details.push(["Index cond", String(t.index_condition)]);
  if (Array.isArray(t.possible_keys)) details.push(["Possible keys", t.possible_keys.join(", ")]);
  if (t.filtered != null) details.push(["Filtered", `${t.filtered}%`]);
  if (Array.isArray(t.used_key_parts)) details.push(["Key parts", t.used_key_parts.join(", ")]);
  const children: Draft[] = [];
  if (isObj(t.materialized_from_subquery) && isObj(t.materialized_from_subquery.query_block)) {
    children.push(myBlock("Materialized subquery", t.materialized_from_subquery.query_block));
  }
  const rowsOut = num(t.rows_produced_per_join);
  const examined = num(t.rows_examined_per_scan);
  return {
    title: MY_ACCESS[access] ?? access ?? "Table",
    subtitle: [t.table_name, t.key].filter(Boolean).join(" · ") || undefined,
    badges: access === "ALL" && (examined ?? 0) > 1000 ? ["scan"] : [],
    estRows: rowsOut ?? examined,
    cost: num(cost.prefix_cost),
    selfCost: read + evalC,
    details,
    children,
  };
}

function myBlock(title: string, o: Json): Draft {
  const children: Draft[] = [];
  const details: Array<[string, string]> = [];
  if (o.using_filesort) details.push(["Filesort", "yes"]);
  if (o.using_temporary_table) details.push(["Temporary table", "yes"]);
  for (const [k, v] of Object.entries(o)) {
    if (k === "nested_loop" && Array.isArray(v)) {
      children.push({
        title: "Nested loop",
        badges: [],
        details: [],
        children: v.filter(isObj).map((x) => (isObj(x.table) ? myTable(x.table) : myBlock("Block", x))),
        // O custo próprio mora nas tabelas; o laço em si não soma nada.
        selfCost: 0,
      });
    } else if (k === "table" && isObj(v)) children.push(myTable(v));
    else if (MY_OPS[k] && isObj(v)) children.push(myBlock(MY_OPS[k], v));
    else if (k === "union_result" && isObj(v)) {
      const specs = Array.isArray(v.query_specifications) ? v.query_specifications : [];
      children.push({
        title: "Union",
        subtitle: v.table_name ? String(v.table_name) : undefined,
        badges: [],
        details: [],
        selfCost: 0,
        children: specs.filter(isObj).map((s) => myBlock("Query", s)),
      });
    } else if (k === "attached_subqueries" && Array.isArray(v)) {
      for (const s of v) if (isObj(s) && isObj(s.query_block)) children.push(myBlock("Subquery", s.query_block));
    } else if (k === "materialized_from_subquery" && isObj(v) && isObj(v.query_block)) {
      children.push(myBlock("Materialized subquery", v.query_block));
    }
  }
  const qc = isObj(o.cost_info) ? num(o.cost_info.query_cost) : undefined;
  return { title, badges: [], details, cost: qc, selfCost: 0, children };
}

/** EXPLAIN FORMAT=JSON do MySQL. */
function fromMyJson(raw: string): Draft | null {
  try {
    const j = JSON.parse(raw) as Json;
    if (!isObj(j.query_block)) return null;
    const root = myBlock("Query", j.query_block);
    // Custo total da raiz: o `query_cost`; os de baixo ficam como estão.
    return root;
  } catch {
    return null;
  }
}

/** EXPLAIN ANALYZE do MySQL: árvore em texto, `-> operador  (cost=… rows=…) (actual time=a..b rows=n loops=k)`. */
function fromMyText(raw: string): Draft | null {
  const lines = raw.split("\n").filter((l) => /^\s*->/.test(l));
  if (!lines.length) return null;
  type Item = { indent: number; d: Draft };
  const stack: Item[] = [];
  let root: Draft | null = null;
  for (const line of lines) {
    const indent = line.indexOf("->");
    const body = line.slice(indent + 2).trim();
    const metaAt = body.search(/\s+\(cost=|\s+\(never executed\)|\s+\(actual time=/);
    const head = (metaAt >= 0 ? body.slice(0, metaAt) : body).trim();
    const m = (re: RegExp) => body.match(re);
    const cost = num(m(/cost=([\d.]+)/)?.[1]);
    const estRows = num(m(/\(cost=[^)]*?rows=([\d.]+)/)?.[1]);
    const act = m(/actual time=([\d.]+)\.\.([\d.]+) rows=([\d.]+) loops=(\d+)/);
    const loops = act ? Number(act[4]) : undefined;
    const timeMs = act ? Number(act[2]) * (loops ?? 1) : undefined;
    const on = head.match(/^(.*?) on (\S+)(.*)$/);
    const colon = head.indexOf(":");
    const d: Draft = {
      title: on ? on[1] : colon > 0 ? head.slice(0, colon) : head,
      subtitle: on ? `${on[2]}${on[3]}`.trim() : colon > 0 ? head.slice(colon + 1).trim() : undefined,
      badges: /^Table scan|^Full/i.test(head) && (estRows ?? 0) > 1000 ? ["scan"] : [],
      rows: act ? Number(act[3]) * (loops ?? 1) : undefined,
      estRows,
      timeMs,
      cost,
      loops,
      details: head.includes(":") ? [["Detail", head.slice(head.indexOf(":") + 1).trim()]] : [],
      children: [],
    };
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    if (stack.length) stack[stack.length - 1].d.children!.push(d);
    else if (!root) root = d;
    stack.push({ indent, d });
  }
  if (!root) return null;
  const fill = (d: Draft) => {
    (d.children ?? []).forEach(fill);
    d.selfTimeMs = subtract(d.timeMs, (d.children ?? []).map((k) => k.timeMs));
    d.selfCost = subtract(d.cost, (d.children ?? []).map((k) => k.cost));
  };
  fill(root);
  return root;
}

/* ----------------------------- ClickHouse --------------------------- */

const CH_NODE = /^[A-Z][A-Za-z0-9]*( \(.*\))?$/;

/** EXPLAIN do ClickHouse: linhas indentadas (2 espaços por nível); com `actions = 1` vêm também linhas
 *  «Chave: valor» no mesmo recuo do nó, que viram detalhes dele. */
function fromChText(raw: string): Draft | null {
  const lines = raw.split("\n").filter((l) => l.trim() !== "");
  type Item = { indent: number; d: Draft };
  const stack: Item[] = [];
  let root: Draft | null = null;
  let block: { indent: number } | null = null; // bloco «Indexes:» (linhas mais fundas são parte da propriedade)
  let last: Draft | null = null;
  for (const line of lines) {
    const indent = line.length - line.trimStart().length;
    const text = line.trim();
    if (block) {
      if (indent > block.indent) {
        if (last) last.details!.push(["", text]);
        continue;
      }
      block = null;
    }
    if (!CH_NODE.test(text)) {
      // propriedade do último nó
      if (last) {
        const i = text.indexOf(":");
        if (i > 0) last.details!.push([text.slice(0, i), text.slice(i + 1).trim()]);
        else last.details!.push(["", text]);
        if (text.endsWith(":")) block = { indent };
      }
      continue;
    }
    const m = text.match(/^(\S+)(?: \((.*)\))?$/);
    const name = m?.[1] ?? text;
    const arg = m?.[2];
    const d: Draft = {
      title: name,
      subtitle: arg,
      badges: [],
      details: [],
      children: [],
    };
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    if (stack.length) stack[stack.length - 1].d.children!.push(d);
    else if (!root) root = d;
    stack.push({ indent, d });
    last = d;
  }
  if (!root) return null;
  // Poda de partições/granulos vira linhas estimadas e a leitura da tabela entra em destaque.
  const visit = (d: Draft) => {
    const gran = d.details!.find(([k]) => k === "Granules")?.[1].match(/(\d+)\/(\d+)/);
    if (gran) {
      d.estRows = undefined;
      const read = Number(gran[1]);
      const total = Number(gran[2]);
      if (total > 0 && read === total && total > 100) d.badges = ["scan"];
    }
    (d.children ?? []).forEach(visit);
  };
  visit(root);
  return root;
}

/* -------------------------------- API ------------------------------- */

/** Converte o texto cru do plano da engine no modelo do grafo; null se a engine/formato não tiver adaptador. */
export function toGraphPlan(driver: DriverKind, raw: string): GraphPlan | null {
  let draft: Draft | null = null;
  if (driver === "postgres") {
    const p = parsePgPlan(raw);
    draft = p ? fromPgNode(p.root) : null;
  } else if (driver === "sqlserver") {
    const p = parseSqlServerPlan(raw);
    draft = p ? fromMsNode(p.root) : null;
  } else if (driver === "mysql") {
    draft = raw.trimStart().startsWith("{") ? fromMyJson(raw) : fromMyText(raw);
  } else if (driver === "clickhouse") {
    draft = fromChText(raw);
  }
  return draft ? finalize(draft) : null;
}

/** Engines que têm visão em grafo. */
export const GRAPH_ENGINES: ReadonlySet<DriverKind> = new Set<DriverKind>(["postgres", "mysql", "sqlserver", "clickhouse"]);

/* ------------------------------- Layout ----------------------------- */

export interface LaidNode {
  node: GraphNode;
  x: number;
  y: number;
  /** Tem filhos que estão recolhidos (e, portanto, escondidos). */
  folded: boolean;
}
export interface LaidEdge {
  from: LaidNode;
  to: LaidNode;
}
export interface GraphLayout {
  nodes: LaidNode[];
  edges: LaidEdge[];
  width: number;
  height: number;
}

export const NODE_W = 208;
export const NODE_H = 66;
const GAP_X = 56;
const GAP_Y = 14;

/** Árvore da esquerda (raiz) para a direita (folhas): folhas empilhadas, pai centralizado nos filhos. */
export function layoutGraph(root: GraphNode, collapsed: ReadonlySet<string>): GraphLayout {
  const nodes: LaidNode[] = [];
  const edges: LaidEdge[] = [];
  let nextRow = 0;
  const place = (n: GraphNode, depth: number): LaidNode => {
    const folded = collapsed.has(n.id) && n.children.length > 0;
    const kids = folded ? [] : n.children.map((c) => place(c, depth + 1));
    let y: number;
    if (kids.length) y = (kids[0].y + kids[kids.length - 1].y) / 2;
    else y = nextRow++ * (NODE_H + GAP_Y);
    const laid: LaidNode = { node: n, x: depth * (NODE_W + GAP_X), y, folded };
    nodes.push(laid);
    for (const k of kids) edges.push({ from: laid, to: k });
    return laid;
  };
  place(root, 0);
  const width = nodes.reduce((m, n) => Math.max(m, n.x + NODE_W), 0);
  const height = nodes.reduce((m, n) => Math.max(m, n.y + NODE_H), 0);
  return { nodes, edges, width, height };
}

/** Espessura da aresta: cresce com o log do nº de linhas (1..9 px). */
export function edgeWidth(rows: number | undefined): number {
  if (rows == null || rows <= 0) return 1;
  return Math.min(9, 1 + Math.log10(rows + 1) * 1.1);
}

/** Número compacto: 1.2K, 3.4M. */
export function compact(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${Math.round(n / 1e3)}K`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}
