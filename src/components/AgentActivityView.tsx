import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { agentAudit } from "../api";
import {
  AGENT_AUDIT_STATUSES,
  auditConnections,
  auditSummary,
  auditDatabases,
  bucketAudit,
  filterAudit,
  fmtElapsed,
  type AgentAuditEntry,
  type AgentAuditStatus,
  auditConnectionOptions,
  auditDay,
} from "../agentaudit";
import { fmtDate, t } from "../i18n";
import { AgentQuickstart } from "./AgentQuickstart";
import { GatesPanel } from "./GatesPanel";
import { useGates } from "../hooks/useGates";
import { ENGINES } from "../engines";
import { highlightSql } from "../sqlhl";
import type { DriverKind } from "../types";
import { Chevron } from "./Icons";

interface Props {
  /** Conexão pré-filtrada (aberta a partir de uma conexão); vazio = todas. */
  initialConnectionId?: string;
}

const statusLabel = (s: AgentAuditStatus) => t(`agents.status.${s}` as const);
/** `injection:2` → «instruction-like ×2»; `tripwire` → «decoy touched». Marca desconhecida aparece como está. */
function flagLabel(f: string): string {
  const [name, n] = f.split(":");
  const key = `agents.flag.${name}` as const;
  const known = ["injection", "hidden-text", "truncated", "tripwire", "objects"].includes(name);
  return known ? t(key as never, { n: n ?? "" }) : f;
}
/** Realce só para engines SQL; os de comando (Mongo, Redis, Kafka…) ficam em texto puro. */
const isSqlDriver = (d: string) => d in ENGINES && ENGINES[d as DriverKind].caps.isSql;
/** Props do elemento que mostra a query do log: SQL colorido (já escapado) ou texto. */
const queryProps = (e: AgentAuditEntry, text: string) =>
  isSqlDriver(e.driver) ? { dangerouslySetInnerHTML: { __html: highlightSql(text) } } : { children: text };

const rowKey = (e: AgentAuditEntry) => `${e.ts}|${e.connection_id}|${e.tool}|${e.query.length}`;

/** «Quando» curto: só a hora hoje, «ontem HH:MM», data curta antes disso (a completa vai no title). */
function whenLabel(ts: number): string {
  const time = fmtDate(ts, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const day = auditDay(ts, Date.now());
  if (day === "today") return time;
  if (day === "yesterday") return `${t("lib.time.yesterday")} ${time}`;
  return fmtDate(ts, { dateStyle: "short", timeStyle: "short" });
}

/** Intervalo do «atualizar sozinho»: o `beltran mcp` grava em outro processo. */
const POLL_MS = 3000;

/**
 * «Atividade dos agentes»: o log de auditoria do servidor MCP — cada query e
 * describe que um agente de IA fez, com desfecho (ok, erro, escrita bloqueada,
 * tempo esgotado, cancelada), linhas e duração. Só leitura.
 */
/** Barras por hora (últimas 24 h) das chamadas filtradas; vermelho = bloqueios/erros/timeouts. */
function ActivityTimeline({ entries }: { entries: AgentAuditEntry[] }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const buckets = useMemo(() => bucketAudit(entries, now, 24), [entries, now]);
  const max = Math.max(1, ...buckets.map((b) => b.total));
  const total = buckets.reduce((s, b) => s + b.total, 0);
  const bad = buckets.reduce((s, b) => s + b.bad, 0);
  // Nada nas últimas 24 h: uma linha só (sem um gráfico vazio ocupando a tela), com a mais recente.
  if (total === 0) {
    const last = entries.reduce((m, e) => Math.max(m, e.ts ?? 0), 0);
    return (
      <div className="agent-timeline agent-timeline-empty dim-text">
        {t("agents.timeline.title")} · {t("agents.timeline.none")}
        {last > 0 && ` · ${t("agents.timeline.lastAt", { when: new Date(last).toLocaleString() })}`}
      </div>
    );
  }
  return (
    <div className="agent-timeline" role="img" aria-label={t("agents.timeline.aria", { n: total, bad })}>
      <div className="agent-timeline-head dim-text">
        {t("agents.timeline.title")} · {t("agents.timeline.sum", { n: total, bad })}
      </div>
      <div className="agent-timeline-bars">
        {buckets.map((b) => {
          const label = `${fmtDate(b.start, { hour: "2-digit", minute: "2-digit" })} — ${t("agents.timeline.bar", { n: b.total, bad: b.bad })}`;
          return (
            <div key={b.start} className="agent-timeline-col" title={label}>
              <div className="agent-timeline-stack" style={{ height: `${(b.total / max) * 100}%` }}>
                {b.bad > 0 && <div className="agent-timeline-bad" style={{ flexGrow: b.bad }} />}
                {b.ok > 0 && <div className="agent-timeline-ok" style={{ flexGrow: b.ok }} />}
              </div>
            </div>
          );
        })}
      </div>
      <div className="agent-timeline-axis dim-text">
        <span>{t("agents.timeline.h24")}</span>
        <span>{t("agents.timeline.now")}</span>
      </div>
    </div>
  );
}

export function AgentActivityView({ initialConnectionId = "" }: Props) {
  const [entries, setEntries] = useState<AgentAuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectionId, setConnectionId] = useState(initialConnectionId);
  const [status, setStatus] = useState<AgentAuditStatus | "">("");
  const [database, setDatabase] = useState("");
  const [text, setText] = useState("");
  const [view, setView] = useState<"activity" | "gates">("activity");
  const [auto, setAuto] = useState(true);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState<string | null>(null);
  // Guia inicial: aberto sozinho enquanto nenhum agente chamou (e só então); o usuário pode alternar.
  const [guideOpen, setGuideOpen] = useState<boolean | null>(null);

  const refresh = useCallback(async () => {
    try {
      setEntries(await agentAudit(2000));
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
    if (!auto) return;
    const id = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(id);
  }, [auto, refresh]);

  const all = entries ?? [];
  const showGuide = guideOpen ?? (entries !== null && all.length === 0);
  const shown = useMemo(() => filterAudit(all, { connectionId, status, text, database }), [all, connectionId, status, text, database]);
  const databases = useMemo(() => auditDatabases(all), [all]);
  const summary = useMemo(() => auditSummary(all), [all]);
  const { gates } = useGates();
  // Filtro por Gate: todos os Gates aparecem (mesmo sem chamadas ainda), mais o que só existe no log
  // (Gate renomeado/removido, conexões de antes dos Gates).
  const connections = useMemo(
    () =>
      auditConnectionOptions(
        // chamadas a um Gate que não existe
        auditConnections(all).map((c) => (c.id === "unknown" ? { ...c, name: t("agents.unknownGate") } : c)),
        gates,
        (name) => t("agents.logOnly", { name }),
      ),
    [all, gates],
  );

  const toggle = (i: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  const copy = async (i: string, sql: string) => {
    await navigator.clipboard.writeText(sql);
    setCopied(i);
    setTimeout(() => setCopied((c) => (c === i ? null : c)), 1400);
  };

  const tabs = (
    <div className="toolbar agent-views" role="tablist">
      {(["gates", "activity"] as const).map((v) => (
        <button key={v} role="tab" aria-selected={view === v} className={view === v ? "active" : ""} title={v === "activity" ? t("agents.hint") : undefined} onClick={() => setView(v)}>
          {t(`gates.tab.${v}`)}
        </button>
      ))}
    </div>
  );

  if (view === "gates") {
    return (
      <div className="monitor agent-activity">
        {tabs}
        <GatesPanel />
      </div>
    );
  }

  return (
    <div className="monitor agent-activity">
      {tabs}
      <div className="toolbar">
        <select
          value={connectionId}
          onChange={(e) => setConnectionId(e.target.value)}
          aria-label={t("agents.col.connection")}
        >
          <option value="">{t("agents.allConnections")}</option>
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {databases.length > 0 && (
          <select value={database} onChange={(e) => setDatabase(e.target.value)} aria-label={t("agents.col.database")}>
            <option value="">{t("agents.allDatabases")}</option>
            {databases.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        )}
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value as AgentAuditStatus | "")}
          aria-label={t("agents.col.status")}
        >
          <option value="">{t("agents.allStatuses")}</option>
          {AGENT_AUDIT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {statusLabel(s)} ({summary[s]})
            </option>
          ))}
        </select>
        <input
          className="agent-search"
          type="search"
          value={text}
          placeholder={t("agents.search")}
          aria-label={t("common.search")}
          onChange={(e) => setText(e.target.value)}
        />
        <button onClick={() => void refresh()}>{t("common.refresh")}</button>
        <label className="monitor-auto">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
          {t("agents.autoRefresh")}
        </label>
        {entries && (
          <span className="toolbar-status dim-text">
            {t("agents.count", { shown: shown.length, total: all.length })}
          </span>
        )}
        <button onClick={() => setGuideOpen(!showGuide)} aria-pressed={showGuide}>
          {t(showGuide ? "agents.qs.hide" : "agents.qs.show")}
        </button>
      </div>

      {showGuide && <AgentQuickstart entries={all} />}

      {error && <div className="query-error">{t("agents.error", { error })}</div>}

      {entries === null && !error && <p className="agent-empty dim-text">{t("common.loading")}</p>}

      {entries !== null && all.length === 0 && !error && !showGuide && <p className="agent-empty dim-text">{t("agents.empty")}</p>}

      {all.length > 0 && <ActivityTimeline entries={shown} />}

      {all.length > 0 && (
        <div className="grid-wrap">
          <div className="grid-scroll">
            <table className="grid-table agent-table">
              <thead>
                <tr>
                  <th>{t("agents.col.time")}</th>
                  <th>{t("agents.col.status")}</th>
                  <th>{t("agents.col.connection")}</th>
                  <th>{t("agents.col.tool")}</th>
                  <th className="num">{t("agents.col.rows")}</th>
                  <th className="num">{t("agents.col.elapsed")}</th>
                  <th>{t("agents.col.client")}</th>
                  <th>{t("agents.col.query")}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((e) => {
                  // Chave estável entre atualizações (linhas novas entram no topo).
                  const i = rowKey(e);
                  const expanded = open.has(i);
                  const rows = e.affected !== undefined && !e.rows ? e.affected : e.rows;
                  return (
                    <Fragment key={i}>
                      <tr className={`agent-row st-${e.status}`} onDoubleClick={() => toggle(i)}>
                        <td className="agent-time">
                          <button
                            className="agent-expand"
                            aria-expanded={expanded}
                            aria-label={t("agents.details")}
                            onClick={() => toggle(i)}
                          >
                            <Chevron open={expanded} />
                          </button>
                          <span title={fmtDate(e.ts, { dateStyle: "full", timeStyle: "medium" })}>
                            {whenLabel(e.ts)}
                          </span>
                        </td>
                        <td>
                          <span className={`agent-badge st-${e.status}`}>{statusLabel(e.status)}</span>
                          {e.approval && (
                            <span className={`agent-badge approval-${e.approval}`}>{t(`agents.approval.${e.approval}`)}</span>
                          )}
                          {(e.flags ?? []).map((f) => (
                            <span key={f} className="agent-badge approval-pending" title={t("agents.flag.hint")}>
                              {flagLabel(f)}
                            </span>
                          ))}
                        </td>
                        <td>
                          {e.connection}
                          {e.database && <span className="dim-text"> / {e.database}</span>}
                          {e.environment === "production" && <span className="agent-env"> prod</span>}
                        </td>
                        <td className="dim-text">{e.tool}</td>
                        <td className="num">{rows ?? "—"}</td>
                        <td className="num">{fmtElapsed(e.elapsed_ms)}</td>
                        <td className="dim-text">{e.client ?? "—"}</td>
                        <td className="agent-query">
                          <code {...queryProps(e, e.query.replace(/\s+/g, " "))} />
                        </td>
                      </tr>
                      {expanded && (
                        <tr className="agent-detail">
                          <td colSpan={8}>
                            <pre {...queryProps(e, e.query)} />
                            {e.error && <pre className="agent-error">{e.error}</pre>}
                            <button onClick={() => void copy(i, e.query)}>
                              {t(copied === i ? "agents.copied" : "agents.copySql")}
                            </button>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                {shown.length === 0 && (
                  <tr>
                    <td colSpan={8} className="dim-text" style={{ textAlign: "center" }}>
                      {t("agents.emptyFilter")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
