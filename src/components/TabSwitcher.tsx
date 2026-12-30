import { useEffect, useMemo, useRef, useState } from "react";
import { tabDisplayTitle } from "../tabtitle";
import { orderForSwitcher, filterTabs, type SwitcherEntry } from "../tabswitcher";
import type { QueryTab } from "../types";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";

interface Props {
  tabs: QueryTab[];
  /** Ids das abas do mais recente ao mais antigo (mru[0] = atual). */
  mru: string[];
  /** Nome da conexão de uma aba (para exibir e buscar). */
  connFor: (tab: QueryTab) => string;
  /** Cor-assinatura (conexão ou engine) para o ponto de identidade da linha. */
  accentFor?: (tab: QueryTab) => string | undefined;
  onPick: (id: string) => void;
  onClose: () => void;
}

const KIND_LABEL: Record<QueryTab["kind"], string> = {
  query: "sql",
  notebook: "doc",
  monitor: "mon",
  diff: "diff",
  agents: "mcp",
};

/** Troca rápida entre abas abertas (⌘E): busca fuzzy por título e conexão,
 *  ordenada por uso recente com a aba anterior no topo. */
export function TabSwitcher({ tabs, mru, connFor, accentFor, onPick, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const rows: SwitcherEntry[] = useMemo(() => {
    const ordered = orderForSwitcher(tabs, mru);
    const entries = ordered.map((tab) => ({ tab, conn: connFor(tab) }));
    return filterTabs(entries, query);
  }, [tabs, mru, connFor, query]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  useEffect(() => {
    setSelected(0);
  }, [query]);
  useEffect(() => {
    rowRefs.current[selected]?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const pick = (entry: SwitcherEntry | undefined) => {
    if (!entry) return;
    onClose();
    onPick(entry.tab.id);
  };

  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={onClose}>
      <div className="palette tabswitcher" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          value={query}
          placeholder={t("switcher.placeholder")}
          aria-label={t("switcher.aria")}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") {
              e.preventDefault();
              setSelected((s) => Math.min(s + 1, rows.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSelected((s) => Math.max(s - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              pick(rows[selected]);
            }
          }}
        />
        <div className="palette-list">
          {rows.map((entry, i) => (
            <button
              key={entry.tab.id}
              ref={(el) => {
                rowRefs.current[i] = el;
              }}
              className={`palette-item tsw-item ${i === selected ? "active" : ""}`}
              onMouseMove={() => setSelected(i)}
              onClick={() => pick(entry)}
            >
              <span
                className="tsw-dot"
                style={{ background: accentFor?.(entry.tab) ?? "transparent" }}
              />
              <span className="tsw-kind">{KIND_LABEL[entry.tab.kind]}</span>
              <span className="palette-label tsw-title">
                {tabDisplayTitle(entry.tab, tabs)}
              </span>
              <span className="tsw-conn">{entry.conn}</span>
            </button>
          ))}
          {rows.length === 0 && <div className="palette-empty">{t("switcher.empty")}</div>}
        </div>
      </div>
    </div>
  );
}
