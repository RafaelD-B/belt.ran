import { formatLag } from "../topoload";
import type { LagHistory } from "../hawatch";
import { fmtDate, t } from "../i18n";

/** Cores das séries (uma por nó), em ordem estável pelo nome. */
const COLORS = ["var(--accent)", "#3fb950", "#d6a020", "#e5534b", "#a371f7", "#39c5cf", "#f778ba"];

interface Props {
  history: LagHistory | undefined;
  /** Janela mostrada, terminando agora. */
  windowMs: number;
  now: number;
  /** Linha tracejada do limite de alerta, na unidade do histórico. */
  limit?: number;
  height?: number;
  compact?: boolean;
}

/** Atraso de replicação por nó ao longo do tempo (SVG simples, sem biblioteca de gráfico). */
export function LagChart({ history, windowMs, now, limit, height = 120, compact = false }: Props) {
  const names = Object.keys(history?.series ?? {}).sort();
  const points = names.flatMap((n) => history!.series[n]);
  if (!history || points.length < 2) {
    return <div className="dim lag-empty">{t("ha.history.empty")}</div>;
  }
  const w = 600;
  const h = height;
  const pad = compact ? 2 : 6;
  const from = now - windowMs;
  const peak = Math.max(...points.map(([, v]) => v));
  // O limite entra na escala só quando está perto dos dados (senão achataria as linhas).
  const max = Math.max(limit != null && limit < peak * 4 ? limit * 1.1 : 0, peak * 1.1, 1);
  const x = (at: number) => ((at - from) / windowMs) * w;
  const y = (v: number) => h - pad - (v / max) * (h - pad * 2);

  return (
    <div className={`lag-chart${compact ? " compact" : ""}`}>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" width="100%" height={h} role="img" aria-label={t("ha.history.title")}>
        {limit != null && limit <= max && (
          <line x1={0} x2={w} y1={y(limit)} y2={y(limit)} className="lag-limit" vectorEffect="non-scaling-stroke" />
        )}
        {names.map((n, i) => (
          <polyline
            key={n}
            fill="none"
            stroke={COLORS[i % COLORS.length]}
            strokeWidth={1.6}
            vectorEffect="non-scaling-stroke"
            points={history.series[n].map(([at, v]) => `${x(at).toFixed(1)},${y(v).toFixed(1)}`).join(" ")}
          />
        ))}
      </svg>
      {!compact && (
        <div className="lag-legend">
          {names.map((n, i) => {
            const pts = history.series[n];
            return (
              <span key={n}>
                <i style={{ background: COLORS[i % COLORS.length] }} />
                {n} <b>{formatLag(pts[pts.length - 1][1], history.unit)}</b>
              </span>
            );
          })}
          <span className="dim">
            {t("ha.history.peak", { value: formatLag(peak, history.unit) })} · {fmtDate(from, { timeStyle: "short" })}–{fmtDate(now, { timeStyle: "short" })}
          </span>
        </div>
      )}
    </div>
  );
}
