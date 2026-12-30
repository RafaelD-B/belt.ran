import type React from "react";
import type { HistoryEntry } from "../history";
import type { SavedQuery } from "../savedqueries";
import type { QueryLibrary as Library } from "../hooks/useQueryLibrary";
import type { MenuItem } from "./ContextMenu";
import { HistoryBrowser } from "./HistoryBrowser";
import { SavedBrowser } from "./SavedBrowser";
import { BookmarkIcon, ClockIcon, CloseIcon } from "./Icons";
import { modalA11y } from "../modala11y";
import { t } from "../i18n";

export type QueriesTab = "history" | "saved";

interface Props {
  tab: QueriesTab;
  onTab: (tab: QueriesTab) => void;
  onClose: () => void;
  library: Library;
  history: HistoryEntry[];
  profileIds: ReadonlySet<string>;
  onOpenQuery: (q: SavedQuery) => void;
  onOpenHistory: (h: HistoryEntry) => void;
  onSaveHistory: (h: HistoryEntry) => void;
  onExportHistory: () => void;
  onClearHistory: () => void;
  onPruneHistory: (days: number) => void;
  showMenu: (e: React.MouseEvent, items: MenuItem[]) => void;
  askText: (
    title: string,
    initial: string,
    onConfirm: (value: string) => void,
    opts?: { placeholder?: string; confirmLabel?: string },
  ) => void;
}

/**
 * Janela «Consultas»: Histórico e Salvas no mesmo lugar, com o mesmo desenho (recortes · lista ·
 * SQL). Substitui os painéis «Histórico» e «Salvas» da barra lateral, que espremiam o explorer.
 */
export function QueriesWindow(p: Props) {
  const tabBtn = (id: QueriesTab, icon: React.ReactNode, label: string, count: number) => (
    <button
      role="tab"
      aria-selected={p.tab === id}
      className={`qw-tab ${p.tab === id ? "active" : ""}`}
      onClick={() => p.onTab(id)}
    >
      {icon} {label} <span className="qw-count">{count}</span>
    </button>
  );
  const savedCount = p.library.queries.filter((q) => q.kind !== "doc").length;
  return (
    <div className="modal-backdrop library-backdrop" onMouseDown={p.onClose}>
      <div
        className="library queries-window"
        ref={modalA11y}
        role="dialog"
        aria-label={t("qw.title")}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") p.onClose();
        }}
      >
        <header className="library-header qw-header">
          <div className="qw-tabs" role="tablist">
            {tabBtn("history", <ClockIcon />, t("qw.history"), p.history.length)}
            {tabBtn("saved", <BookmarkIcon filled />, t("qw.saved"), savedCount)}
          </div>
          <button className="library-close" onClick={p.onClose} title={t("lib.closeHint")} aria-label={t("lib.closeHint")}>
            <CloseIcon />
          </button>
        </header>
        {p.tab === "history" ? (
          <HistoryBrowser
            history={p.history}
            profileIds={p.profileIds}
            onOpen={p.onOpenHistory}
            onSave={p.onSaveHistory}
            onExport={p.onExportHistory}
            onClear={p.onClearHistory}
            onPrune={p.onPruneHistory}
          />
        ) : (
          <SavedBrowser library={p.library} onOpenQuery={p.onOpenQuery} showMenu={p.showMenu} askText={p.askText} />
        )}
      </div>
    </div>
  );
}
