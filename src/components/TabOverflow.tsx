import { useEffect, useState, type RefObject } from "react";
import { tabDisplayTitle } from "../tabtitle";
import type { MenuItem } from "./ContextMenu";
import type { QueryTab } from "../types";
import { t } from "../i18n";

interface Props {
  /** A faixa de abas (`.tabbar-tabs`), que rola na horizontal quando lota. */
  stripRef: RefObject<HTMLDivElement | null>;
  tabs: QueryTab[];
  activeTabId: string | null;
  onPick: (id: string) => void;
  showMenu: (e: React.MouseEvent, items: MenuItem[]) => void;
}

/** Abas (pelo índice) que não estão inteiras à vista na faixa. */
export function hiddenTabIndexes(strip: HTMLElement): number[] {
  const box = strip.getBoundingClientRect();
  const out: number[] = [];
  strip.querySelectorAll<HTMLElement>("[data-tab-index]").forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.left < box.left - 1 || r.right > box.right + 1) out.push(Number(el.dataset.tabIndex));
  });
  return out;
}

/**
 * «»N» no fim da faixa de abas: aparece quando há abas fora da vista e
 * lista TODAS (as escondidas primeiro); escolher uma ativa e a rola para a vista. A aba ativa
 * também é rolada para a vista sempre que muda.
 */
export function TabOverflow({ stripRef, tabs, activeTabId, onPick, showMenu }: Props) {
  const [hidden, setHidden] = useState<number[]>([]);

  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const update = () => setHidden(hiddenTabIndexes(strip));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(strip);
    strip.addEventListener("scroll", update, { passive: true });
    return () => {
      ro.disconnect();
      strip.removeEventListener("scroll", update);
    };
  }, [stripRef, tabs.length]);

  // A aba ativa sempre à vista (atalhos ⌘1…9, Ctrl+Tab, abrir tabela pela árvore).
  useEffect(() => {
    const strip = stripRef.current;
    const idx = tabs.findIndex((x) => x.id === activeTabId);
    const el = strip?.querySelector<HTMLElement>(`[data-tab-index="${idx}"]`);
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId, tabs, stripRef]);

  if (hidden.length === 0) return null;
  const hiddenSet = new Set(hidden);
  const item = (tab: QueryTab): MenuItem => ({
    label: `${tab.id === activeTabId ? "✓ " : "   "}${tabDisplayTitle(tab, tabs)}`,
    onClick: () => onPick(tab.id),
  });
  const offscreen = tabs.filter((_, i) => hiddenSet.has(i));
  const visible = tabs.filter((_, i) => !hiddenSet.has(i));
  return (
    <button
      className="tab-add tab-overflow"
      aria-label={t("tabs.overflow", { n: hidden.length })}
      title={t("tabs.overflow", { n: hidden.length })}
      onClick={(e) =>
        showMenu(e, [...offscreen.map(item), ...(visible.length ? [{ separator: true } as MenuItem] : []), ...visible.map(item)])
      }
    >
      »{hidden.length}
    </button>
  );
}
