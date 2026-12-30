import { useCallback, useEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { ConnectionProfile, QueryTab } from "../types";
import { t } from "../i18n";

/**
 * Gerencia os grids destacados em janelas próprias (uma por aba). Cada janela
 * é `results-<tabId>` e recebe só o seu resultado por um evento com escopo no
 * id da aba. Retorna o estado e as ações de destacar/reatachar.
 */
export function useDetachedGrids(
  tabs: QueryTab[],
  profiles: ConnectionProfile[],
  tabsRef: MutableRefObject<QueryTab[]>,
) {
  const [detachedTabs, setDetachedTabs] = useState<Set<string>>(new Set());
  const detachedTabsRef = useRef<Set<string>>(detachedTabs);
  detachedTabsRef.current = detachedTabs;

  // Envia o resultado de UMA aba para a janela destacada dela.
  const emitResultsFor = useCallback(
    (tab: QueryTab) => {
      if (!tab.outcome) return;
      const profile = profiles.find((p) => p.id === tab.profileId);
      const rows = tab.outcome.result_sets.reduce((a, rs) => a + rs.rows.length, 0);
      void emit(`results-update:${tab.id}`, {
        resultSets: tab.outcome.result_sets,
        activeIndex: tab.activeResultSet,
        title: tab.title,
        elapsedMs: tab.outcome.elapsed_ms,
        rows,
        driver: profile?.driver,
        table: tab.source ? `${tab.source.namespace}.${tab.source.table}` : undefined,
      });
    },
    [profiles],
  );

  // Reenvia para cada janela destacada sempre que seus resultados mudam.
  useEffect(() => {
    for (const id of detachedTabs) {
      const tab = tabs.find((t) => t.id === id);
      if (tab) emitResultsFor(tab);
    }
  }, [tabs, detachedTabs, emitResultsFor]);

  const detachGrid = useCallback(async (tabId: string) => {
    const label = `results-${tabId}`;
    const existing = await WebviewWindow.getByLabel(label);
    if (!existing) {
      const win = new WebviewWindow(label, {
        url: `index.html?view=results&tab=${tabId}`,
        title: `belt.ran — ${t("results.tab.results")}`,
        width: 960,
        height: 640,
      });
      win.once("tauri://destroyed", () =>
        setDetachedTabs((prev) => {
          const next = new Set(prev);
          next.delete(tabId);
          return next;
        }),
      );
    } else {
      void existing.setFocus();
    }
    setDetachedTabs((prev) => new Set(prev).add(tabId));
  }, []);

  const reattachGrid = useCallback(async (tabId: string) => {
    setDetachedTabs((prev) => {
      const next = new Set(prev);
      next.delete(tabId);
      return next;
    });
    const existing = await WebviewWindow.getByLabel(`results-${tabId}`);
    if (existing) void existing.close();
  }, []);

  // Cada janela avisa quando está pronta (com seu tabId) → reenvia o payload.
  useEffect(() => {
    const un = listen<string>("results-ready", (ev) => {
      const tabId = ev.payload;
      if (!detachedTabsRef.current.has(tabId)) return;
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (tab) emitResultsFor(tab);
    });
    return () => void un.then((f) => f());
  }, [emitResultsFor, tabsRef]);

  return { detachedTabs, detachedTabsRef, detachGrid, reattachGrid };
}
