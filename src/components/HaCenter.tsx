import { useEffect, useState } from "react";
import { closeHaDashboard, haOpenTopology, openHaDashboard, requestTopology, setHaEnv, setLimits, setNotify, setWatched, clearEvents } from "../hastore";
import { healthOf, historyWindow, maxLag, primaryOf, type HaHealth } from "../hawatch";
import { formatLag, type LagUnit } from "../topoload";
import { TOPOLOGY } from "../topology";
import { licenseHas } from "../license";
import { useLicense } from "../hooks/useLicense";
import { useHaStore } from "../hooks/useHaStore";
import { useHaWatcher, WATCH_SECS } from "../hooks/useHaWatcher";
import { ensureNotifyPermission } from "../notify";
import type { ConnectionProfile } from "../types";
import { fmtDate, t } from "../i18n";
import { modalA11y } from "../modala11y";
import { LagChart } from "./LagChart";

const HEALTH_KEY = {
  ok: "ha.health.ok",
  warn: "ha.health.warn",
  crit: "ha.health.crit",
  unknown: "ha.health.unknown",
} as const;

interface Props {
  profiles: ConnectionProfile[];
  resolveProfile: (p: ConnectionProfile) => Promise<ConnectionProfile>;
  dbaMode: boolean;
  onOpenMonitor: (p: ConnectionProfile) => void;
}

/**
 * Central de alta disponibilidade (modo DBA): monta o vigia em segundo plano e o painel
 * de clusters. Fica sempre montada no App (sem UI própria além do painel, quando aberto).
 */
export function HaCenter({ profiles, resolveProfile, dbaMode, onOpenMonitor }: Props) {
  const license = useLicense();
  const ha = useHaStore();
  const active = dbaMode && licenseHas(license, "dba");
  setHaEnv({
    profiles,
    resolveProfile,
    openTopology: (p) => {
      requestTopology(p.id);
      onOpenMonitor(p);
    },
  });
  useHaWatcher(profiles, active);
  return ha.dashboardOpen ? <HaDashboard profiles={profiles} active={active} dbaMode={dbaMode} /> : null;
}

/** Selo na barra de status: quantos clusters vigiados estão bem; abre o painel. */
export function HaBadge({ dbaMode }: { dbaMode: boolean }) {
  const ha = useHaStore();
  const license = useLicense();
  if (!dbaMode || !licenseHas(license, "dba") || ha.config.watched.length === 0) return null;
  const healths = ha.config.watched.map((id) => healthOf(ha.status[id]?.last, ha.config.limits));
  const worst: HaHealth = healths.includes("crit") ? "crit" : healths.includes("warn") ? "warn" : healths.includes("unknown") ? "unknown" : "ok";
  const ok = healths.filter((h) => h === "ok").length;
  return (
    <button className={`statusbar-btn ha-badge ${worst}`} title={t("ha.badge.title")} onClick={openHaDashboard}>
      <span className={`ha-dot ${worst}`} /> {t("ha.badge.label", { ok: String(ok), total: String(healths.length) })}
    </button>
  );
}

function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return t("ha.ago.s", { n: String(s) });
  const m = Math.round(s / 60);
  if (m < 60) return t("ha.ago.m", { n: String(m) });
  return fmtDate(at, { dateStyle: "short", timeStyle: "short" });
}

function HaDashboard({ profiles, active, dbaMode }: { profiles: ConnectionProfile[]; active: boolean; dbaMode: boolean }) {
  const ha = useHaStore();
  const [now, setNow] = useState(Date.now());
  const [adding, setAdding] = useState("");
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeHaDashboard();
    window.addEventListener("keydown", onKey);
    return () => {
      clearInterval(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const watched = ha.config.watched.map((id) => profiles.find((p) => p.id === id)).filter((p): p is ConnectionProfile => !!p);
  const candidates = profiles.filter((p) => TOPOLOGY[p.driver] && !ha.config.watched.includes(p.id));
  const limits = ha.config.limits;
  const events = [...ha.events].reverse().slice(0, 100);

  const limitInput = (unit: LagUnit, label: string, scale: number) => (
    <label className="ha-limit">
      {label}
      <input
        type="number"
        min={0}
        value={Math.round(limits[unit] / scale)}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v) && v >= 0) setLimits({ [unit]: v * scale });
        }}
      />
    </label>
  );

  return (
    <div className="modal-backdrop" onMouseDown={closeHaDashboard}>
      <div className="modal ha-dashboard" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()} role="dialog">
        <h2>{t("ha.dashboard.title")}</h2>
        {!active ? (
          <p className="modal-hint">{t(dbaMode ? "topo.locked.hint" : "ha.dashboard.needDba")}</p>
        ) : (
          <p className="modal-hint">{t("ha.dashboard.hint", { secs: String(WATCH_SECS) })}</p>
        )}

        <div className="ha-cards">
          {watched.length === 0 && <div className="dim">{t("ha.dashboard.empty")}</div>}
          {watched.map((p) => {
            const st = ha.status[p.id];
            const snap = st?.last;
            const health = healthOf(snap, limits);
            const primary = primaryOf(snap);
            const history = historyWindow(ha.history[p.id], now, 60 * 60 * 1000);
            const unhealthy = snap?.nodes.filter((n) => !n.healthy).length ?? 0;
            return (
              <div key={p.id} className={`ha-card ${health}`}>
                <div className="ha-card-head">
                  <span className={`ha-dot ${health}`} title={t(HEALTH_KEY[health])} />
                  <b>{p.name}</b>
                  <span className="col-type">{snap?.cluster ?? p.driver}</span>
                  <span className="topo-head-spacer" />
                  <span className="dim">{st?.checking ? t("ha.dashboard.checking") : snap ? ago(snap.at, now) : "—"}</span>
                </div>
                {snap && !snap.ok && <div className="license-error">{snap.error}</div>}
                {snap?.ok && (
                  <>
                    <div className="ha-nodes">
                      {snap.nodes.map((n) => (
                        <span key={n.name} className={`ha-node ${n.healthy ? "" : "bad"} ${n.role}`} title={n.state}>
                          {n.role === "primary" ? "●" : "○"} {n.name}
                          {n.lag != null && n.role !== "primary" ? ` · ${formatLag(n.lag, snap.lagUnit)}` : ""}
                        </span>
                      ))}
                    </div>
                    <div className="ha-card-facts dim">
                      {primary ? t("ha.dashboard.primary", { node: primary }) : t("ha.dashboard.noPrimary")}
                      {" · "}
                      {t("ha.dashboard.maxLag", { lag: formatLag(maxLag(snap), snap.lagUnit) })}
                      {unhealthy > 0 && ` · ${t("ha.dashboard.unhealthy", { n: String(unhealthy) })}`}
                    </div>
                    {snap.notices.filter((n) => n.level === "warn").map((n, i) => (
                      <div key={i} className="ha-notice">{n.text}</div>
                    ))}
                    <LagChart history={history} windowMs={60 * 60 * 1000} now={now} limit={history ? limits[history.unit] : undefined} height={40} compact />
                  </>
                )}
                <div className="ha-card-actions">
                  <button className="license-remove" onClick={() => { closeHaDashboard(); haOpenTopology(p); }}>
                    {t("ha.dashboard.openTopology")}
                  </button>
                  <button className="license-remove" onClick={() => setWatched(p.id, false)}>
                    {t("ha.dashboard.unwatch")}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {candidates.length > 0 && (
          <div className="ha-add">
            <select value={adding} onChange={(e) => setAdding(e.target.value)}>
              <option value="">{t("ha.dashboard.pick")}</option>
              {candidates.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.driver})
                </option>
              ))}
            </select>
            <button
              disabled={!adding}
              onClick={() => {
                void ensureNotifyPermission();
                setWatched(adding, true);
                setAdding("");
              }}
            >
              {t("ha.dashboard.watch")}
            </button>
          </div>
        )}

        <section className="ha-settings">
          <h3>{t("ha.limits.title")}</h3>
          <div className="ha-limits">
            {limitInput("bytes", t("ha.limits.mb"), 1024 * 1024)}
            {limitInput("s", t("ha.limits.s"), 1)}
            {limitInput("tx", t("ha.limits.tx"), 1)}
            <label className="ha-limit">
              <input type="checkbox" checked={ha.config.notify} onChange={(e) => setNotify(e.target.checked)} />
              {t("ha.limits.notify")}
            </label>
          </div>
        </section>

        <section className="ha-events">
          <div className="topo-sec-head">
            <h3>{t("ha.events.title")}</h3>
            {events.length > 0 && (
              <button className="license-remove" onClick={clearEvents}>
                {t("ha.events.clear")}
              </button>
            )}
          </div>
          {events.length === 0 ? (
            <div className="dim">{t("ha.events.empty")}</div>
          ) : (
            <ul>
              {events.map((e) => (
                <li key={e.id} className={`ha-event ${e.severity}`}>
                  <span className="dim">{fmtDate(e.at, { dateStyle: "short", timeStyle: "medium" })}</span>
                  <b>{e.profileName}</b>
                  <span>{e.text}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="modal-actions">
          <button onClick={closeHaDashboard}>{t("common.close")}</button>
        </div>
      </div>
    </div>
  );
}
