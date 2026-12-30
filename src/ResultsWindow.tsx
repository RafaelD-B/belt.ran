import { useEffect, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { ResultsGrid } from "./components/ResultsGrid";
import { AltResultView, GRID_VIEWS, type GridView } from "./components/ResultViews";
import { ContextMenu } from "./components/ContextMenu";
import type { MenuItem, MenuState } from "./components/ContextMenu";
import { exportResultSet } from "./export";
import type { ExportFormat } from "./export";
import type { DriverKind, ResultSet } from "./types";
import "./App.css";
import { t, tn } from "./i18n";

export interface ResultsPayload {
  resultSets: ResultSet[];
  activeIndex: number;
  title: string;
  elapsedMs: number;
  rows: number;
  driver?: DriverKind;
  table?: string;
}

/** Janela destacada de resultados: recebe o result set por evento do Tauri
 *  e renderiza o grid num monitor separado. */
export function ResultsWindow() {
  const [payload, setPayload] = useState<ResultsPayload | null>(null);
  const [active, setActive] = useState(0);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // Mesma preferência da janela principal (empilhado × abas), sincronizada via
  // localStorage (mesma origem) — inclusive quando muda com a janela aberta.
  const [gridView, setGridView] = useState<GridView>("table");
  // Formato (tabela/tree/…) POR GRID no modo empilhado (chaveado pelo índice).
  const [stackViews, setStackViews] = useState<Record<number, GridView>>({});
  // Aba que esta janela representa (?tab=<id>) — usada para pedir edição à principal.
  const tabId = new URLSearchParams(window.location.search).get("tab") ?? "";
  const [layout, setLayout] = useState<"stacked" | "tabs">(
    () => (localStorage.getItem("beltran.resultLayout") === "tabs" ? "tabs" : "stacked"),
  );
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === "beltran.resultLayout") setLayout(e.newValue === "tabs" ? "tabs" : "stacked");
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    // qual aba esta janela representa (?tab=<id>)
    const tabId = new URLSearchParams(window.location.search).get("tab") ?? "";
    const suppress = (e: MouseEvent) => e.preventDefault();
    document.addEventListener("contextmenu", suppress);
    const un = listen<ResultsPayload>(`results-update:${tabId}`, (ev) => {
      setPayload(ev.payload);
      setActive(ev.payload.activeIndex ?? 0);
    });
    // avisa a janela principal (com o id da aba) → recebe o payload atual
    void emit("results-ready", tabId);
    return () => {
      document.removeEventListener("contextmenu", suppress);
      void un.then((f) => f());
    };
  }, []);

  const showMenu = (e: React.MouseEvent, items: MenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  const rs = payload?.resultSets[active];

  const doExport = async (format: ExportFormat, set = rs) => {
    if (!set) return;
    try {
      const path = await exportResultSet(set, format, {
        driver: payload?.driver,
        table: payload?.table,
      });
      if (path) {
        setNote(`exportado: ${path}`);
        setTimeout(() => setNote(null), 4000);
      }
    } catch (e) {
      setNote(t("note.exportFailed", { error: String(e) }));
    }
  };

  const copyAll = (set = rs) => {
    if (!set) return;
    const header = set.columns.map((c) => c.name).join("\t");
    const lines = set.rows.map((row) => row.map((v) => v ?? "").join("\t"));
    void navigator.clipboard.writeText([header, ...lines].join("\n"));
    setNote("copiado");
    setTimeout(() => setNote(null), 2000);
  };

  return (
    <div className="results-window">
      <div className="results-toolbar">
        <span className="plan-header">
          {payload ? payload.title : t("rwin.title")}
          {payload && (
            <span className="col-type">
              {" "}
              {payload.elapsedMs} ms · {payload.rows} linha(s)
            </span>
          )}
        </span>
        {note && <span className="toolbar-status">{note}</span>}
        <div style={{ flex: 1 }} />
        {payload && payload.resultSets.length > 1 && (
          <button
            className="rs-layout-toggle"
            title={
              layout === "stacked"
                ? t("rtoolbar.stackedHint")
                : t("rtoolbar.tabsHint")
            }
            onClick={() => {
              const next = layout === "stacked" ? "tabs" : "stacked";
              setLayout(next);
              try {
                localStorage.setItem("beltran.resultLayout", next);
              } catch {
                // localStorage indisponível: mantém só o estado local desta janela
              }
            }}
          >
            {t(layout === "stacked" ? "rtoolbar.stacked" : "rtoolbar.tabs")}
          </button>
        )}
        {payload && rs && rs.columns.length > 0 && (
          <>
            <button
              className="rs-layout-toggle"
              title={t("rwin.editHint")}
              onClick={() => {
                void emit("results-request-edit", tabId);
                setNote(t("rwin.openingToEdit"));
              }}
            >
              {t("rwin.edit")}
            </button>
            <select
              className="gridview-select"
              value={gridView}
              onChange={(e) => setGridView(e.target.value as GridView)}
              title={t("rtoolbar.viewMode")}
            >
              {GRID_VIEWS.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
            <button
              className="rs-layout-toggle"
              title={t("rwin.exportHint")}
              onClick={(e) =>
                showMenu(e, [
                  { label: t("results.copyAllTsv"), onClick: () => copyAll() },
                  { label: t("results.exportCsv"), onClick: () => void doExport("csv") },
                  { label: t("results.exportXlsx"), onClick: () => void doExport("xlsx") },
                  { label: t("results.exportJson"), onClick: () => void doExport("json") },
                ])
              }
            >
              {t("results.exportShort")}
            </button>
          </>
        )}
      </div>

      {!payload && (
        <div className="grid-message dim">
          {t("rwin.waiting")}
        </div>
      )}

      {payload && payload.resultSets.length > 1 && layout === "tabs" && (
        <div className="rs-tabs">
          {payload.resultSets.map((_, i) => (
            <button key={i} className={i === active ? "active" : ""} onClick={() => setActive(i)}>
              {t("results.resultN", { n: i + 1 })}
            </button>
          ))}
        </div>
      )}

      {/* Empilhado: todos os result sets um embaixo do outro (só em tabela). */}
      {payload && payload.resultSets.length > 1 && layout === "stacked" && gridView === "table" && (
        <div className="rstack">
          {payload.resultSets.map((set, i) => (
            <div className="rstack-item" key={`${i}:${payload.elapsedMs}`}>
              <div className="rstack-head">
                <span className="rstack-n">{t("results.resultN", { n: i + 1 })}</span>
                <span className="rstack-meta">
                  {set.columns.length > 0
                    ? tn("results.columns", set.columns.length)
                    : tn("results.affectedRows", set.affected_rows ?? 0)}
                </span>
                {set.columns.length > 0 && (
                  <>
                    <select
                      className="gridview-select rstack-view"
                      value={stackViews[i] ?? "table"}
                      onChange={(e) =>
                        setStackViews((prev) => ({ ...prev, [i]: e.target.value as GridView }))
                      }
                      title={t("results.viewModeHint")}
                    >
                      {GRID_VIEWS.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.label}
                        </option>
                      ))}
                    </select>
                    <button
                      className="rstack-export"
                      title={t("results.exportThis")}
                      onClick={(e) =>
                        showMenu(e, [
                          { label: t("results.copyAllTsv"), onClick: () => copyAll(set) },
                          { label: t("results.exportCsv"), onClick: () => void doExport("csv", set) },
                          { label: t("results.exportXlsx"), onClick: () => void doExport("xlsx", set) },
                          { label: t("results.exportJson"), onClick: () => void doExport("json", set) },
                        ])
                      }
                    >
                      {t("results.exportShort")}
                    </button>
                  </>
                )}
              </div>
              {set.columns.length > 0 ? (
                <div className="rstack-grid" style={{ height: Math.min(120 + set.rows.length * 26, 420) }}>
                  {(stackViews[i] ?? "table") === "table" ? (
                    <ResultsGrid
                      resultSet={set}
                      showMenu={showMenu}
                      onExport={(f) => void doExport(f, set)}
                      onCopyAll={() => copyAll(set)}
                    />
                  ) : (
                    <AltResultView resultSet={set} view={stackViews[i]!} />
                  )}
                </div>
              ) : (
                <div className="grid-message dim">{t("results.doneNoRows")}</div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Resultado ativo (único, modo abas, ou qualquer visão != tabela). */}
      {rs &&
        !(payload && payload.resultSets.length > 1 && layout === "stacked" && gridView === "table") &&
        (gridView === "table" ? (
          <ResultsGrid
            key={`${active}:${payload?.title}:${payload?.elapsedMs}`}
            resultSet={rs}
            showMenu={showMenu}
            onExport={(f) => void doExport(f)}
            onCopyAll={() => copyAll()}
          />
        ) : (
          <AltResultView resultSet={rs} view={gridView} />
        ))}

      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
