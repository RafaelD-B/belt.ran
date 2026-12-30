import { useMemo, useState } from "react";
import type { ResultSet } from "../types";
// `tr`: este arquivo usa `t` como variável (tipo de gráfico).
import { fmtNumber, t as tr } from "../i18n";

type ChartType = "bar" | "line" | "pie";

const PALETTE = [
  "#bd93f9", "#50fa7b", "#8be9fd", "#ffb86c", "#ff79c6",
  "#f1fa8c", "#6cb6ff", "#57c9a5", "#e0a05c", "#ff5555",
];

function isNumeric(v: string | null): boolean {
  return v !== null && v.trim() !== "" && !Number.isNaN(Number(v));
}

/** Gera um gráfico (barra/linha/pizza) a partir de um result set.
 *  Sem dependência externa — SVG puro, tema via variáveis CSS. */
export function ChartView({ resultSet }: { resultSet: ResultSet }) {
  const { columns, rows } = resultSet;

  // Índices de colunas numéricas (candidatas a eixo Y) e o resto (eixo X).
  const numericCols = useMemo(
    () =>
      columns
        .map((_, i) => i)
        .filter((i) => rows.length > 0 && rows.slice(0, 30).every((r) => r[i] === null || isNumeric(r[i]))),
    [columns, rows],
  );

  const [type, setType] = useState<ChartType>("bar");
  const [xCol, setXCol] = useState<number>(() => {
    const firstNonNum = columns.findIndex((_, i) => !numericCols.includes(i));
    return firstNonNum >= 0 ? firstNonNum : 0;
  });
  const [yCol, setYCol] = useState<number>(() => numericCols[0] ?? 0);

  const data = useMemo(() => {
    const pts = rows
      .map((r) => ({ label: r[xCol] ?? "∅", value: Number(r[yCol]) }))
      .filter((p) => !Number.isNaN(p.value));
    return pts.slice(0, 60); // legível
  }, [rows, xCol, yCol]);

  if (columns.length === 0 || rows.length === 0) {
    return <div className="grid-message dim">{tr("chart.noData")}</div>;
  }
  if (numericCols.length === 0) {
    return (
      <div className="grid-message dim">
        {tr("chart.noNumeric")}
      </div>
    );
  }

  return (
    <div className="chart-view">
      <div className="chart-controls">
        <div className="seg">
          {(["bar", "line", "pie"] as ChartType[]).map((t) => (
            <button
              key={t}
              className={type === t ? "active" : ""}
              onClick={() => setType(t)}
            >
              {tr(t === "bar" ? "chart.bar" : t === "line" ? "chart.line" : "chart.pie")}
            </button>
          ))}
        </div>
        <label className="chart-axis">
          {tr("chart.xAxis")}
          <select value={xCol} onChange={(e) => setXCol(Number(e.target.value))}>
            {columns.map((c, i) => (
              <option key={i} value={i}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="chart-axis">
          {tr("chart.yValue")}
          <select value={yCol} onChange={(e) => setYCol(Number(e.target.value))}>
            {numericCols.map((i) => (
              <option key={i} value={i}>
                {columns[i].name}
              </option>
            ))}
          </select>
        </label>
        <span className="col-type">{data.length} ponto(s)</span>
      </div>
      <div className="chart-canvas">
        {type === "pie" ? (
          <PieChart data={data} />
        ) : (
          <AxisChart data={data} type={type} yLabel={columns[yCol].name} />
        )}
      </div>
    </div>
  );
}

interface Point {
  label: string;
  value: number;
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / pow;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * pow;
}

function AxisChart({ data, type, yLabel }: { data: Point[]; type: "bar" | "line"; yLabel: string }) {
  const W = 760;
  const H = 340;
  const pad = { l: 56, r: 16, t: 16, b: 62 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = niceMax(Math.max(...data.map((d) => d.value), 0));
  const min = Math.min(0, ...data.map((d) => d.value));
  const span = max - min || 1;
  const y = (v: number) => pad.t + ih - ((v - min) / span) * ih;
  const bandW = iw / data.length;
  const ticks = 4;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img" aria-label={tr("chart.ariaOf", { name: yLabel })}>
      {/* grade + eixo Y */}
      {Array.from({ length: ticks + 1 }, (_, i) => {
        const v = min + (span * i) / ticks;
        const yy = y(v);
        return (
          <g key={i}>
            <line x1={pad.l} x2={W - pad.r} y1={yy} y2={yy} className="chart-grid" />
            <text x={pad.l - 8} y={yy + 4} textAnchor="end" className="chart-tick">
              {fmtNum(v)}
            </text>
          </g>
        );
      })}
      {/* dados */}
      {type === "bar"
        ? data.map((d, i) => {
            const bw = Math.max(1, bandW * 0.62);
            const bx = pad.l + i * bandW + (bandW - bw) / 2;
            const by = y(Math.max(0, d.value));
            const bh = Math.abs(y(d.value) - y(0));
            return (
              <rect key={i} x={bx} y={by} width={bw} height={bh} rx="2" className="chart-bar">
                <title>{`${d.label}: ${fmtNum(d.value)}`}</title>
              </rect>
            );
          })
        : (() => {
            const path = data
              .map((d, i) => `${i === 0 ? "M" : "L"} ${pad.l + i * bandW + bandW / 2} ${y(d.value)}`)
              .join(" ");
            return (
              <>
                <path d={path} className="chart-line" fill="none" />
                {data.map((d, i) => (
                  <circle
                    key={i}
                    cx={pad.l + i * bandW + bandW / 2}
                    cy={y(d.value)}
                    r="3"
                    className="chart-dot"
                  >
                    <title>{`${d.label}: ${fmtNum(d.value)}`}</title>
                  </circle>
                ))}
              </>
            );
          })()}
      {/* rótulos X (esparsos se muitos) */}
      {data.map((d, i) => {
        const every = Math.ceil(data.length / 12);
        if (i % every !== 0) return null;
        const cx = pad.l + i * bandW + bandW / 2;
        return (
          <text
            key={i}
            x={cx}
            y={H - pad.b + 16}
            textAnchor="end"
            className="chart-xlabel"
            transform={`rotate(-35 ${cx} ${H - pad.b + 16})`}
          >
            {String(d.label).slice(0, 14)}
          </text>
        );
      })}
    </svg>
  );
}

function PieChart({ data }: { data: Point[] }) {
  const slices = data.filter((d) => d.value > 0).slice(0, 10);
  const total = slices.reduce((a, d) => a + d.value, 0) || 1;
  const cx = 170;
  const cy = 170;
  const r = 140;
  let acc = 0;
  return (
    <div className="pie-wrap">
      <svg viewBox="0 0 340 340" className="chart-svg" role="img" aria-label={tr("chart.ariaPie")}>
        {slices.map((d, i) => {
          const start = (acc / total) * Math.PI * 2 - Math.PI / 2;
          acc += d.value;
          const end = (acc / total) * Math.PI * 2 - Math.PI / 2;
          const large = end - start > Math.PI ? 1 : 0;
          const x1 = cx + r * Math.cos(start);
          const y1 = cy + r * Math.sin(start);
          const x2 = cx + r * Math.cos(end);
          const y2 = cy + r * Math.sin(end);
          return (
            <path
              key={i}
              d={`M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`}
              fill={PALETTE[i % PALETTE.length]}
              stroke="var(--bg)"
              strokeWidth="1.5"
            >
              <title>{`${d.label}: ${fmtNum(d.value)} (${((d.value / total) * 100).toFixed(1)}%)`}</title>
            </path>
          );
        })}
      </svg>
      <ul className="pie-legend">
        {slices.map((d, i) => (
          <li key={i}>
            <span className="sw" style={{ background: PALETTE[i % PALETTE.length] }} />
            <span className="pl-label">{String(d.label).slice(0, 22)}</span>
            <span className="pl-val">{((d.value / total) * 100).toFixed(1)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function fmtNum(n: number): string {
  if (Math.abs(n) >= 1000) return fmtNumber(n, { maximumFractionDigits: 0 });
  return fmtNumber(n, { maximumFractionDigits: 2 });
}
