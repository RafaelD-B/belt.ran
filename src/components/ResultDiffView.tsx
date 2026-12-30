import { editorLanguageFor } from "../editorlang";
import { useMemo, useState } from "react";
import Editor from "@monaco-editor/react";
import { alignedGrid, gridCounts } from "../resultdiff";
import type { DriverKind } from "../types";
import { t } from "../i18n";
import { CloseIcon } from "./Icons";
import { EDITOR_FONT_FAMILY } from "../editorfont";

export interface DiffSide {
  /** id da aba, ou "" quando é consulta de rascunho. */
  tabId: string;
  kind: "tab" | "query";
  label: string;
  /** SQL (topo): read-only para aba, editável para consulta de rascunho. */
  top: string;
  columns: string[];
  rows: (string | null)[][];
  driver?: DriverKind;
  /** Estado da consulta de rascunho (só quando kind === "query"). */
  query?: { profileId: string | null; running: boolean; error: string | null; hasRun: boolean };
}

interface Props {
  left: DiffSide | null;
  right: DiffSide | null;
  candidates: { id: string; label: string }[];
  connections: { id: string; label: string }[];
  /** Tema do Monaco (mesmo do editor principal). */
  theme: string;
  /** Foca a conexão do lado no autocomplete (activeProfileId global). */
  onActivate: (side: "a" | "b") => void;
  onPick: (side: "a" | "b", tabId: string) => void;
  onPickQuery: (side: "a" | "b") => void;
  onEditSql: (side: "a" | "b", sql: string) => void;
  onSetConn: (side: "a" | "b", profileId: string) => void;
  /** Executa os dois lados de uma vez (botão central / ⌘Enter). */
  onRunBoth: () => void;
  /** Cancela a consulta em execução de um lado (out-of-band, no servidor). */
  onCancel: (side: "a" | "b") => void;
  dropZone: "a" | "b" | null;
  onClear: (side: "a" | "b") => void;
  onClose: () => void;
}


/** Modo Diff: compara os RESULTADOS de duas fontes.
 *  Topo = as consultas (editor Monaco com realce/autocomplete para rascunho, ou
 *  o SQL da aba). Baixo = as duas grades alinhadas, com realce de linha/célula. */
export function ResultDiffView({
  left,
  right,
  candidates,
  connections,
  theme,
  onActivate,
  onPick,
  onPickQuery,
  onEditSql,
  onSetConn,
  onRunBoth,
  onCancel,
  dropZone,
  onClear,
  onClose,
}: Props) {
  const [ignoreWs, setIgnoreWs] = useState(false);
  const both = left && right;
  const sideReady = (s: DiffSide | null) => !!s && (s.kind === "tab" || !!s.query?.hasRun);
  const aReady = sideReady(left);
  const bReady = sideReady(right);
  const ready = !!both && aReady && bReady;
  const pending = !both
    ? ""
    : !aReady && !bReady
      ? t("rdiff.runBoth")
      : !aReady
        ? t("rdiff.runA")
        : t("rdiff.runB");
  const gridRows = useMemo(
    () => (ready ? alignedGrid(left!.rows, right!.rows, { ignoreWs }) : []),
    [ready, left, right, ignoreWs],
  );
  const counts = useMemo(() => gridCounts(gridRows), [gridRows]);

  const topPane = (side: "a" | "b", s: DiffSide) =>
    s.kind === "query" ? (
      <>
        <div className="dq-h dq-h-query">
          <span className="dq-badge">{side.toUpperCase()}</span>
          <select
            className="dq-conn"
            value={s.query?.profileId ?? ""}
            onChange={(e) => onSetConn(side, e.target.value)}
            title={t("rdiff.connHint")}
          >
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
          {s.query?.running && (
            <>
              <span className="dq-running">{t("toolbar.running")}</span>
              <button
                type="button"
                className="dq-cancel"
                onClick={() => onCancel(side)}
                title={t("toolbar.cancelHint")}
              >
                {t("toolbar.cancel")}
              </button>
            </>
          )}
          {s.query?.error && <span className="dq-err">{t("rdiff.error")}</span>}
        </div>
        <div className="dq-editor">
          <Editor
            language={editorLanguageFor(s.driver)}
            theme={theme}
            path={`diff-${side}.sql`}
            value={s.top}
            onChange={(v) => onEditSql(side, v ?? "")}
            onMount={(editor, monaco) => {
              editor.onDidFocusEditorText(() => onActivate(side));
              // ⌘/Ctrl+Enter executa OS DOIS lados: addCommand SOBRESCREVE o
              // atalho padrão do Monaco (que senão inseriria uma quebra de linha).
              editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => onRunBoth());
            }}
            options={{
              minimap: { enabled: false },
              fontSize: 12.5,
              fontFamily: EDITOR_FONT_FAMILY,
              lineNumbers: "off",
              folding: false,
              scrollBeyondLastLine: false,
              automaticLayout: true,
              padding: { top: 6 },
              wordWrap: "on",
              // Sem o "fantasma" de histórico (é global e mistura conexões);
              // o autocomplete de schema (popup) segue, escopado pela conexão.
              inlineSuggest: { enabled: false },
              quickSuggestions: true,
            }}
          />
        </div>
        {s.query?.error && <div className="dq-errline">{s.query.error}</div>}
      </>
    ) : (
      <>
        <div className="dq-h">{t("rdiff.queryN", { side: side.toUpperCase() })} · {s.label}</div>
        <pre className="dq-sql">{s.top || "— (sem SQL)"}</pre>
      </>
    );

  const headLabel = (s: DiffSide) => (s.kind === "query" ? `${t("rdiff.result")} · ${s.label}` : t("rdiff.result"));

  return (
    <div className="diffview">
      <div className="diffview-bar">
        <span className="diffview-title">Diff ⇄</span>
        <div style={{ flex: 1 }} />
        {both && (left!.kind === "query" || right!.kind === "query") && (
          <button
            className="dv-runboth"
            onClick={onRunBoth}
            title={t("rdiff.runBothHint")}
          >
            ▶ {t("toolbar.run")}
          </button>
        )}
        <div style={{ flex: 1 }} />
        {ready && (
          <>
            <label className="diffview-opt" title={t("rdiff.ignoreWsHint")}>
              <input type="checkbox" checked={ignoreWs} onChange={(e) => setIgnoreWs(e.target.checked)} />
              {t("rdiff.ignoreWs")}
            </label>
            <div className="diffview-counts">
              <span className="dv-c add">+{counts.add}</span>
              <span className="dv-c del">−{counts.del}</span>
              <span className="dv-c mod">~{counts.mod}</span>
            </div>
          </>
        )}
        <button className="rt-btn rt-icon" aria-label={t("rdiff.exit")} title={t("rdiff.exit")} onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      {both ? (
        <>
          <div className="diffview-queries">
            <div className="dq a">{topPane("a", left!)}</div>
            <div className="dq b">{topPane("b", right!)}</div>
          </div>
          <div className="diffview-heads">
            <div className="dv-head a">
              {headLabel(left!)}
              <button className="dv-clear" aria-label={t("rdiff.removeSide", { side: "A" })} title={t("rdiff.removeSide", { side: "A" })} onClick={() => onClear("a")}>
                <CloseIcon />
              </button>
            </div>
            <div className="dv-head b">
              {headLabel(right!)}
              <button className="dv-clear" aria-label={t("rdiff.removeSide", { side: "B" })} title={t("rdiff.removeSide", { side: "B" })} onClick={() => onClear("b")}>
                <CloseIcon />
              </button>
            </div>
          </div>
          {ready ? (
            <div className="diffgrid">
              <GridSide cols={left!.columns} rows={gridRows} pick={(r) => r.a} kindFor={(r) => (r.a === null ? "filler" : r.kind === "add" ? "eq" : r.kind)} lnPick={(r) => r.lnA} />
              <GridSide cols={right!.columns} rows={gridRows} pick={(r) => r.b} kindFor={(r) => (r.b === null ? "filler" : r.kind === "del" ? "eq" : r.kind)} lnPick={(r) => r.lnB} />
            </div>
          ) : (
            <div className="diffview-empty">{pending}</div>
          )}
        </>
      ) : (
        <div className="diffview-drops">
          <DropZone side="a" filled={left} hot={dropZone === "a"} candidates={candidates} onPick={onPick} onPickQuery={onPickQuery} onClear={onClear} />
          <DropZone side="b" filled={right} hot={dropZone === "b"} candidates={candidates} onPick={onPick} onPickQuery={onPickQuery} onClear={onClear} />
        </div>
      )}
    </div>
  );
}

/** Uma grade (A ou B) já alinhada às linhas do diff. */
function GridSide({
  cols,
  rows,
  pick,
  kindFor,
  lnPick,
}: {
  cols: string[];
  rows: ReturnType<typeof alignedGrid>;
  pick: (r: ReturnType<typeof alignedGrid>[number]) => (string | null)[] | null;
  kindFor: (r: ReturnType<typeof alignedGrid>[number]) => string;
  lnPick: (r: ReturnType<typeof alignedGrid>[number]) => number | null;
}) {
  return (
    <div className="diffgrid-side">
      <table className="grid-table diffgrid-table">
        <thead>
          <tr>
            <th className="g-ln" />
            {cols.map((c, i) => (
              <th key={i}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => {
            const cells = pick(r);
            const k = kindFor(r);
            const changed = new Set(r.changed);
            return (
              <tr key={ri} className={`g-${k}`}>
                <td className="g-ln">{lnPick(r) ?? ""}</td>
                {cells === null
                  ? cols.map((_, ci) => <td key={ci} className="g-empty" />)
                  : cols.map((_, ci) => (
                      <td key={ci} className={changed.has(ci) ? "g-cell-changed" : undefined}>
                        {cells[ci] === null ? <span className="cell-null">NULL</span> : cells[ci]}
                      </td>
                    ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DropZone({
  side,
  filled,
  hot,
  candidates,
  onPick,
  onPickQuery,
  onClear,
}: {
  side: "a" | "b";
  filled: DiffSide | null;
  hot: boolean;
  candidates: { id: string; label: string }[];
  onPick: (side: "a" | "b", tabId: string) => void;
  onPickQuery: (side: "a" | "b") => void;
  onClear: (side: "a" | "b") => void;
}) {
  return (
    <div className={`diff-drop${hot ? " hot" : ""}${filled ? " filled" : ""}`} data-diff-zone={side}>
      <span className="diff-drop-badge">{side.toUpperCase()}</span>
      {filled ? (
        <div className="diff-drop-tab">
          <span>{filled.label}</span>
          <button className="dv-clear" aria-label={t("rdiff.removeSide", { side: side.toUpperCase() })} onClick={() => onClear(side)}>
            <CloseIcon />
          </button>
        </div>
      ) : (
        <>
          <select
            className="diff-drop-select"
            value=""
            onChange={(e) => e.target.value && onPick(side, e.target.value)}
          >
            <option value="">{t("rdiff.pickTab")}</option>
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
          <button className="diff-drop-text" onClick={() => onPickQuery(side)}>
            {t("rdiff.writeQuery")}
          </button>
          <div className="diff-drop-hint">{t("rdiff.dropHint")}</div>
        </>
      )}
    </div>
  );
}
