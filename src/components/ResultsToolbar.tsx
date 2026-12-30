import type React from "react";
import { ChartIcon, ChevronDownIcon, DetachIcon, DiffIcon, DownloadIcon, EditIcon, GridIcon } from "./Icons";
import type { ExportFormat } from "../export";
import type { MenuItem } from "./ContextMenu";
import { GRID_VIEWS, type GridView } from "./ResultViews";
import { t } from "../i18n";

interface ResultsToolbarProps {
  resultSetCount: number;
  activeResultSet: number;
  onSelectResultSet: (index: number) => void;
  /** Layout de múltiplos result sets: "stacked" (empilhado) ou "tabs" (um por aba). */
  resultLayout?: "stacked" | "tabs";
  onToggleResultLayout?: () => void;
  gridView: GridView;
  onSelectGridView: (v: GridView) => void;
  /** Pode tentar ligar o modo edição (há resultado com colunas e conexão). */
  canEdit: boolean;
  /** Já está editável (source com PK definido). */
  isEditing: boolean;
  onEnableEdit: () => void;
  /** Desliga o modo edição do grid (volta ao resultado normal). */
  onDisableEdit: () => void;
  /** Pode comparar com outra conexão (há resultado e outra conexão). */
  canCompare: boolean;
  onCompare: (e: React.MouseEvent) => void;
  exportNote: string | null;
  /** Grade tem colunas e não está destacada → pode virar gráfico. */
  canChart: boolean;
  chartOn: boolean;
  onToggleChart: () => void;
  detached: boolean;
  onDetach: () => void;
  onReattach: () => void;
  /** Há colunas para exportar/copiar. */
  canExport: boolean;
  /** Exportar como INSERTs SQL faz sentido (dados relacionais). */
  canInserts: boolean;
  onCopyAll: () => void;
  onExport: (format: ExportFormat) => void;
  /** Entra no modo diff (comparar o resultado com o de outra aba). */
  onToggleDiff?: () => void;
  /** Abre um menu (reaproveita o menu de contexto do app) no clique. */
  showMenu: (e: React.MouseEvent, items: MenuItem[]) => void;
}

/** Barra sobre a grade de resultados: abas de result set, gráfico/grade,
 *  destacar janela e ações de exportação. */
export function ResultsToolbar({
  resultSetCount,
  activeResultSet,
  onSelectResultSet,
  resultLayout = "stacked",
  onToggleResultLayout,
  gridView,
  onSelectGridView,
  canEdit,
  isEditing,
  onEnableEdit,
  onDisableEdit,
  canCompare,
  onCompare,
  exportNote,
  canChart,
  chartOn,
  onToggleChart,
  detached,
  onDetach,
  onReattach,
  canExport,
  canInserts,
  onCopyAll,
  onExport,
  onToggleDiff,
  showMenu,
}: ResultsToolbarProps) {
  // Menu único de exportação (colapsa Copiar/CSV/Excel/JSON/INSERTs). Com vários
  // result sets, a barra exporta TODOS (o export por-resultado fica no empilhado).
  const many = resultSetCount > 1;
  const suffix = many ? t("rtoolbar.allSuffix") : "";
  const exportMenu = (e: React.MouseEvent) =>
    showMenu(e, [
      { label: t("results.copyAllTsv"), onClick: onCopyAll },
      { separator: true },
      { label: `CSV (.csv)${suffix}`, onClick: () => onExport("csv") },
      { label: `Excel (.xlsx)${many ? t("rtoolbar.sheetsSuffix") : ""}`, onClick: () => onExport("xlsx") },
      { label: `JSON (.json)${suffix}`, onClick: () => onExport("json") },
      ...(canInserts
        ? [{ label: `INSERTs (SQL)${suffix}`, onClick: () => onExport("sql") }]
        : []),
    ]);
  return (
    <div className="results-toolbar">
      <div className="rs-tabs">
        {resultSetCount > 1 && (
          <button
            className="rs-layout-toggle"
            title={
              resultLayout === "stacked"
                ? t("rtoolbar.stackedHint")
                : t("rtoolbar.tabsHint")
            }
            onClick={onToggleResultLayout}
          >
            {t(resultLayout === "stacked" ? "rtoolbar.stacked" : "rtoolbar.tabs")}
          </button>
        )}
        {resultSetCount > 1 &&
          resultLayout === "tabs" &&
          Array.from({ length: resultSetCount }, (_, i) => (
            <button
              key={i}
              className={i === activeResultSet ? "active" : ""}
              onClick={() => onSelectResultSet(i)}
            >
              {t("results.resultN", { n: i + 1 })}
            </button>
          ))}
      </div>
      {exportNote && <span className="export-note">{exportNote}</span>}
      <div style={{ flex: 1 }} />
      <select
        className="gridview-select"
        value={gridView}
        onChange={(e) => onSelectGridView(e.target.value as GridView)}
        title={t("rtoolbar.viewMode")}
      >
        {GRID_VIEWS.map((v) => (
          <option key={v.id} value={v.id}>
            {t(v.label)}
          </option>
        ))}
      </select>
      {canEdit &&
        (isEditing ? (
          <button
            className="rt-btn rt-icon rt-editing on"
            onClick={onDisableEdit}
            aria-label={t("rtoolbar.exitEdit")}
            title={t("rtoolbar.editingHint")}
          >
            <EditIcon />
          </button>
        ) : (
          <button
            className="rt-btn rt-icon"
            onClick={onEnableEdit}
            aria-label={t("rtoolbar.edit")}
            title={t("rtoolbar.editHint")}
          >
            <EditIcon />
          </button>
        ))}
      {canCompare && (
        <button
          className="rt-btn rt-icon"
          onClick={onCompare}
          aria-label={t("rtoolbar.compare")}
          title={t("rtoolbar.compareHint")}
        >
          <DiffIcon />
        </button>
      )}
      {canChart && (
        <button
          className={`rt-btn rt-icon ${chartOn ? "active" : ""}`}
          onClick={onToggleChart}
          aria-label={t(chartOn ? "rtoolbar.backToGrid" : "rtoolbar.asChart")}
          title={t(chartOn ? "rtoolbar.backToGrid" : "rtoolbar.asChart")}
        >
          {chartOn ? <GridIcon /> : <ChartIcon />}
        </button>
      )}
      <button
        className="rt-btn rt-icon"
        onClick={detached ? onReattach : onDetach}
        aria-label={t(detached ? "rtoolbar.reattach" : "rtoolbar.detach")}
        title={
          detached
            ? t("rtoolbar.reattach")
            : t("rtoolbar.detachHint")
        }
      >
        {detached ? "⊟" : <DetachIcon />}
      </button>
      {onToggleDiff && (
        <button
          className="rt-btn"
          onClick={onToggleDiff}
          title={t("rtoolbar.diffHint")}
        >
          <DiffIcon size={13} /> Diff
        </button>
      )}
      {canExport && (
        <button
          className="rt-btn"
          onClick={exportMenu}
          title={t("rtoolbar.exportHint")}
        >
          <DownloadIcon /> {t("rtoolbar.export")} <span className="rt-caret"><ChevronDownIcon size={9} /></span>
        </button>
      )}
    </div>
  );
}
