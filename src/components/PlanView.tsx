import { useMemo, useState } from "react";
import { parsePgPlan, parseMyPlanSummary, pgPlanSummary } from "../explain";
import type { PgPlanNode, PlanMode, PlanSummary } from "../explain";
import { msPlanSummary, parseSqlServerPlan } from "../sqlserverplan";
import type { MsPlan, MsPlanNode } from "../sqlserverplan";
import type { DriverKind } from "../types";
import { fmtNumber, t, tn } from "../i18n";
import { toGraphPlan } from "../plangraph";
import { PlanGraph } from "./PlanGraph";

const intFmt = (n: number) => fmtNumber(Math.round(n));

/** Sumário do plano por engine (PG do nó raiz; MySQL do query_cost). Puro. */
export function computeSummary(driver: DriverKind, raw: string): PlanSummary | null {
  if (driver === "postgres") {
    const p = parsePgPlan(raw);
    return p ? pgPlanSummary(p) : null;
  }
  if (driver === "mysql") return parseMyPlanSummary(raw);
  if (driver === "sqlserver") {
    const p = parseSqlServerPlan(raw);
    return p ? msPlanSummary(p) : null;
  }
  return null;
}

/** Faixa de cards de estimativa (custo/linhas/tempo), estilo "performance-first". */
function SummaryStrip({ summary, mode, detailed }: { summary: PlanSummary; mode: PlanMode; detailed: boolean }) {
  const cards: Array<{ label: string; value: string; hint?: string; warn?: boolean }> = [];
  if (summary.estCost != null) {
    cards.push({ label: t("plan.estCost"), value: fmtNumber(summary.estCost, { maximumFractionDigits: 2 }) });
  }
  if (mode === "analyze" && summary.actualRows != null) {
    cards.push({ label: t("plan.actualRows"), value: intFmt(summary.actualRows), hint: summary.estRows != null ? t("plan.estHint", { n: intFmt(summary.estRows) }) : undefined });
  } else if (summary.estRows != null) {
    cards.push({ label: t("plan.estRows"), value: intFmt(summary.estRows) });
  }
  if (summary.planningMs != null) {
    cards.push({ label: t("plan.planning"), value: `${summary.planningMs.toFixed(1)} ms` });
  }
  if (summary.execMs != null) {
    cards.push({ label: t("plan.execution"), value: `${summary.execMs.toFixed(1)} ms` });
  }
  if (mode === "analyze" && detailed) {
    if (summary.sharedHit != null) {
      cards.push({ label: t("plan.cacheReads"), value: intFmt(summary.sharedHit), hint: t("plan.cacheReadsHint") });
    }
    if (summary.sharedRead != null) {
      cards.push({ label: t("plan.diskReads"), value: intFmt(summary.sharedRead), hint: t("plan.diskReadsHint") });
    }
    if (summary.logicalReads != null) {
      cards.push({ label: t("plan.logicalReads"), value: intFmt(summary.logicalReads), hint: t("plan.logicalReadsHint") });
    }
    if (summary.physicalReads != null) {
      cards.push({ label: t("plan.physicalReads"), value: intFmt(summary.physicalReads), hint: t("plan.physicalReadsHint"), warn: summary.physicalReads > 0 });
    }
    if (summary.cpuMs != null) {
      cards.push({ label: t("plan.cpu"), value: `${intFmt(summary.cpuMs)} ms` });
    }
    if (summary.spill != null) {
      cards.push({ label: t("plan.spill"), value: t(summary.spill ? "common.yes" : "common.no"), hint: summary.spill ? t("plan.spillHint") : undefined, warn: summary.spill });
    }
  }
  if (cards.length === 0) return null;
  return (
    <div className="plan-summary">
      {cards.map((c) => (
        <div className={`plan-card ${c.warn ? "warn" : ""}`} key={c.label}>
          <span className="plan-card-label">{c.label}</span>
          <span className="plan-card-value">{c.value}</span>
          {c.hint && <span className="plan-card-hint">{c.hint}</span>}
        </div>
      ))}
    </div>
  );
}

/** Aba «Estatísticas»: os cards do plano + a nota de honestidade. */
export function StatsPanel({
  driver,
  mode,
  raw,
  detailed,
}: {
  driver: DriverKind;
  mode: PlanMode;
  raw: string;
  detailed: boolean;
}) {
  const summary = useMemo(() => computeSummary(driver, raw), [driver, raw]);
  if (!summary) {
    return <div className="grid-message dim">{t("plan.noStats")}</div>;
  }
  return (
    <div className="stats-panel">
      <SummaryStrip summary={summary} mode={mode} detailed={detailed} />
      <div className="stats-note">
        {t("plan.statsNote")}
      </div>
    </div>
  );
}

interface Props {
  driver: DriverKind;
  mode: PlanMode;
  raw: string;
  /** Modo DBA: mostra leituras (buffers) e spill. Dev: faixa compacta. */
  detailed?: boolean;
  /** Exibe a faixa de cards no topo (falso quando as stats têm aba própria). */
  showSummary?: boolean;
  onClose: () => void;
}

function PgNode({
  node,
  rootCost,
  totalTime,
  depth,
}: {
  node: PgPlanNode;
  rootCost: number;
  totalTime?: number;
  depth: number;
}) {
  const costShare = rootCost > 0 ? node.totalCost / rootCost : 0;
  const timeShare =
    totalTime && node.actualTimeMs != null ? node.actualTimeMs / totalTime : undefined;
  const hot = (timeShare ?? costShare) > 0.5 && depth > 0;

  return (
    <div className="plan-node-wrap">
      <div className={`plan-node ${hot ? "hot" : ""}`} style={{ marginLeft: depth * 22 }}>
        <div className="plan-bar" style={{ width: `${(timeShare ?? costShare) * 100}%` }} />
        <div className="plan-node-content">
          <span className="plan-title">
            {node.nodeType}
            {node.joinType && node.joinType !== "Inner" ? ` (${node.joinType})` : ""}
            {node.relation && <b> em {node.relation}</b>}
            {node.indexName && <span className="col-type"> usando {node.indexName}</span>}
          </span>
          <span className="plan-metrics">
            {t("plan.cost")} {node.totalCost.toFixed(1)}
            {rootCost > 0 && ` (${Math.round(costShare * 100)}%)`}
            {" · "}
            {node.actualRows != null
              ? t("plan.actualRowsN", { rows: tn("results.rows", node.actualRows) })
              : `~${tn("results.rows", node.planRows)}`}
            {node.actualTimeMs != null && ` · ${node.actualTimeMs.toFixed(2)} ms`}
            {node.loops != null && node.loops > 1 && ` · ${node.loops}×`}
          </span>
          {node.condition && <div className="plan-cond">{node.condition}</div>}
        </div>
      </div>
      {node.children.map((child, i) => (
        <PgNode
          key={i}
          node={child}
          rootCost={rootCost}
          totalTime={totalTime}
          depth={depth + 1}
        />
      ))}
    </div>
  );
}

/** Nó do plano do SQL Server: barra proporcional ao custo da subárvore; varredura completa em destaque. */
function MsNode({ node, rootCost, depth }: { node: MsPlanNode; rootCost: number; depth: number }) {
  const share = rootCost > 0 ? Math.min(1, node.subtreeCost / rootCost) : 0;
  const hot = node.scan && node.estRows > 1000;
  return (
    <div className="plan-node-wrap">
      <div className={`plan-node ${hot ? "hot" : ""}`} style={{ marginLeft: depth * 22 }}>
        <div className="plan-bar" style={{ width: `${share * 100}%` }} />
        <div className="plan-node-content">
          <span className="plan-title">
            {node.physicalOp}
            {node.logicalOp && node.logicalOp !== node.physicalOp ? ` (${node.logicalOp})` : ""}
            {node.object && <b> {t("plan.msOn")} {node.object}</b>}
            {node.index && <span className="col-type"> {t("plan.msUsing")} {node.index}</span>}
            {node.scan && <span className="agent-badge approval-pending"> {t("plan.msScan")}</span>}
          </span>
          <span className="plan-metrics">
            {t("plan.cost")} {node.subtreeCost.toFixed(3)}
            {rootCost > 0 && ` (${Math.round(share * 100)}%)`}
            {" · "}
            {node.actualRows != null
              ? t("plan.actualRowsN", { rows: tn("results.rows", node.actualRows) })
              : `~${tn("results.rows", Math.round(node.estRows))}`}
          </span>
          {node.predicate && <div className="plan-cond">{node.predicate}</div>}
        </div>
      </div>
      {node.children.map((c, i) => (
        <MsNode key={i} node={c} rootCost={rootCost} depth={depth + 1} />
      ))}
    </div>
  );
}

function MsExtras({ plan }: { plan: MsPlan }) {
  if (plan.missingIndexes.length === 0 && plan.warnings.length === 0) return null;
  return (
    <div className="plan-cond" style={{ margin: "8px 0" }}>
      {plan.missingIndexes.length > 0 && (
        <div>
          <b>{t("plan.msMissingIndex")}:</b> {plan.missingIndexes.join(" · ")}
        </div>
      )}
      {plan.warnings.length > 0 && (
        <div>
          <b>{t("plan.msWarnings")}:</b> {plan.warnings.join(", ")}
        </div>
      )}
    </div>
  );
}

/** Árvore genérica e colapsável para o JSON do EXPLAIN do MySQL. */
function JsonTree({ value, label }: { value: unknown; label: string }) {
  if (value === null || typeof value !== "object") {
    return (
      <div className="jt-leaf">
        <span className="jt-key">{label}:</span> <span className="jt-val">{String(value)}</span>
      </div>
    );
  }
  const entries = Array.isArray(value)
    ? value.map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);
  return (
    <details open className="jt-branch">
      <summary className="jt-key">{label}</summary>
      <div className="jt-children">
        {entries.map(([k, v]) => (
          <JsonTree key={k} label={k} value={v} />
        ))}
      </div>
    </details>
  );
}

export function PlanView({ driver, mode, raw, detailed = true, showSummary = true, onClose }: Props) {
  const pgPlan = useMemo(
    () => (driver === "postgres" ? parsePgPlan(raw) : null),
    [driver, raw],
  );
  const myJson = useMemo(() => {
    if (driver !== "mysql" || !raw.trim().startsWith("{")) return null;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }, [driver, raw]);
  const msPlan = useMemo(() => (driver === "sqlserver" ? parseSqlServerPlan(raw) : null), [driver, raw]);
  const summary = useMemo<PlanSummary | null>(() => {
    if (pgPlan) return pgPlanSummary(pgPlan);
    if (msPlan) return msPlanSummary(msPlan);
    if (driver === "mysql") return parseMyPlanSummary(raw);
    return null;
  }, [pgPlan, msPlan, driver, raw]);
  const graph = useMemo(() => toGraphPlan(driver, raw), [driver, raw]);
  const [showRaw, setShowRaw] = useState(false);
  const [asList, setAsList] = useState(false);
  const showGraph = !showRaw && !asList && graph !== null;

  return (
    <div className="plan-view">
      <div className="results-toolbar">
        <span className="plan-header">
          {t(mode === "analyze" ? "plan.headerAnalyze" : "plan.headerEstimated")}
          {pgPlan?.executionTimeMs != null && (
            <span className="col-type">
              {" "}
              {t("plan.execution")} {pgPlan.executionTimeMs.toFixed(2)} ms · {t("plan.planning")}{" "}
              {pgPlan.planningTimeMs?.toFixed(2)} ms
            </span>
          )}
        </span>
        <div className="results-actions">
          {graph && !showRaw && (
            <button onClick={() => setAsList((v) => !v)}>{t(asList ? "plan.graph.viewGraph" : "plan.graph.viewList")}</button>
          )}
          <button onClick={() => setShowRaw((v) => !v)}>
            {t(showRaw ? "plan.visual" : "plan.raw")}
          </button>
          <button onClick={onClose}>{t("plan.close")}</button>
        </div>
      </div>
      {showSummary && !showRaw && summary && (
        <SummaryStrip summary={summary} mode={mode} detailed={detailed} />
      )}
      <div className={`plan-body ${showGraph ? "plan-body-graph" : ""}`}>
        {showGraph && graph ? (
          <PlanGraph plan={graph} />
        ) : showRaw ? (
          <pre className="viewer-pre wrap plan-raw">{raw}</pre>
        ) : pgPlan ? (
          <PgNode
            node={pgPlan.root}
            rootCost={pgPlan.root.totalCost}
            totalTime={pgPlan.root.actualTimeMs}
            depth={0}
          />
        ) : msPlan ? (
          <>
            <MsExtras plan={msPlan} />
            <MsNode node={msPlan.root} rootCost={msPlan.statementCost ?? msPlan.root.subtreeCost} depth={0} />
          </>
        ) : myJson ? (
          <div className="jt-root">
            <JsonTree label={t("plan.jsonRoot")} value={myJson} />
          </div>
        ) : (
          <pre className="viewer-pre wrap plan-raw">{raw}</pre>
        )}
      </div>
    </div>
  );
}
