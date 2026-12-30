import { useEffect, useRef, useState } from "react";
import { execute } from "../api";
import { MONITOR, monitorText } from "../monitor";
import {
  defaultRules,
  pushSample,
  evaluateSample,
  reconcileAlerts,
  dismissAlert,
  diffAlerts,
  type Sample,
  type Alert,
} from "../insights";
import { slowMsSql, maxConnSql, blocksCount, connectionsFromOverview } from "../insightsmetrics";
import { notify, ensureNotifyPermission } from "../notify";
import type { ConnectionProfile } from "../types";
import { t, tn } from "../i18n";
import { CloseIcon } from "./Icons";

const MAX_SAMPLES = 360;
const INTERVAL_SECS = 10;

/** Sparkline mínimo (mesma ideia do MonitorView). */
function Spark({ series }: { series: number[] }) {
  if (series.length < 2) return <span className="dim">{t("insights.collecting")}</span>;
  const max = Math.max(...series, 1);
  const w = 200;
  const h = 32;
  const pts = series
    .map((v, i) => `${(i / (series.length - 1)) * w},${h - 3 - (v / max) * (h - 8)}`)
    .join(" ");
  return (
    <svg width={w} height={h} className="sparkline" aria-hidden>
      <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth="1.6" />
    </svg>
  );
}

/**
 * Painel de Insights: amostra métricas da conexão em intervalo fixo, mostra
 * tendência (sparkline) e um feed de alertas das regras de atenção. Só é
 * renderizado no modo avançado (DBA) — o MonitorView gateia a aba.
 */
export function InsightsPanel({ profile, sessionId }: { profile: ConnectionProfile; sessionId: string }) {
  const rules = useRef(defaultRules()).current;
  const [history, setHistory] = useState<Sample[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [kpis, setKpis] = useState<Array<[string, string]>>([]);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const maxConn = useRef<number | null>(null); // limite de conexões (buscado 1x)
  const alertsRef = useRef<Alert[]>([]);
  alertsRef.current = alerts;

  // Pede a permissão de notificação assim que o painel abre (proativo), para o
  // prompt do SO aparecer sem depender de um alerta disparar antes.
  useEffect(() => {
    void ensureNotifyPermission();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const spec = MONITOR[profile.driver];

    const tick = async () => {
      if (busy.current) return;
      busy.current = true;
      const at = Date.now();
      try {
        const overview = (await execute(sessionId, spec.overview, 200)).result_sets[0] ?? null;
        const blocksRs = spec.blocks
          ? (await execute(sessionId, spec.blocks, 500)).result_sets[0] ?? null
          : null;
        const metrics: Record<string, number> = { blocks: blocksCount(blocksRs) };
        const conns = connectionsFromOverview(overview);
        if (conns != null) {
          metrics.connections = conns;
          // Busca o limite uma vez; com ele, computa a fração (regra "conexões altas").
          if (maxConn.current == null) {
            const mq = maxConnSql(profile.driver);
            if (mq) {
              try {
                const r = (await execute(sessionId, mq, 1)).result_sets[0];
                const m = Number(r?.rows[0]?.[0] ?? 0);
                if (Number.isFinite(m) && m > 0) maxConn.current = m;
              } catch {
                /* sem permissão/indisponível: connPct fica dormente */
              }
            }
          }
          if (maxConn.current) metrics.connPct = conns / maxConn.current;
        }
        const sq = slowMsSql(profile.driver);
        if (sq) {
          try {
            const r = (await execute(sessionId, sq, 1)).result_sets[0];
            const v = Number(r?.rows[0]?.[0] ?? 0);
            if (Number.isFinite(v)) metrics.slowMs = v;
          } catch {
            /* fonte indisponível: slowMs ausente → regra dormente nesta amostra */
          }
        }
        if (cancelled) return;
        const sample: Sample = { at, metrics };
        setKpis(overview ? overview.rows.map((r) => [String(r[0] ?? ""), String(r[1] ?? "")]) : []);
        setHistory((h) => pushSample(h, sample, MAX_SAMPLES));
        setFailed(false);
        const fired = evaluateSample(sample, rules);
        const detailFor = (id: string) =>
          id === "slow-query"
            ? t("insights.detail.slow", { s: Math.round((metrics.slowMs ?? 0) / 1000) })
            : id === "blocks"
              ? tn("insights.detail.blocks", metrics.blocks ?? 0)
              : id === "high-conns"
                ? t("insights.detail.conns", { n: `${metrics.connections}${maxConn.current ? `/${maxConn.current}` : ""}` })
                : "";
        const nextAlerts = reconcileAlerts(alertsRef.current, fired, rules, at, detailFor);
        // Notificações de SO: alerta novo → aviso; query lenta resolvida → terminou.
        const { opened, resolved } = diffAlerts(alertsRef.current, nextAlerts);
        for (const a of opened) void notify(`${profile.name}: ${t(a.label)}`, a.detail);
        for (const a of resolved) {
          if (a.ruleId === "slow-query") void notify(`${profile.name}: ${t("insights.slowDone")}`, a.detail);
        }
        setAlerts(nextAlerts);
      } catch {
        if (cancelled) return;
        setHistory((h) => pushSample(h, { at, metrics: {}, failed: true }, MAX_SAMPLES));
        setFailed(true);
      } finally {
        busy.current = false;
      }
    };

    void tick();
    const timer = setInterval(() => void tick(), INTERVAL_SECS * 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [sessionId, profile.driver, rules]);

  const openAlerts = alerts.filter((a) => a.resolvedAt == null);
  const recentResolved = alerts.filter((a) => a.resolvedAt != null).slice(-5).reverse();
  const slowSeries = history.filter((s) => !s.failed).map((s) => s.metrics.slowMs ?? 0);
  const connSeries = history.filter((s) => !s.failed).map((s) => s.metrics.connections ?? 0);

  return (
    <div className="insights">
      <div className="insights-head">
        <span className="insights-badge" data-active={openAlerts.length > 0}>
          {tn("insights.openAlerts", openAlerts.length)}
        </span>
        <span className="col-type">{t("insights.sampling", { s: INTERVAL_SECS })} · {tn("insights.samples", history.length)}</span>
        <button
          className="nb-mini"
          title={t("insights.testNotifyHint")}
          onClick={() => void notify(`${profile.name}: ${t("insights.testTitle")}`, t("insights.testBody"))}
        >
          {t("insights.test")}
        </button>
        {failed && <span className="grid-message">{t("insights.sampleFailed")}</span>}
      </div>

      <div className="insights-alerts">
        {openAlerts.length === 0 && recentResolved.length === 0 && (
          <div className="dim">{t("insights.allClear")}</div>
        )}
        {openAlerts.map((a) => (
          <div key={a.id} className={`insights-alert sev-${a.severity}`}>
            <span className="insights-alert-label">{t(a.label)}</span>
            <span className="insights-alert-detail">{a.detail}</span>
            <button className="nb-mini" title={t("grid.discard")} onClick={() => setAlerts((cur) => dismissAlert(cur, a.id))}>
              <CloseIcon />
            </button>
          </div>
        ))}
        {recentResolved.map((a) => (
          <div key={a.id} className="insights-alert resolved">
            <span className="insights-alert-label">{t(a.label)}</span>
            <span className="insights-alert-detail">{t("insights.resolved")}</span>
          </div>
        ))}
      </div>

      <div className="insights-metrics">
        <div className="insights-metric">
          <span className="col-type">{t("insights.slowest")}</span>
          <Spark series={slowSeries} />
          <span className="insights-metric-now">
            {slowSeries.length ? `${Math.round((slowSeries[slowSeries.length - 1] ?? 0) / 1000)} s` : "—"}
          </span>
        </div>
        <div className="insights-metric">
          <span className="col-type">{t("insights.connections")}</span>
          <Spark series={connSeries} />
          <span className="insights-metric-now">
            {connSeries.length ? connSeries[connSeries.length - 1] : "—"}
          </span>
        </div>
      </div>

      <div className="insights-kpis">
        {kpis.map(([k, v], i) => (
          <div key={i} className="insights-kpi">
            <span className="insights-kpi-k">{monitorText(k)}</span>
            <span className="insights-kpi-v">{v}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
