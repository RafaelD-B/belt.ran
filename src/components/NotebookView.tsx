import { useMemo, useState } from "react";
import { execute } from "../api";
import { diffLines, diffStat } from "../linediff";
import { completionCatalogFor } from "../catalog";
import { findBindVars, applyBindVars } from "../sqlcursor";
import { highlightSql } from "../sqlhl";
import { renderMarkdown } from "../notebookmd";
import { currentCells } from "../savedqueries";
import { CloseIcon, DownloadIcon, LinkIcon, NotebookIcon, PlayIcon } from "./Icons";
import { ConnIndicator } from "./ConnIndicator";
import { ENGINES } from "../engines";
import { effectiveProfileId, cellConnDiffers, setCellConn, pickCellSession } from "../notebookconn";
import type { QueryLibrary } from "../hooks/useQueryLibrary";
import type { ChartConfig, ConnectionProfile, NotebookCell, QueryTab } from "../types";
import { fmtDate, fmtNumber, t, tn } from "../i18n";

const MAX_ROWS_SHOWN = 200;

/** Gráfico configurável do resultado (rótulo × valor · barra/linha). */
function ChartResult({
  cell,
  onChart,
}: {
  cell: NotebookCell;
  onChart: (c: ChartConfig) => void;
}) {
  if (cell.error) return <div className="nb-error">{cell.error}</div>;
  const rs = cell.outcome?.result_sets?.[0];
  if (!rs || rs.rows.length === 0)
    return <div className="nb-result-note dim">{t("nb.chart.needData")}</div>;

  // Coluna numérica padrão (última que parece número).
  const autoVal = () => {
    for (let c = rs.columns.length - 1; c >= 0; c--) {
      if (rs.rows.some((r) => r[c] != null && !Number.isNaN(Number(r[c])))) return c;
    }
    return rs.columns.length - 1;
  };
  const cfg: ChartConfig = cell.chart ?? { label: 0, value: autoVal(), type: "bar" };
  const labelCol = Math.min(cfg.label, rs.columns.length - 1);
  const valCol = Math.min(cfg.value, rs.columns.length - 1);

  const rows = rs.rows.slice(0, 40).map((r) => ({
    label: r[labelCol] == null ? "∅" : String(r[labelCol]),
    value: Number(r[valCol] ?? 0) || 0,
  }));
  const max = rows.reduce((m, r) => Math.max(m, r.value), 0) || 1;

  const ColSelect = ({ which }: { which: "label" | "value" }) => (
    <select
      className="nb-chart-sel"
      value={which === "label" ? labelCol : valCol}
      onChange={(e) => onChart({ ...cfg, [which]: Number(e.target.value) })}
    >
      {rs.columns.map((c, i) => (
        <option key={i} value={i}>
          {c.name}
        </option>
      ))}
    </select>
  );

  return (
    <div className="nb-chart">
      <div className="nb-chart-bar">
        <span className="dim">{t("nb.chart.label")}</span>
        <ColSelect which="label" />
        <span className="dim">{t("nb.chart.value")}</span>
        <ColSelect which="value" />
        <select
          className="nb-chart-sel"
          value={cfg.type}
          onChange={(e) => onChart({ ...cfg, type: e.target.value as ChartConfig["type"] })}
        >
          <option value="bar">{t("nb.chart.bar")}</option>
          <option value="line">{t("nb.chart.line")}</option>
          <option value="pie">{t("nb.chart.pie")}</option>
        </select>
      </div>

      {cfg.type === "line" ? (
        <LineChart rows={rows} max={max} />
      ) : cfg.type === "pie" ? (
        <PieChart rows={rows} />
      ) : (
        rows.map((r, i) => (
          <div key={i} className="nb-bar-row" title={`${r.label} — ${fmtNumber(r.value)}`}>
            <span className="nb-bar-lab">{r.label}</span>
            <span className="nb-bar-track">
              <span className="nb-bar-fill" style={{ width: `${(r.value / max) * 100}%` }} />
            </span>
            <span className="nb-bar-val">{fmtNumber(r.value)}</span>
          </div>
        ))
      )}
    </div>
  );
}

const PIE_COLORS = [
  "#4d9fff", "#c792ea", "#3fb950", "#f78c6c", "#e0a020",
  "#57c9a5", "#e05c5c", "#82aaff", "#d6a020", "#8be9fd",
];

/** Gráfico de pizza (SVG) + legenda. */
function PieChart({ rows }: { rows: Array<{ label: string; value: number }> }) {
  const total = rows.reduce((s, r) => s + Math.max(0, r.value), 0);
  if (total <= 0) return <div className="nb-result-note dim">{t("nb.chart.noPositive")}</div>;
  const R = 70;
  const C = 80;
  let acc = 0;
  const arcs = rows.map((r, i) => {
    const frac = Math.max(0, r.value) / total;
    const a0 = acc * 2 * Math.PI - Math.PI / 2;
    acc += frac;
    const a1 = acc * 2 * Math.PI - Math.PI / 2;
    const large = frac > 0.5 ? 1 : 0;
    const x0 = C + R * Math.cos(a0);
    const y0 = C + R * Math.sin(a0);
    const x1 = C + R * Math.cos(a1);
    const y1 = C + R * Math.sin(a1);
    const d = frac >= 0.999
      ? `M ${C - R} ${C} A ${R} ${R} 0 1 1 ${C + R} ${C} A ${R} ${R} 0 1 1 ${C - R} ${C}`
      : `M ${C} ${C} L ${x0} ${y0} A ${R} ${R} 0 ${large} 1 ${x1} ${y1} Z`;
    return { d, color: PIE_COLORS[i % PIE_COLORS.length], label: r.label, frac };
  });
  return (
    <div className="nb-pie">
      <svg viewBox={`0 0 ${C * 2} ${C * 2}`} className="nb-pie-svg">
        {arcs.map((a, i) => (
          <path key={i} d={a.d} fill={a.color}>
            <title>{`${a.label} — ${Math.round(a.frac * 100)}%`}</title>
          </path>
        ))}
      </svg>
      <div className="nb-pie-legend">
        {arcs.map((a, i) => (
          <div key={i} className="nb-pie-leg">
            <span className="nb-pie-dot" style={{ background: a.color }} />
            <span className="nb-pie-name">{a.label}</span>
            <span className="nb-pie-pct">{Math.round(a.frac * 100)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Gráfico de linha simples (SVG) para o bloco de gráfico. */
function LineChart({ rows, max }: { rows: Array<{ label: string; value: number }>; max: number }) {
  const W = 620;
  const H = 160;
  const pad = 8;
  const n = rows.length;
  const x = (i: number) => (n <= 1 ? pad : pad + (i * (W - 2 * pad)) / (n - 1));
  const y = (v: number) => H - pad - (v / max) * (H - 2 * pad);
  const pts = rows.map((r, i) => `${x(i)},${y(r.value)}`).join(" ");
  const area = `${pad},${H - pad} ${pts} ${x(n - 1)},${H - pad}`;
  return (
    <div className="nb-line-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="nb-line">
        <polygon points={area} className="nb-line-area" />
        <polyline points={pts} className="nb-line-stroke" />
        {rows.map((r, i) => (
          <circle key={i} cx={x(i)} cy={y(r.value)} r={2.5} className="nb-line-dot">
            <title>{`${r.label} — ${fmtNumber(r.value)}`}</title>
          </circle>
        ))}
      </svg>
    </div>
  );
}

function CellResult({ cell }: { cell: NotebookCell }) {
  if (cell.error) return <div className="nb-error">{cell.error}</div>;
  const rs = cell.outcome?.result_sets?.[0];
  if (!rs) return null;
  if (rs.rows.length === 0) {
    return (
      <div className="nb-result-note dim">
        {rs.affected_rows != null ? tn("results.affectedRows", rs.affected_rows) : tn("results.rows", 0)} ·{" "}
        {cell.outcome?.elapsed_ms} ms
      </div>
    );
  }
  const rows = rs.rows.slice(0, MAX_ROWS_SHOWN);
  return (
    <div className="nb-result">
      <div className="nb-result-scroll">
        <table className="nb-table">
          <thead>
            <tr>
              <th className="nb-idx">#</th>
              {rs.columns.map((c, i) => (
                <th key={i}>{c.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr key={ri}>
                <td className="nb-idx">{ri + 1}</td>
                {row.map((v, ci) => (
                  <td key={ci}>{v === null ? <span className="nb-null">null</span> : String(v)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="nb-result-note dim">
        {rs.rows.length > MAX_ROWS_SHOWN
          ? t("nb.showingOf", { shown: fmtNumber(MAX_ROWS_SHOWN), total: fmtNumber(rs.rows.length) })
          : tn("results.rows", rs.rows.length)}
        {" · "}
        {cell.outcome?.elapsed_ms} ms
      </div>
    </div>
  );
}

/** Serializa os blocos em texto (pro diff de versões). */
function cellsToText(cells: Array<{ kind: string; text: string }>): string {
  return cells.map((c) => `[${c.kind.toUpperCase()}]\n${c.text}`).join("\n\n");
}

export function NotebookView({
  tab,
  patchTab,
  onReconnect,
  profiles,
  onEnsureCellSession,
  onSave,
  zen,
  onToggleZen,
  library,
  onRestoreVersion,
  onOpenMention,
  onExport,
}: {
  tab: QueryTab;
  patchTab: (id: string, patch: Partial<QueryTab>) => void;
  /** (Re)conecta a aba; com `profileId`, aponta o caderno para OUTRA conexão. */
  onReconnect: (profileId?: string) => void;
  /** Conexões disponíveis, para o seletor de conexão do caderno e das células. */
  profiles: ConnectionProfile[];
  /** Notebook híbrido: garante/abre a sessão de uma conexão usada por uma célula. */
  onEnsureCellSession: (profileId: string) => Promise<string | null>;
  /** Salva o caderno na biblioteca (cria Doc ou nova versão). */
  onSave: () => void;
  /** Modo tela cheia (esconde a barra lateral). */
  zen: boolean;
  onToggleZen: () => void;
  library: QueryLibrary;
  onRestoreVersion: (id: string, versionIndex: number) => void;
  /** Abre o alvo de uma @menção (tabela `ns.tabela` ou nome de caderno). */
  onOpenMention: (name: string) => void;
  /** Exporta o caderno como arquivo .md (git). */
  onExport: () => void;
}) {
  const cells = tab.cells ?? [];
  const nbProfile = profiles.find((p) => p.id === tab.profileId);
  const [editing, setEditing] = useState<string | null>(null);
  const [showVersions, setShowVersions] = useState(false);
  const [selVer, setSelVer] = useState(1); // índice da versão antiga p/ comparar
  const [slashCell, setSlashCell] = useState<string | null>(null);
  const [showRefs, setShowRefs] = useState(false);
  const [mention, setMention] = useState<{ cellId: string; query: string } | null>(null);

  // Referências: o que este caderno menciona (@) e quem o referencia.
  const outgoing = useMemo(() => {
    const set = new Set<string>();
    for (const c of cells) {
      if (c.kind !== "md") continue;
      for (const m of c.text.matchAll(/@([\w.]+)/g)) set.add(m[1]);
    }
    return [...set];
  }, [cells]);
  const incoming = useMemo(() => {
    if (!tab.docName) return [];
    const esc = tab.docName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`@${esc}(?![\\w.])`);
    return library.queries
      .filter(
        (q) =>
          q.kind === "doc" &&
          q.id !== tab.docId &&
          currentCells(q).some((c) => c.kind === "md" && re.test(c.text)),
      )
      .map((q) => q.name);
  }, [library.queries, tab.docName, tab.docId]);
  const hasRefs = outgoing.length > 0 || incoming.length > 0;

  // Parâmetros (:nome) usados nas células → campos no topo (reproduzível).
  const params = useMemo(() => {
    const set = new Set<string>();
    for (const c of cells) if (c.kind !== "md") findBindVars(c.text).forEach((p) => set.add(p));
    return [...set];
  }, [cells]);
  const paramVals = tab.docParams ?? {};
  const setParam = (name: string, value: string) =>
    patchTab(tab.id, { docParams: { ...paramVals, [name]: value } });

  // Sugestões de @menção: tabelas do catálogo da conexão + outros cadernos.
  const mentionOptions = (
    query: string,
    profileId: string,
  ): Array<{ label: string; kind: "table" | "doc" }> => {
    const q = query.toLowerCase();
    const out: Array<{ label: string; kind: "table" | "doc" }> = [];
    // Catálogo da conexão EFETIVA da célula (notebook híbrido).
    const cat = profileId ? completionCatalogFor(profileId) : undefined;
    if (cat) {
      for (const [ns, tables] of cat.tables) {
        for (const t of tables) {
          const name = `${ns}.${t}`;
          if (name.toLowerCase().includes(q)) out.push({ label: name, kind: "table" });
          if (out.length >= 8) break;
        }
        if (out.length >= 8) break;
      }
    }
    for (const d of library.queries) {
      if (d.kind === "doc" && d.name.toLowerCase().includes(q)) out.push({ label: d.name, kind: "doc" });
      if (out.length >= 10) break;
    }
    return out.slice(0, 10);
  };
  const applyMention = (cell: NotebookCell, name: string) => {
    patchCell(cell.id, { text: cell.text.replace(/@[\w.]*$/, `@${name} `) });
    setMention(null);
  };

  const doc = tab.docId ? library.queries.find((q) => q.id === tab.docId) : undefined;
  const versions = doc?.versions ?? [];
  const diff = useMemo(() => {
    const old = versions[selVer];
    if (!old) return [];
    return diffLines(cellsToText(old.cells ?? []), cellsToText(cells));
  }, [versions, selVer, cells]);
  const stat = diffStat(diff);

  const setCells = (next: NotebookCell[]) => patchTab(tab.id, { cells: next });
  const patchCell = (id: string, patch: Partial<NotebookCell>) =>
    setCells(cells.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  const addCell = (after: number, kind: NotebookCell["kind"]) => {
    const cell: NotebookCell = { id: crypto.randomUUID(), kind, text: "" };
    const next = [...cells];
    next.splice(after + 1, 0, cell);
    setCells(next);
    if (kind === "md") setEditing(cell.id);
  };
  const removeCell = (id: string) => setCells(cells.filter((c) => c.id !== id));
  const moveCell = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= cells.length) return;
    const next = [...cells];
    [next[i], next[j]] = [next[j], next[i]];
    setCells(next);
  };

  const runCell = async (cell: NotebookCell) => {
    if ((cell.kind !== "sql" && cell.kind !== "chart") || !cell.text.trim()) return;
    // Conexão do arquivo (pelo nome) que não existe aqui: nunca cai na do
    // caderno em silêncio — rodaria no banco errado.
    if (cell.connName && !cell.profileId) {
      patchCell(cell.id, { error: t("nb.connNotFound", { name: cell.connName }) });
      return;
    }
    // Conexão efetiva da célula (própria ou herdada) → sessão viva dela.
    let pick = pickCellSession(cell, tab.profileId, tab.sessionId, tab.cellSessions ?? {});
    if ("error" in pick && cellConnDiffers(cell, tab.profileId)) {
      // Célula em outra conexão ainda sem sessão: abre uma sob demanda.
      const sid = await onEnsureCellSession(effectiveProfileId(cell, tab.profileId));
      if (sid) pick = { sessionId: sid };
    }
    if ("error" in pick) {
      patchCell(cell.id, {
        error: cellConnDiffers(cell, tab.profileId)
          ? t("nb.cellDisconnected")
          : t("nb.disconnected"),
      });
      return;
    }
    patchCell(cell.id, { executing: true, error: null });
    try {
      // Substituição de params consciente do engine da célula: SQL → literal
      // 'valor'; engines de comando (Redis/Kafka/…) → valor cru (user:42).
      const cellDriver = profiles.find((p) => p.id === effectiveProfileId(cell, tab.profileId))?.driver;
      const quote = cellDriver ? ENGINES[cellDriver].caps.isSql : true;
      const sql = params.length ? applyBindVars(cell.text, tab.docParams ?? {}, quote) : cell.text;
      const outcome = await execute(pick.sessionId, sql, 5000);
      patchCell(cell.id, { outcome, error: null, executing: false });
    } catch (e) {
      patchCell(cell.id, { error: String(e), executing: false, outcome: null });
    }
  };

  const runAll = async () => {
    for (const c of cells) if (c.kind === "sql" || c.kind === "chart") await runCell(c);
  };

  // Slash-command: transforma a célula (vazia) no tipo escolhido.
  const applySlash = (cell: NotebookCell, kind: NotebookCell["kind"]) => {
    patchCell(cell.id, { kind, text: "" });
    setSlashCell(null);
    if (kind !== "md") setEditing(cell.id);
  };

  return (
    <div className="notebook">
      <div className="nb-header">
        <span className="nb-emoji"><NotebookIcon /></span>
        <span className="nb-title">{tab.docName ?? t("nb.untitled")}</span>
        {tab.docId && <span className="nb-saved">{t("nb.savedInLibrary")}</span>}
        <span className="nb-actions">
          {hasRefs && (
            <button
              className={`rt-btn ${showRefs ? "active" : ""}`}
              onClick={() => setShowRefs((v) => !v)}
              title={t("nb.refsHint")}
            >
              <LinkIcon /> {t("nb.refs", { n: outgoing.length + incoming.length })}
            </button>
          )}
          {doc && versions.length > 1 && (
            <button
              className={`rt-btn ${showVersions ? "active" : ""}`}
              onClick={() => setShowVersions((v) => !v)}
              title={t("nb.versionsHint")}
            >
              {t("nb.versions", { n: versions.length })}
            </button>
          )}
          <button className="rt-btn" onClick={onExport} title={t("nb.exportHint")}>
            <DownloadIcon /> .md
          </button>
          <button className="rt-btn" onClick={onToggleZen} title={t("nb.zenHint")}>
            {t(zen ? "nb.zenExit" : "nb.zen")}
          </button>
          <button className="rt-btn nb-save" onClick={onSave}>
            {t(tab.docId ? "nb.saveVersion" : "nb.save")}
          </button>
        </span>
      </div>

      {showVersions && doc && (
        <div className="nb-versions">
          <div className="nbv-list">
            <div className="nbv-title">{t("nb.history")}</div>
            {versions.map((v, i) => (
              <div
                key={i}
                className={`nbv-item ${i === 0 ? "cur" : ""} ${i === selVer ? "sel" : ""}`}
                onClick={() => i > 0 && setSelVer(i)}
              >
                <div className="nbv-when">
                  {i === 0 ? t("diff.current") : `v${versions.length - i}`} ·{" "}
                  {fmtDate(v.savedAt)}
                </div>
                {i > 0 && (
                  <button
                    className="nbv-restore"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRestoreVersion(doc.id, i);
                    }}
                    title={t("nb.restoreHint")}
                  >
                    {t("nb.restore")}
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="nbv-diff">
            <div className="nbv-diff-head">
              {t("nb.comparing")} <b>v{versions.length - selVer}</b> → <b>{t("diff.current")}</b>
              <span className="nbv-stat">
                <span className="add">+{stat.add}</span> <span className="del">−{stat.del}</span>
              </span>
            </div>
            <pre className="nbv-diff-body">
              {diff.map((l, i) => (
                <div key={i} className={`dl ${l.kind}`}>
                  <span className="sign">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>
                  {l.text || " "}
                </div>
              ))}
            </pre>
          </div>
        </div>
      )}
      {tab.docConflict && (
        <div className="nb-file-banner" role="status">{t("lib.conflictNoSave")}</div>
      )}
      {tab.docRemoved && !tab.docConflict && (
        <div className="nb-file-banner" role="status">{t("lib.fileRemoved")}</div>
      )}
      <div className="nb-toolbar">
        <button className="rt-btn" onClick={() => void runAll()} disabled={!tab.sessionId}>
          {t("nb.runAll")}
        </button>
        {/* Conexão do caderno: visível e trocável (todas as células rodam nela). */}
        <ConnIndicator
          conn={nbProfile?.name ?? t("toolbar.noConnection")}
          database={tab.database}
          connected={!!tab.sessionId}
          color={nbProfile ? nbProfile.color ?? ENGINES[nbProfile.driver].accent : null}
        />
        <select
          className="nb-conn-select"
          value={tab.profileId}
          title={t("nb.switchConn")}
          onChange={(e) => onReconnect(e.target.value)}
        >
          {profiles.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {!tab.sessionId && (
          <button className="rt-btn" onClick={() => onReconnect()}>
            {t("status.connect")}
          </button>
        )}
        <span className="dim nb-hint">{t("nb.hint")}</span>
      </div>

      {params.length > 0 && (
        <div className="nb-params">
          <span className="nb-params-label">{t("nb.params")}</span>
          {params.map((p) => (
            <label key={p} className="nb-param">
              <span className="nb-param-k">{p}</span>
              <input
                className="nb-param-v"
                value={paramVals[p] ?? ""}
                placeholder={t("nb.chart.value")}
                spellCheck={false}
                onChange={(e) => setParam(p, e.target.value)}
              />
            </label>
          ))}
          <span className="dim nb-params-hint">{t("nb.paramsHint")}</span>
        </div>
      )}

      {showRefs && (
        <div className="nb-refs">
          <div className="nb-refs-col">
            <div className="nb-refs-title">{t("nb.mentions")}</div>
            {outgoing.length === 0 && <div className="dim nb-refs-empty">{t("nb.nothing")}</div>}
            {outgoing.map((name) => (
              <button key={name} className="nb-ref" onClick={() => onOpenMention(name)}>
                <span className="nb-ref-ic">{name.includes(".") ? "▦" : <NotebookIcon />}</span>
                {name}
              </button>
            ))}
          </div>
          <div className="nb-refs-col">
            <div className="nb-refs-title">{t("nb.referencedBy")}</div>
            {incoming.length === 0 && <div className="dim nb-refs-empty">{t("nb.noNotebooks")}</div>}
            {incoming.map((name) => (
              <button key={name} className="nb-ref" onClick={() => onOpenMention(name)}>
                <span className="nb-ref-ic"><NotebookIcon /></span>
                {name}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="nb-cells">
        {cells.map((cell, i) => (
          <div key={cell.id} className={`nb-cell ${cell.kind}`}>
            <div className="nb-cell-gutter">
              <span className="nb-cell-tag">
                {cell.kind === "sql" ? "SQL" : cell.kind === "chart" ? "CHT" : "MD"}
              </span>
              {(cell.kind === "sql" || cell.kind === "chart") && (
                <button
                  className="nb-run"
                  title={t("nb.runCell")}
                  onClick={() => void runCell(cell)}
                  disabled={cell.executing}
                >
                  {cell.executing ? "…" : <PlayIcon />}
                </button>
              )}
              <button className="nb-mini" title={t("nb.moveUp")} onClick={() => moveCell(i, -1)}>
                ↑
              </button>
              <button className="nb-mini" title={t("nb.moveDown")} onClick={() => moveCell(i, 1)}>
                ↓
              </button>
              <button className="nb-mini" title={t("common.remove")} onClick={() => removeCell(cell.id)}>
                <CloseIcon />
              </button>
            </div>

            <div className="nb-cell-body">
              {(cell.kind === "sql" || cell.kind === "chart") && (() => {
                const eff = effectiveProfileId(cell, tab.profileId);
                const effProfile = profiles.find((p) => p.id === eff);
                const missing = cell.connName && !cell.profileId ? cell.connName : null;
                return (
                  <div className="nb-cell-conn">
                    {missing && (
                      <span className="nb-conn-missing" role="status">
                        {t("nb.connNotFound", { name: missing })}
                      </span>
                    )}
                    {!missing && cellConnDiffers(cell, tab.profileId) && (
                      <ConnIndicator
                        conn={effProfile?.name ?? t("nb.connRemoved")}
                        connected={!!(tab.cellSessions?.[eff])}
                        color={effProfile ? effProfile.color ?? ENGINES[effProfile.driver].accent : null}
                      />
                    )}
                    <select
                      className="nb-cell-conn-select"
                      value={missing ? "__missing__" : cell.profileId ?? ""}
                      title={t("nb.cellConnHint")}
                      onChange={(e) =>
                        setCells(
                          cells.map((c) =>
                            c.id === cell.id ? setCellConn(c, e.target.value || null) : c,
                          ),
                        )
                      }
                    >
                      {missing && (
                        <option value="__missing__" disabled>
                          {missing}
                        </option>
                      )}
                      <option value="">{t("nb.cellConnInherit")}</option>
                      {profiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })()}
              {cell.kind === "md" && editing !== cell.id ? (
                <div
                  className="nb-md"
                  onClick={(e) => {
                    const chip = (e.target as HTMLElement).closest(".nb-mention");
                    if (chip?.textContent) {
                      onOpenMention(chip.textContent.replace(/^@/, ""));
                      return;
                    }
                    setEditing(cell.id);
                  }}
                  dangerouslySetInnerHTML={{ __html: renderMarkdown(cell.text || `_${t("nb.emptyText")}_`) }}
                />
              ) : (
                <div className={cell.kind === "md" ? "nb-edit" : "nb-code"}>
                  {cell.kind !== "md" && (
                    <pre
                      className="nb-hl"
                      aria-hidden
                      dangerouslySetInnerHTML={{ __html: highlightSql(cell.text) + "\n" }}
                    />
                  )}
                  <textarea
                    className={`nb-editor ${cell.kind !== "md" ? "nb-code-input" : ""}`}
                    value={cell.text}
                    spellCheck={false}
                    placeholder={
                      cell.kind === "sql"
                        ? t("nb.placeholder.sql")
                        : cell.kind === "chart"
                          ? t("nb.placeholder.chart")
                          : t("nb.placeholder.md")
                    }
                    autoFocus={editing === cell.id}
                    rows={
                      cell.kind === "md"
                        ? Math.min(20, Math.max(2, cell.text.split("\n").length))
                        : undefined
                    }
                    onChange={(e) => {
                      const v = e.target.value;
                      patchCell(cell.id, { text: v });
                      if (v === "/") setSlashCell(cell.id);
                      else if (slashCell === cell.id) setSlashCell(null);
                      if (cell.kind === "md") {
                        const m = v.match(/@([\w.]*)$/);
                        setMention(m ? { cellId: cell.id, query: m[1] } : null);
                      }
                    }}
                    onBlur={() => cell.kind === "md" && setEditing(null)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        e.preventDefault();
                        if (cell.kind === "sql" || cell.kind === "chart") void runCell(cell);
                        else setEditing(null);
                      }
                    }}
                  />
                </div>
              )}
              {mention?.cellId === cell.id &&
                mentionOptions(mention.query, effectiveProfileId(cell, tab.profileId)).length > 0 && (
                <div className="nb-mention-menu">
                  {mentionOptions(mention.query, effectiveProfileId(cell, tab.profileId)).map((o) => (
                    <button key={`${o.kind}:${o.label}`} onClick={() => applyMention(cell, o.label)}>
                      <span className="nb-mention-kind">{o.kind === "doc" ? <NotebookIcon /> : "▦"}</span>
                      {o.label}
                    </button>
                  ))}
                </div>
              )}
              {slashCell === cell.id && (
                <div className="nb-slash">
                  <button onClick={() => applySlash(cell, "md")}>{t("nb.slash.text")}</button>
                  <button onClick={() => applySlash(cell, "sql")}>▶ SQL</button>
                  <button onClick={() => applySlash(cell, "chart")}>{t("nb.slash.chart")}</button>
                </div>
              )}
              {cell.kind === "sql" && <CellResult cell={cell} />}
              {cell.kind === "chart" && (
                <ChartResult cell={cell} onChart={(c) => patchCell(cell.id, { chart: c })} />
              )}
            </div>

            <div className="nb-add-row">
              <button className="nb-add" onClick={() => addCell(i, "sql")}>
                + SQL
              </button>
              <button className="nb-add" onClick={() => addCell(i, "md")}>
                {t("nb.add.text")}
              </button>
              <button className="nb-add" onClick={() => addCell(i, "chart")}>
                {t("nb.add.chart")}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
