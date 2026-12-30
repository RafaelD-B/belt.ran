import { useEffect, useMemo, useRef, useState } from "react";
import { generateBackup } from "../backup";
import { completionCatalogFor, listForeignKeys } from "../catalog";
import type { ForeignKeyEdge } from "../catalog";
import type { ConnectionProfile } from "../types";
import { t, tn } from "../i18n";

const NODE_W = 220;
const HEADER_H = 30;
const ROW_H = 18;
const GAP_X = 90;
const GAP_Y = 60;
const MAX_COLS_SHOWN = 14;

interface Props {
  profile: ConnectionProfile;
  namespace: string;
  sessionId: string;
  onOpenSql: (sql: string) => void;
  onClose: () => void;
}

interface TableNode {
  name: string;
  columns: string[];
  height: number;
}

export function ErDiagram({ profile, namespace, sessionId, onOpenSql, onClose }: Props) {
  const [genning, setGenning] = useState(false);
  const generateDdl = async () => {
    setGenning(true);
    try {
      const { script } = await generateBackup(sessionId, profile.driver, namespace, {
        includeData: false,
        maxRowsPerTable: 0,
      });
      onOpenSql(script);
      onClose();
    } finally {
      setGenning(false);
    }
  };
  const [fks, setFks] = useState<ForeignKeyEdge[]>([]);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [error, setError] = useState<string | null>(null);
  const dragRef = useRef<{ table: string; dx: number; dy: number } | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  const tables: TableNode[] = useMemo(() => {
    const catalog = completionCatalogFor(profile.id);
    const names = [...(catalog?.tables.get(namespace) ?? [])].sort();
    return names.map((name) => {
      const cols = (catalog?.columns.get(`${namespace}.${name}`) ?? []).map((c) => c.name);
      const shown = cols.slice(0, MAX_COLS_SHOWN);
      return {
        name,
        columns: cols.length > MAX_COLS_SHOWN ? [...shown, `… +${cols.length - MAX_COLS_SHOWN}`] : shown,
        height: HEADER_H + (Math.min(cols.length, MAX_COLS_SHOWN + 1) || 1) * ROW_H + 6,
      };
    });
  }, [profile.id, namespace]);

  // Layout inicial: grade, com tabelas mais referenciadas primeiro.
  useEffect(() => {
    const refCount = new Map<string, number>();
    for (const fk of fks) refCount.set(fk.refTable, (refCount.get(fk.refTable) ?? 0) + 1);
    const ordered = [...tables].sort(
      (a, b) => (refCount.get(b.name) ?? 0) - (refCount.get(a.name) ?? 0),
    );
    const perRow = Math.max(2, Math.ceil(Math.sqrt(ordered.length)));
    const pos: Record<string, { x: number; y: number }> = {};
    let x = 40;
    let y = 40;
    let rowMaxH = 0;
    ordered.forEach((t, i) => {
      if (i > 0 && i % perRow === 0) {
        x = 40;
        y += rowMaxH + GAP_Y;
        rowMaxH = 0;
      }
      pos[t.name] = { x, y };
      x += NODE_W + GAP_X;
      rowMaxH = Math.max(rowMaxH, t.height);
    });
    setPositions(pos);
  }, [tables, fks]);

  useEffect(() => {
    void listForeignKeys(sessionId, profile.driver, namespace)
      .then(setFks)
      .catch((e) => setError(String(e)));
  }, [sessionId, profile.driver, namespace]);

  useEffect(() => {
    const move = (e: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      e.preventDefault();
      const rect = canvasRef.current?.getBoundingClientRect();
      const scroll = canvasRef.current;
      if (!rect || !scroll) return;
      setPositions((prev) => ({
        ...prev,
        [drag.table]: {
          x: Math.max(0, e.clientX - rect.left + scroll.scrollLeft - drag.dx),
          y: Math.max(0, e.clientY - rect.top + scroll.scrollTop - drag.dy),
        },
      }));
    };
    const up = () => (dragRef.current = null);
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, []);

  const fkColumns = useMemo(() => {
    const set = new Set<string>();
    for (const fk of fks) set.add(`${fk.table}.${fk.column}`);
    return set;
  }, [fks]);

  const canvasW = Math.max(900, ...Object.values(positions).map((p) => p.x + NODE_W + 80));
  const canvasH = Math.max(
    600,
    ...tables.map((t) => (positions[t.name]?.y ?? 0) + t.height + 80),
  );

  const edgePath = (fk: ForeignKeyEdge): string | null => {
    const a = positions[fk.table];
    const b = positions[fk.refTable];
    const ta = tables.find((t) => t.name === fk.table);
    const tb = tables.find((t) => t.name === fk.refTable);
    if (!a || !b || !ta || !tb) return null;
    const ay = a.y + ta.height / 2;
    const by = b.y + tb.height / 2;
    const aRight = a.x + NODE_W;
    const useRight = aRight < b.x;
    const x1 = useRight ? aRight : a.x;
    const x2 = useRight ? b.x : b.x + NODE_W;
    const bend = useRight ? 60 : -60;
    return `M ${x1} ${ay} C ${x1 + bend} ${ay}, ${x2 - bend} ${by}, ${x2} ${by}`;
  };

  return (
    <div className="er-backdrop">
      <div className="er-toolbar">
        <span className="plan-header">
          {t("explorer.menu.erDiagram")} — {namespace}
          <span className="col-type">
            {" "}{tn("er.tables", tables.length)} · {tn("er.relations", fks.length)} · {t("er.dragHint")}
          </span>
        </span>
        <div className="results-actions">
          <button disabled={genning} onClick={() => void generateDdl()}>
            {t(genning ? "er.generating" : "er.generateDdl")}
          </button>
          <button onClick={onClose}>{t("common.close")}</button>
        </div>
      </div>
      {error && <div className="query-error">{error}</div>}
      {tables.length === 0 && (
        <div className="grid-message dim">
          {t("er.empty")}
        </div>
      )}
      <div className="er-canvas" ref={canvasRef}>
        <div className="er-inner" style={{ width: canvasW, height: canvasH }}>
          <svg width={canvasW} height={canvasH} className="er-edges">
            <defs>
              <marker
                id="er-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill="#6cb6ff" />
              </marker>
            </defs>
            {fks.map((fk, i) => {
              const d = edgePath(fk);
              return d ? (
                <path key={i} d={d} className="er-edge" markerEnd="url(#er-arrow)">
                  <title>{`${fk.table}.${fk.column} → ${fk.refTable}.${fk.refColumn}`}</title>
                </path>
              ) : null;
            })}
          </svg>
          {tables.map((t) => {
            const p = positions[t.name];
            if (!p) return null;
            return (
              <div
                key={t.name}
                className="er-node"
                style={{ left: p.x, top: p.y, width: NODE_W }}
                onMouseDown={(e) => {
                  const rect = canvasRef.current?.getBoundingClientRect();
                  const scroll = canvasRef.current;
                  if (!rect || !scroll) return;
                  dragRef.current = {
                    table: t.name,
                    dx: e.clientX - rect.left + scroll.scrollLeft - p.x,
                    dy: e.clientY - rect.top + scroll.scrollTop - p.y,
                  };
                }}
              >
                <div className="er-node-title">{t.name}</div>
                {t.columns.map((c) => (
                  <div
                    key={c}
                    className={`er-col ${fkColumns.has(`${t.name}.${c}`) ? "er-fk" : ""}`}
                  >
                    {c}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
