import { useEffect, useMemo, useRef, useState } from "react";
import { historyStats } from "../history";
import type { HistoryEntry, HistoryStats } from "../history";
import { filterHistory, groupByDay, historyConnections, oneLine } from "../queryhistory";
import type { HistoryView } from "../queryhistory";
import { highlightSql } from "../sqlhl";
import { fmtDate, t, tn } from "../i18n";
import { ClockIcon, WarnIcon } from "./Icons";

interface Props {
  history: HistoryEntry[];
  /** Conexões que ainda existem (entrada de conexão removida não abre). */
  profileIds: ReadonlySet<string>;
  onOpen: (h: HistoryEntry) => void;
  onSave: (h: HistoryEntry) => void;
  onExport: () => void;
  onClear: () => void;
  /** Apagar as execuções com mais de `days` dias. */
  onPrune: (days: number) => void;
}

const PRUNE_DAYS = [7, 30, 90, 365];

/**
 * Aba «Histórico» da janela Consultas: recortes à esquerda (todas / com erro / por conexão),
 * lista agrupada por dia no meio e o SQL completo à direita. Clique seleciona; duplo-clique ou
 * Enter abre numa aba nova.
 */
export function HistoryBrowser({ history, profileIds, onOpen, onSave, onExport, onClear, onPrune }: Props) {
  const [stats, setStats] = useState<HistoryStats | null>(null);
  useEffect(() => {
    let alive = true;
    void historyStats().then((st) => alive && setStats(st));
    return () => {
      alive = false;
    };
  }, [history]);
  const [view, setView] = useState<HistoryView>({ kind: "all" });
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());

  const conns = useMemo(() => historyConnections(history), [history]);
  const visible = useMemo(() => filterHistory(history, view, search), [history, view, search]);
  const groups = useMemo(() => groupByDay(visible), [visible]);
  const selected = visible.find((h) => h.id === selectedId) ?? visible[0] ?? null;
  const errors = useMemo(() => history.filter((h) => h.error).length, [history]);

  useEffect(() => {
    if (selected) rowRefs.current.get(selected.id)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const move = (delta: number) => {
    if (visible.length === 0) return;
    const i = selected ? visible.indexOf(selected) : -1;
    const next = visible[Math.max(0, Math.min(visible.length - 1, i + delta))];
    setSelectedId(next.id);
  };
  const canOpen = (h: HistoryEntry) => profileIds.has(h.profileId);

  const dayLabel = (day: string) =>
    day === "today" ? t("qw.today") : day === "yesterday" ? t("qw.yesterday") : fmtDate(`${day}T12:00:00`, { dateStyle: "full" });

  const railItem = (v: HistoryView, label: React.ReactNode, count: number, active: boolean) => (
    <div key={v.kind === "conn" ? v.profileId : v.kind} className={`lib-rail-item ${active ? "active" : ""}`} onClick={() => setView(v)}>
      <span className="lib-caret-spacer" />
      <span className="lib-rail-label">{label}</span>
      <span className="lib-rail-count">{count}</span>
    </div>
  );

  return (
    <div
      className="library-body qb-body"
      onKeyDown={(e) => {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          move(1);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          move(-1);
        } else if (e.key === "Enter" && selected && canOpen(selected)) {
          e.preventDefault();
          onOpen(selected);
        }
      }}
    >
      <aside className="library-rail">
        {railItem({ kind: "all" }, t("qw.all"), history.length, view.kind === "all")}
        {railItem({ kind: "errors" }, t("qw.errors"), errors, view.kind === "errors")}
        {conns.length > 0 && (
          <div className="lib-rail-section">
            <span>{t("qw.connections")}</span>
          </div>
        )}
        {conns.map((c) =>
          railItem(
            { kind: "conn", profileId: c.profileId },
            c.name,
            c.count,
            view.kind === "conn" && view.profileId === c.profileId,
          ),
        )}
        <div className="qb-rail-foot">
          {stats && stats.count > 0 && (
            <span className="qb-dim">
              {tn("qw.stored", stats.count)}
              {stats.oldest && <> · {t("qw.since", { date: fmtDate(stats.oldest, { dateStyle: "short" }) })}</>}
            </span>
          )}
          <select
            className="qb-prune"
            aria-label={t("qw.prune")}
            value=""
            disabled={history.length === 0}
            onChange={(e) => {
              const days = Number(e.target.value);
              if (days > 0) onPrune(days);
            }}
          >
            <option value="">{t("qw.prune")}</option>
            {PRUNE_DAYS.map((d) => (
              <option key={d} value={d}>
                {tn("qw.olderThan", d)}
              </option>
            ))}
          </select>
          <button className="qb-link" onClick={onExport} disabled={history.length === 0}>
            {t("side.exportAudit")}
          </button>
          <button className="qb-link qb-link-danger" onClick={onClear} disabled={history.length === 0}>
            {t("side.clearHistory")}
          </button>
        </div>
      </aside>

      <main className="library-main qb-list">
        <div className="qb-list-head">
          <input
            className="qb-search"
            autoFocus
            value={search}
            placeholder={t("qw.searchHistory")}
            spellCheck={false}
            onChange={(e) => setSearch(e.target.value)}
          />
          <span className="library-main-count">{tn("qw.entries", visible.length)}</span>
        </div>
        <div className="qb-scroll" role="listbox" aria-label={t("qw.history")}>
          {visible.length === 0 && (
            <div className="library-empty">{history.length === 0 ? t("qw.emptyHistory") : t("qw.emptyFiltered")}</div>
          )}
          {groups.map((g) => (
            <div key={g.day}>
              <div className="qb-day">{dayLabel(g.day)}</div>
              {g.items.map((h) => (
                <div
                  key={h.id}
                  ref={(el) => {
                    if (el) rowRefs.current.set(h.id, el);
                    else rowRefs.current.delete(h.id);
                  }}
                  role="option"
                  aria-selected={selected?.id === h.id}
                  className={`qb-row ${selected?.id === h.id ? "selected" : ""} ${h.error ? "failed" : ""}`}
                  onClick={() => setSelectedId(h.id)}
                  onDoubleClick={() => canOpen(h) && onOpen(h)}
                  title={t("qw.openHint")}
                >
                  <span className={`qb-status ${h.error ? "err" : "ok"}`} aria-hidden />
                  <span className="qb-sql-line">{oneLine(h.sql)}</span>
                  <span className="qb-row-meta">
                    {h.profileName} · {fmtDate(h.at, { timeStyle: "short" })}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </main>

      <section className="qb-preview" aria-label={t("qw.preview")}>
        {!selected ? (
          <div className="library-empty">{t("qw.selectOne")}</div>
        ) : (
          <>
            <div className="qb-preview-head">
              <div className="qb-preview-title">
                <ClockIcon /> {fmtDate(selected.at, { dateStyle: "medium", timeStyle: "medium" })}
              </div>
              <dl className="qb-facts">
                <dt>{t("qw.connection")}</dt>
                <dd>
                  {selected.profileName}
                  {!canOpen(selected) && <span className="qb-dim"> ({t("qw.connGone")})</span>}
                </dd>
                {selected.elapsedMs != null && (
                  <>
                    <dt>{t("qw.duration")}</dt>
                    <dd>{selected.elapsedMs} ms</dd>
                  </>
                )}
                {selected.rows != null && !selected.error && (
                  <>
                    <dt>{t("qw.result")}</dt>
                    <dd>{tn("results.rows", selected.rows)}</dd>
                  </>
                )}
              </dl>
              {selected.error && (
                <div className="qb-error">
                  <WarnIcon size={12} /> <span>{selected.error}</span>
                </div>
              )}
            </div>
            <pre className="qb-sql" dangerouslySetInnerHTML={{ __html: highlightSql(selected.sql) }} />
            <div className="qb-actions">
              <button className="primary" disabled={!canOpen(selected)} onClick={() => onOpen(selected)}>
                {t("lib.menu.openInTab")}
              </button>
              <button onClick={() => void navigator.clipboard?.writeText(selected.sql)}>{t("qw.copy")}</button>
              <button onClick={() => onSave(selected)}>{t("qw.saveToLibrary")}</button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
