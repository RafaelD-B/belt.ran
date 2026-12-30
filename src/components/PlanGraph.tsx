import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { NODE_H, NODE_W, compact, edgeWidth, layoutGraph } from "../plangraph";
import type { GraphNode, GraphPlan } from "../plangraph";
import { fmtNumber, t } from "../i18n";
import { CloseIcon } from "./Icons";

interface View {
  x: number;
  y: number;
  k: number;
}

const MIN_K = 0.15;
const MAX_K = 2;
const FIT_MIN_K = 0.55;
const clampK = (k: number) => Math.max(MIN_K, Math.min(MAX_K, k));

const heatClass = (h: number) =>
  h >= 0.3 ? "heat-hi" : h >= 0.1 ? "heat-mid" : "";

/** Grafo do plano: raiz à esquerda, espessura da aresta = linhas, cor do nó = onde o tempo/custo é gasto. */
export function PlanGraph({ plan }: { plan: GraphPlan }) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<View>({ x: 16, y: 16, k: 1 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(
    null,
  );

  const anyHeat = useMemo(() => {
    const some = (n: GraphNode): boolean => n.heat > 0 || n.children.some(some);
    return some(plan.root);
  }, [plan]);
  const layout = useMemo(
    () => layoutGraph(plan.root, collapsed),
    [plan, collapsed],
  );
  const selectedNode = useMemo(() => {
    const find = (n: GraphNode): GraphNode | null =>
      n.id === selected ? n : (n.children.map(find).find(Boolean) ?? null);
    return selected ? find(plan.root) : null;
  }, [plan, selected]);

  // Enquadra o plano todo; em planos enormes não encolhe abaixo de FIT_MIN_K (ficaria ilegível) e
  // começa pela raiz, no canto superior esquerdo, para o usuário arrastar dali.
  const fit = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const pad = 24;
    const ideal = Math.min(
      (el.clientWidth - pad * 2) / layout.width,
      (el.clientHeight - pad * 2) / layout.height,
      1,
    );
    const k = clampK(Math.max(ideal, FIT_MIN_K));
    const top =
      layout.height * k <= el.clientHeight - pad * 2
        ? (el.clientHeight - layout.height * k) / 2
        : pad + 40;
    setView({ k, x: pad, y: Math.max(pad, top) });
  }, [layout.width, layout.height]);

  // Enquadra ao abrir e quando o plano muda (recolher/expandir não reenquadra: o usuário já está no zoom dele).
  useEffect(() => {
    fit();
    setCollapsed(new Set());
    setSelected(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan]);

  // Zoom na roda, ancorado no cursor. Listener nativo: React registra wheel como passivo e não deixa
  // impedir a rolagem da página.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      setView((v) => {
        const k = clampK(v.k * Math.exp(-e.deltaY * 0.0015));
        const s = k / v.k;
        return { k, x: px - (px - v.x) * s, y: py - (py - v.y) * s };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const zoomBy = (f: number) => {
    const el = wrapRef.current;
    if (!el) return;
    const px = el.clientWidth / 2;
    const py = el.clientHeight / 2;
    setView((v) => {
      const k = clampK(v.k * f);
      const s = k / v.k;
      return { k, x: px - (px - v.x) * s, y: py - (py - v.y) * s };
    });
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest(".pg-node, .pg-controls, .pg-detail"))
      return;
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d)
      setView((v) => ({
        ...v,
        x: d.vx + e.clientX - d.x,
        y: d.vy + e.clientY - d.y,
      }));
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  const toggle = (id: string) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const collapseAll = () => {
    const ids = new Set<string>();
    const walk = (n: GraphNode, depth: number) => {
      if (n.children.length && depth >= 1) ids.add(n.id);
      n.children.forEach((c) => walk(c, depth + 1));
    };
    walk(plan.root, 0);
    setCollapsed(ids);
  };

  return (
    <div
      className="pg-wrap"
      ref={wrapRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <div
        className="pg-canvas"
        style={{
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`,
        }}
      >
        <svg
          className="pg-edges"
          width={layout.width}
          height={layout.height}
          aria-hidden
        >
          {layout.edges.map((e) => {
            const x1 = e.from.x + NODE_W;
            const y1 = e.from.y + NODE_H / 2;
            const x2 = e.to.x;
            const y2 = e.to.y + NODE_H / 2;
            const mx = (x1 + x2) / 2;
            const rows = e.to.node.rows ?? e.to.node.estRows;
            return (
              <g key={e.to.node.id}>
                <path
                  className={`pg-edge ${heatClass(e.to.node.heat)}`}
                  d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`}
                  strokeWidth={edgeWidth(rows)}
                />
                {rows != null && (
                  <text
                    className="pg-edge-label"
                    x={mx}
                    y={(y1 + y2) / 2 - 4}
                    textAnchor="middle"
                  >
                    {compact(rows)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        {layout.nodes.map((l) => {
          const n = l.node;
          const rows = n.rows ?? n.estRows;
          return (
            <div
              key={n.id}
              className={`pg-node ${heatClass(n.heat)} ${selected === n.id ? "selected" : ""}`}
              style={{ left: l.x, top: l.y, width: NODE_W, height: NODE_H }}
              role="button"
              tabIndex={0}
              aria-pressed={selected === n.id}
              onClick={() => setSelected(selected === n.id ? null : n.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setSelected(selected === n.id ? null : n.id);
                }
              }}
            >
              <div className="pg-title" title={n.title}>
                {n.title}
                {n.badges.includes("scan") && (
                  <span className="pg-badge warn">
                    {t("plan.graph.badge.scan")}
                  </span>
                )}
                {n.badges.includes("spill") && (
                  <span className="pg-badge err">
                    {t("plan.graph.badge.spill")}
                  </span>
                )}
                {n.badges.includes("estimate") && (
                  <span className="pg-badge warn">
                    {t("plan.graph.badge.estimate")}
                  </span>
                )}
              </div>
              <div className="pg-sub" title={n.subtitle}>
                {n.subtitle ?? " "}
              </div>
              <div className="pg-metrics">
                {rows != null && (
                  <span>
                    {n.rows == null ? "~" : ""}
                    {compact(rows)} {t("plan.graph.rows")}
                  </span>
                )}
                {n.timeMs != null && (
                  <span>{n.timeMs.toFixed(n.timeMs < 10 ? 2 : 0)} ms</span>
                )}
                {n.timeMs == null && n.cost != null && (
                  <span>
                    {t("plan.cost")}{" "}
                    {fmtNumber(n.cost, { maximumFractionDigits: 1 })}
                  </span>
                )}
                {n.details.find(([k]) => k === "Granules") && (
                  <span>
                    {n.details.find(([k]) => k === "Granules")![1]} granules
                  </span>
                )}
                {n.heat > 0 && <b>{Math.round(n.heat * 100)}%</b>}
              </div>
              <div
                className="pg-heat"
                style={{ width: `${Math.max(2, n.heat * 100)}%` }}
              />
              {n.children.length > 0 && (
                <button
                  type="button"
                  className="pg-fold"
                  aria-label={t(
                    l.folded ? "plan.graph.expand" : "plan.graph.collapse",
                  )}
                  title={t(
                    l.folded ? "plan.graph.expand" : "plan.graph.collapse",
                  )}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggle(n.id);
                  }}
                >
                  {l.folded ? `+${n.children.length}` : "−"}
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="pg-controls">
        <button
          type="button"
          onClick={() => zoomBy(1.25)}
          aria-label={t("plan.graph.zoomIn")}
          title={t("plan.graph.zoomIn")}
        >
          +
        </button>
        <button
          type="button"
          onClick={() => zoomBy(0.8)}
          aria-label={t("plan.graph.zoomOut")}
          title={t("plan.graph.zoomOut")}
        >
          −
        </button>
        <button type="button" onClick={fit}>
          {t("plan.graph.fit")}
        </button>
        <button type="button" onClick={collapseAll}>
          {t("plan.graph.collapseAll")}
        </button>
        <button type="button" onClick={() => setCollapsed(new Set())}>
          {t("plan.graph.expandAll")}
        </button>
      </div>

      {anyHeat && (
        <div className="pg-legend" aria-hidden>
          <span className="pg-swatch heat-hi" />{" "}
          {t(plan.byTime ? "plan.graph.legendTime" : "plan.graph.legendCost")} ≥
          30%
          <span className="pg-swatch heat-mid" /> ≥ 10%
          <span className="pg-legend-note">{t("plan.graph.edgeNote")}</span>
        </div>
      )}

      {selectedNode && (
        <div
          className="pg-detail"
          role="region"
          aria-label={t("plan.graph.detail")}
        >
          <div className="pg-detail-head">
            <b>{selectedNode.title}</b>
            <button
              type="button"
              onClick={() => setSelected(null)}
              aria-label={t("plan.graph.closeDetail")}
            >
              <CloseIcon />
            </button>
          </div>
          {selectedNode.subtitle && (
            <div className="pg-detail-sub">{selectedNode.subtitle}</div>
          )}
          <dl>
            {selectedNode.rows != null && (
              <Row
                k={t("plan.actualRows")}
                v={fmtNumber(Math.round(selectedNode.rows))}
              />
            )}
            {selectedNode.estRows != null && (
              <Row
                k={t("plan.estRows")}
                v={fmtNumber(Math.round(selectedNode.estRows))}
              />
            )}
            {selectedNode.timeMs != null && (
              <Row
                k={t("plan.graph.time")}
                v={`${selectedNode.timeMs.toFixed(2)} ms`}
              />
            )}
            {selectedNode.selfTimeMs != null && (
              <Row
                k={t("plan.graph.selfTime")}
                v={`${selectedNode.selfTimeMs.toFixed(2)} ms`}
              />
            )}
            {selectedNode.cost != null && (
              <Row
                k={t("plan.cost")}
                v={fmtNumber(selectedNode.cost, { maximumFractionDigits: 3 })}
              />
            )}
            {selectedNode.selfCost != null && (
              <Row
                k={t("plan.graph.selfCost")}
                v={fmtNumber(selectedNode.selfCost, {
                  maximumFractionDigits: 3,
                })}
              />
            )}
            {selectedNode.loops != null && selectedNode.loops > 1 && (
              <Row k={t("plan.graph.loops")} v={`${selectedNode.loops}×`} />
            )}
            {selectedNode.details.map(([k, v], i) => (
              <Row key={i} k={k} v={v} mono />
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}

function Row({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="pg-detail-row">
      {k && <dt>{k}</dt>}
      <dd className={mono ? "mono" : ""}>{v}</dd>
    </div>
  );
}
