import { useCallback, useEffect, useState } from "react";
import { TOPOLOGY, HIDDEN_TOPO_COLS, topoCell, topoColKey } from "../topology";
import { loadTopology, sessionDeps, topoAlerts, topoErrorText, type HaNode, type Topo, type TopoSection } from "../topoload";
import { snapshotOf, historyWindow } from "../hawatch";
import { blockedActions, clusterActions, nodeActions, rowActions, type HaPlan } from "../haactions";
import { isWatched, openHaDashboard, recordSnapshot, setWatched } from "../hastore";
import { licenseHas } from "../license";
import { useLicense } from "../hooks/useLicense";
import { useHaStore } from "../hooks/useHaStore";
import type { ConnectionProfile } from "../types";
import { t, type MessageKey } from "../i18n";
import { LagChart } from "./LagChart";
import { HaActionDialog } from "./HaActionDialog";
import { PgHbaDialog } from "./PgHbaDialog";
import { PgParamsDialog } from "./PgParamsDialog";
import { PatroniRestartDialog } from "./PatroniRestartDialog";
import { SlotCreateDialog } from "./SlotCreateDialog";
import { TopologyMap } from "./TopologyMap";
import { ContextMenu, type MenuItem, type MenuState } from "./ContextMenu";
import { ChevronDownIcon, EngineIcon, RefreshIcon, TopologyIcon } from "./Icons";
import { ENGINES } from "../engines";
import { clusterChips } from "../topomap";

const REFRESH_SECS = 15;
const VIEW_KEY = "beltran.topo.view";

/** Tabelas que o mapa já mostra (membros/réplicas): somem no modo mapa. */
function isNodeSection(topo: Topo, s: TopoSection): boolean {
  return s.id === "members" || s.id === "agReplicas" || (s.id === "replicas" && (topo.kind === "pg" || topo.kind === "patroni"));
}
const WINDOWS: Array<{ ms: number; label: string }> = [
  { ms: 15 * 60 * 1000, label: "15 min" },
  { ms: 60 * 60 * 1000, label: "1 h" },
  { ms: 6 * 60 * 60 * 1000, label: "6 h" },
  { ms: 24 * 60 * 60 * 1000, label: "24 h" },
];

const roleKey: Record<Topo["role"], MessageKey> = {
  primary: "topo.primary",
  replica: "topo.replica",
  standalone: "topo.standalone",
  "?": "topo.unknownRole",
};

/** Nó a que uma linha da tabela se refere (para os botões de ação). */
function rowNode(topo: Topo, section: TopoSection, row: (string | null)[]): HaNode | undefined {
  const cols = section.table?.columns.map((c) => c.toLowerCase()) ?? [];
  const col = (name: string) => {
    const i = cols.indexOf(name);
    return i < 0 ? null : row[i];
  };
  if (section.id === "members" && topo.kind === "group") {
    // Parado fora do grupo, a linha do próprio nó vem sem MEMBER_ID.
    if (!col("member_id") && (col("estado") ?? "").toUpperCase() === "OFFLINE") return topo.nodes.find((n) => n.local);
    return topo.nodes.find((n) => n.id && n.id === col("member_id"));
  }
  if (section.id === "members" && topo.kind === "patroni") return topo.nodes.find((n) => n.name === row[0]);
  if (section.id === "agReplicas") {
    const name = (topo.ag?.length ?? 0) > 1 ? `${col("grupo")}/${col("replica")}` : col("replica");
    return topo.nodes.find((n) => n.name === name);
  }
  return undefined;
}

/** Nomes dos slots que já existem neste nó (da seção de slots). */
function slotNames(topo: Topo): string[] {
  const table = topo.sections.find((s) => s.id === "slots")?.table;
  const i = table?.columns.findIndex((c) => c.toLowerCase() === "slot") ?? -1;
  return i < 0 ? [] : table!.rows.map((r) => r[i]).filter((v): v is string => !!v);
}

function SectionTable({ topo, section, onAction }: { topo: Topo; section: TopoSection; onAction: (p: HaPlan) => void }) {
  const table = section.table;
  if (!table || table.rows.length === 0) return <div className="dim">{section.empty}</div>;
  const visible = table.columns.map((c, i) => [c, i] as const).filter(([c]) => !HIDDEN_TOPO_COLS.has(c.toLowerCase()));
  const cols = table.columns.map((c) => c.toLowerCase());
  const actions = table.rows.map((r) => {
    const node = rowNode(topo, section, r);
    if (node) return nodeActions(topo, node);
    return rowActions(topo, section.id, Object.fromEntries(cols.map((c, i) => [c, r[i]])));
  });
  const hasActions = actions.some((a) => a.length > 0);
  return (
    <div className="grid-scroll">
      <table className="grid-table">
        <thead>
          <tr>
            {/* Ações primeiro: a tabela costuma ser mais larga que a aba e rola na horizontal. */}
            {hasActions && <th />}
            {visible.map(([c]) => {
              const k = topoColKey(c);
              return <th key={c}>{k ? t(k) : c}</th>;
            })}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, ri) => (
            <tr key={ri}>
              {hasActions && (
                <td>
                  <span className="topo-row-actions">
                    {actions[ri].map((p) => (
                      <button key={p.id} className={`tm-btn tm-sm${p.danger ? " tm-danger" : ""}`} title={p.title} onClick={() => onAction(p)}>
                        {p.short}
                      </button>
                    ))}
                  </span>
                </td>
              )}
              {visible.map(([c, ci]) => {
                const cell = topoCell(c, row[ci]);
                return (
                  <td key={ci} className={cell === null ? "cell-null" : undefined}>
                    {cell === null ? "NULL" : cell}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Topologia de replicação/HA: aba do modo DBA, recurso licenciado. */
export function TopologyPanel({ profile, sessionId }: { profile: ConnectionProfile; sessionId: string }) {
  const license = useLicense();
  const ha = useHaStore();
  const licensed = licenseHas(license, "dba");
  const spec = TOPOLOGY[profile.driver];
  const [topo, setTopo] = useState<Topo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [plan, setPlan] = useState<HaPlan | null>(null);
  const [patroniDialog, setPatroniDialog] = useState<null | "hba" | "params" | "restart">(null);
  const [slotCreate, setSlotCreate] = useState(false);
  const [windowMs, setWindowMs] = useState(WINDOWS[1].ms);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [view, setView] = useState<"map" | "table">(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "table" ? "table" : "map";
    } catch {
      return "map";
    }
  });
  const changeView = (v: "map" | "table") => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // sem armazenamento: vale só nesta sessão
    }
  };
  const watched = ha.config.watched.includes(profile.id);

  const refresh = useCallback(async () => {
    if (!spec || !licensed) return;
    setLoading(true);
    try {
      const next = await loadTopology(profile, sessionDeps(sessionId));
      setTopo(next);
      setError(null);
      // Cluster vigiado: o vigia já registra. Senão, a aba aberta alimenta o histórico.
      if (!isWatched(profile.id)) recordSnapshot(profile, snapshotOf(next, Date.now()));
    } catch (e) {
      setError(topoErrorText(e));
      setTopo(null);
    } finally {
      setLoading(false);
    }
  }, [spec, licensed, profile, sessionId]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_SECS * 1000);
    return () => clearInterval(timer);
  }, [refresh]);

  if (!spec) {
    return <div className="topology"><div className="dim">{t("topo.unsupported")}</div></div>;
  }

  if (!licensed) {
    return (
      <div className="topology">
        <div className="topo-locked">
          <b>{t("topo.locked.title")}</b>
          <span className="dim">{t(license.state === "expired" ? "topo.locked.expired" : "topo.locked.hint")}</span>
        </div>
      </div>
    );
  }

  const alerts = topo ? topoAlerts(topo) : [];
  const history = ha.history[profile.id];
  const now = Date.now();
  const hasLag = !!history && Object.keys(history.series).length > 0;
  const chips = topo ? clusterChips(topo) : [];
  const showMap = !!topo && topo.nodes.length > 0;
  // Ações do cluster num menu só: as que mudam o cluster primeiro, depois as telas de configuração.
  const clusterMenu: MenuItem[] = topo
    ? [
        ...clusterActions(topo).map((p) => ({ label: p.title, onClick: () => setPlan(p) })),
        ...(topo.patroni
          ? [
              { separator: true },
              { label: t("topo.map.params"), onClick: () => setPatroniDialog("params") },
              { label: t("topo.map.hba"), onClick: () => setPatroniDialog("hba") },
            ]
          : []),
      ]
    : [];

  return (
    <div className="topology">
      <div className="topo-head">
        <span className="topo-engine">
          <EngineIcon driver={profile.driver} />
        </span>
        <span className="topo-cluster">{topo?.cluster ?? ENGINES[profile.driver].label}</span>
        <span className={`topo-role role-${topo?.role === "primary" ? "primary" : "replica"}`}>
          {topo ? t(roleKey[topo.role]) : "…"}
        </span>
        <span className="col-type">{profile.name}</span>
        <span className="topo-head-spacer" />
        {(topo?.patroni?.pending?.length ?? 0) > 0 && (
          <button className="tm-btn warn" onClick={() => setPatroniDialog("restart")}>
            {t("pgr.open", { n: topo!.patroni!.pending!.length })}
          </button>
        )}
        {clusterMenu.length > 0 && (
          <button
            className="tm-btn"
            aria-haspopup="menu"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.left, y: r.bottom + 4, items: clusterMenu });
            }}
          >
            {t("topo.map.clusterMenu")}
            <ChevronDownIcon />
          </button>
        )}
        <label className="monitor-auto" title={t("ha.watch.hint")}>
          <input type="checkbox" checked={watched} onChange={(e) => setWatched(profile.id, e.target.checked)} />
          {t("ha.watch.toggle")}
        </label>
        <button className="tm-btn" onClick={openHaDashboard}>
          <TopologyIcon />
          {t("ha.dashboard.open")}
        </button>
        <button className="tm-btn tm-icon" title={t("common.refresh")} aria-label={t("common.refresh")} onClick={() => void refresh()} disabled={loading}>
          <RefreshIcon />
        </button>
      </div>

      {chips.length > 0 && (
        <div className="topo-chips">
          {chips.map((c) => (
            <span key={c.label} className="topo-chip">
              <span className="k">{c.label}</span>
              <span className={`v${c.tone ? ` ${c.tone}` : ""}`}>{c.value}</span>
            </span>
          ))}
        </div>
      )}

      {error && <div className="query-error" style={{ whiteSpace: "pre-wrap" }}>{error}</div>}

      {topo?.ag
        ?.filter((g) => g.writeBlocked)
        .map((g) => (
          <section key={g.name} className="topo-blocked" role="alert">
            <div className="topo-blocked-text">
              <strong>{t("topo.ag.blockedTitle")}</strong>
              <span>{t(g.writeBlocked!.ok ? "topo.ag.writesBlockedSome" : "topo.ag.writesBlocked", { group: g.name, ok: g.writeBlocked!.ok, n: g.writeBlocked!.need })}</span>
              <span className="dim">{t("topo.ag.blockedHint")}</span>
            </div>
            <div className="topo-blocked-actions">
              {blockedActions(topo, g).map((p) => (
                <button key={p.id} className={`tm-btn${p.danger ? " tm-danger" : ""}`} title={p.title} onClick={() => setPlan(p)}>
                  {p.short}
                </button>
              ))}
            </div>
          </section>
        ))}
      {alerts.some((a) => a.level === "warn" && a.source !== "blocked") && (
        <ul className="topo-alerts">
          {alerts.filter((a) => a.level === "warn" && a.source !== "blocked").map((a, i) => <li key={i}>{a.text}</li>)}
        </ul>
      )}
      {alerts.some((a) => a.level === "info") && (
        <ul className="topo-alerts info">
          {alerts.filter((a) => a.level === "info").map((a, i) => <li key={i}>{a.text}</li>)}
        </ul>
      )}

      {topo?.self.length ? (
        <div className="topo-self">
          {topo.self.map(([k, v]) => (
            <div key={k} className="insights-kpi">
              <span className="insights-kpi-k">{k}</span>
              <span className="insights-kpi-v">{v}</span>
            </div>
          ))}
        </div>
      ) : null}

      {topo && showMap && (
        <div className="topo-replicas">
          <div className="topo-sec-head">
            <span className="col-type">{t("topo.map.title")}</span>
            <span className="rs-tabs" style={{ padding: 0 }} role="tablist" aria-label={t("topo.map.title")}>
              {(["map", "table"] as const).map((v) => (
                <button key={v} role="tab" aria-selected={view === v} className={view === v ? "active" : ""} onClick={() => changeView(v)}>
                  {t(v === "map" ? "topo.map.viewMap" : "topo.map.viewTable")}
                </button>
              ))}
            </span>
          </div>
          {view === "map" && <TopologyMap topo={topo} actionsOf={(n) => nodeActions(topo, n)} onAction={setPlan} />}
        </div>
      )}

      {topo?.sections
        .filter((s) => s.id !== "backups" && !(showMap && view === "map" && isNodeSection(topo, s)))
        .map((s) => (
          <div key={s.id} className="topo-replicas">
            <div className="topo-sec-head">
              <span className="col-type">{s.title}</span>
              {s.id === "slots" && (
                <button className="tm-btn" onClick={() => setSlotCreate(true)}>
                  {t("ha.act.slotNew.open")}
                </button>
              )}
            </div>
            <SectionTable topo={topo} section={s} onAction={setPlan} />
          </div>
        ))}

      {topo && (hasLag || topo.nodes.some((n) => n.lag != null)) && (
        <div className="topo-replicas">
          <div className="topo-sec-head">
            <span className="col-type">{t("ha.history.title")}</span>
            <span className="rs-tabs" style={{ padding: 0 }}>
              {WINDOWS.map((w) => (
                <button key={w.ms} className={windowMs === w.ms ? "active" : ""} onClick={() => setWindowMs(w.ms)}>
                  {w.label}
                </button>
              ))}
            </span>
          </div>
          <LagChart
            history={historyWindow(history, now, windowMs)}
            windowMs={windowMs}
            now={now}
            limit={history ? ha.config.limits[history.unit] : undefined}
          />
          {!watched && <div className="dim field-hint">{t("ha.history.onlyOpen")}</div>}
        </div>
      )}

      {topo?.sections
        .filter((s) => s.id === "backups")
        .map((s) => (
          <div key={s.id} className="topo-replicas">
            <div className="col-type">{s.title}</div>
            {s.hint && <div className="dim field-hint">{s.hint}</div>}
            <SectionTable topo={topo} section={s} onAction={setPlan} />
          </div>
        ))}

      {patroniDialog && topo?.patroni && (() => {
        const common = {
          profile,
          url: topo.patroni.url,
          scope: topo.patroni.scope ?? "patroni",
          onClose: () => {
            setPatroniDialog(null);
            void refresh();
          },
        };
        if (patroniDialog === "hba") return <PgHbaDialog {...common} sessionId={sessionId} />;
        if (patroniDialog === "params") return <PgParamsDialog {...common} sessionId={sessionId} />;
        return <PatroniRestartDialog {...common} pending={topo.patroni.pending ?? []} onDone={() => void refresh()} />;
      })()}

      {slotCreate && topo && (
        <SlotCreateDialog
          sessionId={sessionId}
          topo={topo}
          existing={slotNames(topo)}
          onClose={() => setSlotCreate(false)}
          onNext={(p) => {
            setSlotCreate(false);
            setPlan(p);
          }}
        />
      )}

      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}

      {plan && (
        <HaActionDialog
          plan={plan}
          profile={profile}
          sessionId={sessionId}
          onClose={() => setPlan(null)}
          onDone={() => void refresh()}
        />
      )}
    </div>
  );
}
