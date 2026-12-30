import { useCallback, useEffect, useRef, useState } from "react";
import { execute } from "../api";
import { DEFAULT_PANELS, MONITOR, monitorCol, monitorText } from "../monitor";
import { fmtDate, t, tn } from "../i18n";
import type { MonitorPanelId } from "../monitor";
import { InsightsPanel } from "./InsightsPanel";
import { TopologyPanel } from "./TopologyPanel";
import { TOPOLOGY } from "../topology";
import { takeTopologyRequest } from "../hastore";
import { useHaStore } from "../hooks/useHaStore";
import type { ConnectionProfile, ResultSet } from "../types";
import { CloseIcon } from "./Icons";

interface Props {
  profile: ConnectionProfile;
  sessionId: string;
  /** Confirmação no estilo do app (o window.confirm não funciona no Tauri). */
  confirmAction: (message: string) => Promise<boolean>;
  /** Modo avançado (DBA): habilita o painel de Insights contínuo + alertas. */
  dbaMode?: boolean;
}

type SubView = MonitorPanelId;

const SPARK_POINTS = 60;

function Sparkline({ history }: { history: number[] }) {
  if (history.length < 2) return null;
  const max = Math.max(...history, 1);
  const w = 160;
  const h = 30;
  const points = history
    .map((v, i) => `${(i / (SPARK_POINTS - 1)) * w},${h - 3 - (v / max) * (h - 8)}`)
    .join(" ");
  return (
    <svg width={w} height={h} className="sparkline" aria-hidden>
      <polyline points={points} fill="none" stroke="var(--accent)" strokeWidth="1.6" />
    </svg>
  );
}

export function MonitorView({ profile, sessionId, confirmAction, dbaMode = false }: Props) {
  const [subView, setSubView] = useState<SubView>("overview");
  const [data, setData] = useState<ResultSet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  // Kafka faz metadata + varredura de __consumer_offsets a cada refresh — mais
  // pesado que uma query SQL, então parte de um intervalo mais gentil.
  const [intervalSecs, setIntervalSecs] = useState(profile.driver === "kafka" ? 10 : 5);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [history, setHistory] = useState<number[]>([]);
  const busy = useRef(false);
  // Painel de clusters → «Abrir topologia»: o Monitor deste perfil já abre na aba certa.
  const topologyRequest = useHaStore().topologyRequest;
  useEffect(() => {
    if (dbaMode && topologyRequest === profile.id && takeTopologyRequest(profile.id)) setSubView("topologia");
  }, [dbaMode, topologyRequest, profile.id]);

  const spec = MONITOR[profile.driver];
  // Insights (contínuo + alertas) só existe no modo avançado (DBA), e só para os
  // SGBDs SQL (mesmo conjunto do painel padrão). Kafka/Redis/etc. têm painéis próprios.
  const supportsInsights = !spec.panels; // engines com painéis custom não entram no V1
  const supportsTopology = !!TOPOLOGY[profile.driver]; // PG/Patroni, MySQL/InnoDB Cluster, Doris, SQL Server (licenciado)
  const panels = (spec.panels ?? DEFAULT_PANELS).concat(
    dbaMode && supportsInsights ? [{ id: "insights" as const, label: "monitor.panel.insights" as const }] : [],
    dbaMode && supportsTopology ? [{ id: "topologia" as const, label: "monitor.panel.topology" as const }] : [],
  );
  const actions = spec.actions ?? true;
  const sparkLabel = spec.sparkLabel ?? "monitor.spark.active";

  const refresh = useCallback(
    async (view: SubView) => {
      if (view === "insights" || view === "topologia") return; // painéis com ciclo próprio
      if (busy.current) return;
      busy.current = true;
      try {
        const sql =
          view === "overview"
            ? spec.overview
            : view === "sessions"
              ? spec.sessions
              : view === "blocks"
                ? spec.blocks
                : view === "tables"
                  ? spec.tables
                  : spec.topQueries;
        const outcome = await execute(sessionId, sql, 2000);
        const rs = outcome.result_sets[0] ?? null;
        setData(rs);
        setError(null);
        setLastRefresh(new Date());
        if (view === "sessions" && rs) {
          setHistory((prev) => [...prev, rs.rows.length].slice(-SPARK_POINTS));
        }
      } catch (e) {
        const text = String(e);
        setError(
          view === "top" && spec.topQueriesHint
            ? t("monitor.tip", { error: text, hint: t(spec.topQueriesHint) })
            : text,
        );
        setData(null);
      } finally {
        busy.current = false;
      }
    },
    [sessionId, spec],
  );

  useEffect(() => {
    void refresh(subView);
    if (!autoRefresh) return;
    const timer = setInterval(() => void refresh(subView), intervalSecs * 1000);
    return () => clearInterval(timer);
  }, [subView, autoRefresh, intervalSecs, refresh]);

  const act = async (kind: "kill" | "cancel", id: string) => {
    if (kind === "kill" && !(await confirmAction(t("monitor.confirmKill", { id })))) return;
    try {
      await execute(
        sessionId,
        kind === "kill" ? spec.killSession(id) : spec.cancelQuery(id),
        10,
      );
      await refresh(subView);
    } catch (e) {
      setError(String(e));
    }
  };

  // Resultado-"nota" (1 coluna `info`): o texto vem das queries, em inglês.
  const infoOnly = data?.columns.length === 1 && data.columns[0]?.name === "info";

  return (
    <div className="monitor">
      <div className="toolbar">
        <div className="rs-tabs" style={{ padding: 0 }}>
          {panels.map((v) => (
            <button
              key={v.id}
              className={subView === v.id ? "active" : ""}
              onClick={() => setSubView(v.id)}
            >
              {t(v.label)}
            </button>
          ))}
        </div>
        {actions && history.length > 1 && (
          <span className="monitor-spark" title={t("monitor.sparkTitle")}>
            <Sparkline history={history} />
            <span className="col-type">{tn(sparkLabel, history[history.length - 1] ?? 0)}</span>
          </span>
        )}
        <button onClick={() => void refresh(subView)}>{t("monitor.refresh")}</button>
        <label className="monitor-auto">
          <input
            type="checkbox"
            checked={autoRefresh}
            onChange={(e) => setAutoRefresh(e.target.checked)}
          />
          {t("monitor.autoEvery")}
          <select
            value={intervalSecs}
            onChange={(e) => setIntervalSecs(Number(e.target.value))}
          >
            {[2, 5, 10, 30].map((s) => (
              <option key={s} value={s}>
                {s}s
              </option>
            ))}
          </select>
        </label>
        {lastRefresh && (
          <span className="toolbar-status dim-text">
            {t("monitor.updatedAt", { time: fmtDate(lastRefresh, { timeStyle: "medium" }) })}
          </span>
        )}
      </div>

      {subView === "insights" && <InsightsPanel profile={profile} sessionId={sessionId} />}
      {subView === "topologia" && <TopologyPanel profile={profile} sessionId={sessionId} />}

      {error && subView !== "insights" && subView !== "topologia" && (
        <div className="query-error" style={{ whiteSpace: "pre-wrap" }}>{error}</div>
      )}

      {subView === "overview" && data && (
        <div className="dash-tiles">
          {data.rows.map((row, i) => (
            <div className="dash-tile" key={i}>
              <div className="dash-label">{monitorText(String(row[0] ?? ""))}</div>
              <div className="dash-value">{row[1] ?? "—"}</div>
            </div>
          ))}
        </div>
      )}

      <div
        className="grid-wrap"
        style={
          subView === "overview" || subView === "insights" || subView === "topologia"
            ? { display: "none" }
            : undefined
        }
      >
        <div className="grid-scroll">
          {data && (
            <table className="grid-table">
              <thead>
                <tr>
                  {actions && subView === "sessions" && <th>{t("monitor.actions")}</th>}
                  {data.columns.map((c, i) => (
                    <th key={i}>{monitorCol(c.name)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row, ri) => (
                  <tr key={ri}>
                    {actions && subView === "sessions" && (
                      <td className="monitor-actions">
                        <button
                          className="icon-btn"
                          title={t("monitor.cancelQuery")}
                          onClick={() => void act("cancel", String(row[0]))}
                        >
                          ■
                        </button>
                        <button
                          className="icon-btn kill"
                          title={t("monitor.killSession")}
                          onClick={() => void act("kill", String(row[0]))}
                        >
                          <CloseIcon />
                        </button>
                      </td>
                    )}
                    {row.map((cell, ci) => (
                      <td key={ci} className={cell === null ? "cell-null" : undefined}>
                        {cell === null ? "NULL" : infoOnly ? monitorText(String(cell)) : cell}
                      </td>
                    ))}
                  </tr>
                ))}
                {data.rows.length === 0 && (
                  <tr>
                    <td
                      colSpan={data.columns.length + (actions && subView === "sessions" ? 1 : 0)}
                      className="dim-text"
                      style={{ textAlign: "center" }}
                    >
                      {subView === "blocks" ? t("monitor.noLocks") : t("monitor.empty")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
