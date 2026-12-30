import { useCallback, useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { closeSession, streamStop } from "../api";
import { computeDrop, computeMoveToGroup, computeUngroup, normalizeTabOrder } from "../taborder";
import type { ConnectionProfile, QueryTab, TabGroup } from "../types";

// Re-export para compatibilidade (a lógica pura mora em ../taborder, testada lá).
export { normalizeTabOrder };

interface Args {
  tabs: QueryTab[];
  setTabs: Dispatch<SetStateAction<QueryTab[]>>;
  groups: TabGroup[];
  setGroups: Dispatch<SetStateAction<TabGroup[]>>;
  activeTabId: string | null;
  setActiveTabId: Dispatch<SetStateAction<string | null>>;
  setEditingGroupId: Dispatch<SetStateAction<string | null>>;
  profiles: ConnectionProfile[];
  tabColors: string[];
  newTab: (
    profile: ConnectionProfile,
    initialSql?: string,
    kind?: QueryTab["kind"],
    groupId?: string | null,
  ) => Promise<string>;
}

/**
 * Ciclo de vida de abas em lote e grupos: fechar
 * outras/todas, duplicar, reordenar por drag & drop e agrupar/desagrupar.
 * O fechamento sempre encerra a sessão e o stream da aba.
 */
export function useTabGroups({
  tabs,
  setTabs,
  groups,
  setGroups,
  activeTabId,
  setActiveTabId,
  setEditingGroupId,
  profiles,
  tabColors,
  newTab,
}: Args) {
  const closeOtherTabs = useCallback(
    (keepId: string) => {
      // Fixadas sobrevivem ao "fechar outras".
      for (const t of tabs) {
        if (t.id === keepId || t.pinned) continue;
        if (t.sessionId) void closeSession(t.sessionId);
        if (t.stream) void streamStop(t.stream.id);
      }
      setTabs((prev) => prev.filter((t) => t.id === keepId || t.pinned));
      setActiveTabId(keepId);
    },
    [tabs, setTabs, setActiveTabId],
  );

  /** Fixa/desafixa a aba e reordena (fixadas vão para a esquerda). */
  const togglePin = useCallback(
    (id: string) => {
      setTabs((prev) =>
        normalizeTabOrder(prev.map((t) => (t.id === id ? { ...t, pinned: !t.pinned } : t))),
      );
    },
    [setTabs],
  );

  const duplicateTab = useCallback(
    (id: string) => {
      const tab = tabs.find((t) => t.id === id);
      const profile = profiles.find((p) => p.id === tab?.profileId);
      if (!tab || !profile) return;
      void newTab(profile, tab.sql, "query", tab.groupId);
    },
    [tabs, profiles, newTab],
  );

  const closeAllTabs = useCallback(() => {
    for (const t of tabs) {
      if (t.sessionId) void closeSession(t.sessionId);
      if (t.stream) void streamStop(t.stream.id);
    }
    setTabs([]);
    setActiveTabId(null);
  }, [tabs, setTabs, setActiveTabId]);

  /* ---- drag & drop de abas ---- */

  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);

  const dropTabAt = useCallback(
    (targetIndex: number) => {
      if (!dragTabId) return;
      setTabs((prev) => computeDrop(prev, dragTabId, targetIndex));
      setDragTabId(null);
      setDropIndex(null);
    },
    [dragTabId, setTabs],
  );

  /* ---- grupos de abas ---- */

  const moveTabToGroup = useCallback(
    (tabId: string, groupId: string | null) => {
      setTabs((prev) => computeMoveToGroup(prev, tabId, groupId));
    },
    [setTabs],
  );

  const createGroupWith = useCallback(
    (tabId: string) => {
      const group: TabGroup = {
        id: crypto.randomUUID(),
        name: `Grupo ${groups.length + 1}`,
        color: tabColors[groups.length % tabColors.length],
      };
      setGroups((prev) => [...prev, group]);
      moveTabToGroup(tabId, group.id);
      setEditingGroupId(group.id); // chip já abre em modo renomear
    },
    [groups.length, tabColors, setGroups, moveTabToGroup, setEditingGroupId],
  );

  const closeGroup = useCallback(
    (groupId: string) => {
      for (const t of tabs) {
        if (t.groupId === groupId) {
          if (t.sessionId) void closeSession(t.sessionId);
          if (t.stream) void streamStop(t.stream.id);
        }
      }
      setTabs((prev) => {
        const next = prev.filter((t) => t.groupId !== groupId);
        if (!next.some((t) => t.id === activeTabId)) {
          setActiveTabId(next.length ? next[next.length - 1].id : null);
        }
        return next;
      });
    },
    [tabs, activeTabId, setTabs, setActiveTabId],
  );

  const ungroup = useCallback(
    (groupId: string) => {
      setTabs((prev) => computeUngroup(prev, groupId));
    },
    [setTabs],
  );

  // Grupo sem abas não tem razão de existir.
  useEffect(() => {
    setGroups((prev) => prev.filter((g) => tabs.some((t) => t.groupId === g.id)));
  }, [tabs, setGroups]);

  return {
    closeOtherTabs,
    togglePin,
    duplicateTab,
    closeAllTabs,
    dragTabId,
    dropIndex,
    setDragTabId,
    setDropIndex,
    dropTabAt,
    moveTabToGroup,
    createGroupWith,
    closeGroup,
    ungroup,
  };
}
