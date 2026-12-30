import React, { useRef } from "react";
import { TabName } from "./TabName";
import { tabDisplayTitle } from "../tabtitle";
import type { Dispatch, SetStateAction } from "react";
import { ActivityIcon, AgentIcon, CloseIcon, CopilotIcon, DiffIcon, EngineIcon, NotebookIcon, PinIcon, PlusIcon, VerticalTabsIcon } from "./Icons";
import { ENGINES } from "../engines";
import { AI_ENABLED } from "../features";
import type { MenuItem } from "./ContextMenu";
import type { ConnectionProfile, DriverKind, QueryTab, TabGroup } from "../types";
import { tabEnvClass, tabColor } from "../tabident";
import { kbd } from "../platform";
import { t } from "../i18n";
import { TabOverflow } from "./TabOverflow";

interface TabBarProps {
  tabs: QueryTab[];
  groups: TabGroup[];
  activeTabId: string | null;
  setActiveTabId: (id: string) => void;
  patchTab: (id: string, patch: Partial<QueryTab>) => void;
  showMenu: (e: React.MouseEvent, items: MenuItem[]) => void;
  tabColors: string[];
  renamingTabId: string | null;
  setRenamingTabId: Dispatch<SetStateAction<string | null>>;
  editingGroupId: string | null;
  setEditingGroupId: Dispatch<SetStateAction<string | null>>;
  setGroups: Dispatch<SetStateAction<TabGroup[]>>;
  duplicateTab: (id: string) => void;
  togglePin: (id: string) => void;
  closeTab: (id: string) => void;
  closeOtherTabs: (id: string) => void;
  closeAllTabs: () => void;
  createGroupWith: (id: string) => void;
  moveTabToGroup: (tabId: string, groupId: string | null) => void;
  ungroup: (id: string) => void;
  closeGroup: (id: string) => void;
  dragTabId: string | null;
  dropIndex: number | null;
  setDragTabId: Dispatch<SetStateAction<string | null>>;
  setDropIndex: Dispatch<SetStateAction<number | null>>;
  dropTabAt: (index: number) => void;
  onTabPointerDown: (e: React.MouseEvent, tabId: string) => void;
  onNewTab: () => void;
  onToggleVertical: () => void;
  /** Modo diff (comparar abas lado a lado). */
  diffMode?: boolean;
  onToggleDiff?: () => void;
  aiOpen: boolean;
  setAiOpen: Dispatch<SetStateAction<boolean>>;
  /** Engine da conexão de uma aba (ícone de identidade na aba). */
  driverFor: (profileId: string) => DriverKind | undefined;
  /** Perfil da aba (para cor/ambiente da conexão na aba). */
  profileFor: (profileId: string) => ConnectionProfile | undefined;
}

/** Barra de abas: reordenação (drag), grupos coloridos e o toggle do copiloto. */
export function TabBar({
  tabs,
  groups,
  activeTabId,
  setActiveTabId,
  patchTab,
  showMenu,
  tabColors,
  renamingTabId,
  setRenamingTabId,
  editingGroupId,
  setEditingGroupId,
  setGroups,
  duplicateTab,
  togglePin,
  closeTab,
  closeOtherTabs,
  closeAllTabs,
  createGroupWith,
  moveTabToGroup,
  ungroup,
  closeGroup,
  dragTabId,
  dropIndex,
  onTabPointerDown,
  onNewTab,
  onToggleVertical,
  diffMode,
  onToggleDiff,
  aiOpen,
  setAiOpen,
  driverFor,
  profileFor,
}: TabBarProps) {
  const stripRef = useRef<HTMLDivElement>(null);
  return (
    <div className="tabbar">
      <div className="tabbar-tabs" data-tab-axis="x" ref={stripRef}>
      {tabs.map((tab, idx) => {
        const group = groups.find((g) => g.id === tab.groupId);
        const prevGroupId = idx > 0 ? tabs[idx - 1].groupId : null;
        const tabMenu: MenuItem[] = [
          { label: t(tab.pinned ? "tabs.unpin" : "tabs.pin"), onClick: () => togglePin(tab.id) },
          { label: t("common.rename"), onClick: () => setRenamingTabId(tab.id) },
          ...(tab.kind === "query"
            ? [{ label: t("tabs.duplicate"), onClick: () => duplicateTab(tab.id) }]
            : []),
          { separator: true },
          {
            label: t("tabs.color"),
            swatches: {
              colors: [...tabColors, null],
              onPick: (c) => patchTab(tab.id, { color: c }),
            },
          },
          { separator: true },
          { label: t("tabs.newGroup"), onClick: () => createGroupWith(tab.id) },
          ...groups
            .filter((g) => g.id !== tab.groupId)
            .map((g) => ({
              label: t("tabs.moveTo", { name: g.name }),
              onClick: () => moveTabToGroup(tab.id, g.id),
            })),
          ...(tab.groupId
            ? [{ label: t("tabs.removeFromGroup"), onClick: () => moveTabToGroup(tab.id, null) }]
            : []),
          { separator: true },
          { label: t("common.close"), onClick: () => closeTab(tab.id) },
          {
            label: t("tabs.closeOthers"),
            disabled: tabs.length < 2,
            onClick: () => closeOtherTabs(tab.id),
          },
          { label: t("tabs.closeAll"), onClick: closeAllTabs },
        ];
        return (
          <React.Fragment key={tab.id}>
            {group && tab.groupId !== prevGroupId && (
              <div
                className="group-chip"
                style={{ "--group-color": group.color } as React.CSSProperties}
                title={t("tabs.groupHint")}
                onClick={() => setActiveTabId(tab.id)}
                onDoubleClick={() => setEditingGroupId(group.id)}
                onContextMenu={(e) =>
                  showMenu(e, [
                    { label: t("common.rename"), onClick: () => setEditingGroupId(group.id) },
                    {
                      label: t("tabs.groupColor"),
                      swatches: {
                        colors: tabColors,
                        onPick: (c) =>
                          c &&
                          setGroups((prev) =>
                            prev.map((g) =>
                              g.id === group.id ? { ...g, color: c } : g,
                            ),
                          ),
                      },
                    },
                    { separator: true },
                    { label: t("tabs.ungroup"), onClick: () => ungroup(group.id) },
                    {
                      label: t("tabs.closeGroup"),
                      danger: true,
                      onClick: () => closeGroup(group.id),
                    },
                  ])
                }
              >
                {editingGroupId === group.id ? (
                  <input
                    className="group-rename"
                    autoFocus
                    defaultValue={group.name}
                    onFocus={(e) => e.target.select()}
                    onBlur={(e) => {
                      const name = e.target.value.trim() || group.name;
                      setGroups((prev) =>
                        prev.map((g) => (g.id === group.id ? { ...g, name } : g)),
                      );
                      setEditingGroupId(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                      if (e.key === "Escape") setEditingGroupId(null);
                    }}
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  group.name
                )}
              </div>
            )}
            <div
              className={[
                "tab",
                tab.id === activeTabId ? "active" : "",
                group ? "grouped" : "",
                tab.pinned ? "pinned" : "",
                dropIndex === idx && dragTabId ? "drop-target" : "",
                dragTabId === tab.id ? "dragging" : "",
                tabEnvClass(profileFor(tab.profileId)?.environment),
              ]
                .filter(Boolean)
                .join(" ")}
              data-tab-id={tab.id}
              data-tab-index={idx}
              onMouseDown={(e) => onTabPointerDown(e, tab.id)}
              style={
                {
                  "--tab-accent": tab.color ?? group?.color,
                  "--group-color": group?.color,
                  // Barra de cor: cor por-aba, senão cor da CONEXÃO, senão accent
                  // do engine. (Prod/staging sobrepõem via CSS .tab.env-*.)
                  "--tab-color": tabColor(
                    tab.color,
                    profileFor(tab.profileId)?.color,
                    driverFor(tab.profileId)
                      ? ENGINES[driverFor(tab.profileId)!].accent
                      : undefined,
                  ),
                } as React.CSSProperties
              }
              onClick={() => setActiveTabId(tab.id)}
              onDoubleClick={() => setRenamingTabId(tab.id)}
              onContextMenu={(e) => showMenu(e, tabMenu)}
            >
              {tab.pinned && (
                <span
                  className="tab-pin"
                  title={t("tabs.pinnedHint")}
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePin(tab.id);
                  }}
                >
                  <PinIcon />
                </span>
              )}
              {tab.color && !tab.pinned && (
                <span className="tab-dot" style={{ background: tab.color }} />
              )}
              {tab.executing ? (
                // Executando: o spinner ocupa o slot do ícone do engine (posição
                // saliente, alinhada ao título) — sinaliza "esta aba está rodando".
                <span className="tab-engine">
                  <span className="spinner" />
                </span>
              ) : (
                tab.kind !== "diff" && driverFor(tab.profileId) && (
                  <span className="tab-engine">
                    <EngineIcon driver={driverFor(tab.profileId)!} />
                  </span>
                )
              )}
              {renamingTabId === tab.id ? (
                <input
                  className="tab-rename"
                  autoFocus
                  defaultValue={tab.title}
                  onFocus={(e) => e.target.select()}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={(e) => {
                    const name = e.target.value.trim();
                    if (name) patchTab(tab.id, { title: name });
                    setRenamingTabId(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    if (e.key === "Escape") setRenamingTabId(null);
                  }}
                />
              ) : (
                <span className="tab-title">
                  {tab.kind === "monitor" && <ActivityIcon />}
                  {tab.kind === "diff" && <span className="tab-emoji"><DiffIcon size={13} /> </span>}
                  {tab.kind === "agents" && <AgentIcon />}
                  {tab.kind === "notebook" && <NotebookIcon />}
                  <TabName text={tabDisplayTitle(tab, tabs)} />
                </span>
              )}
              <button
                className="tab-close"
                aria-label={t("palette.cmd.closeTab")}
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(tab.id);
                }}
              >
                <CloseIcon />
              </button>
            </div>
          </React.Fragment>
        );
      })}
      <button
        className="tab-add"
        aria-label={t("tabs.newTab")}
        title={t("tabs.newTabHint", { key: kbd("T") })}
        onClick={onNewTab}
      >
        <PlusIcon />
      </button>
      </div>
      <TabOverflow stripRef={stripRef} tabs={tabs} activeTabId={activeTabId} onPick={setActiveTabId} showMenu={showMenu} />
      <button
        className="tab-add"
        aria-label={t("tabs.vertical")}
        title={t("tabs.verticalHint")}
        onClick={onToggleVertical}
      >
        <VerticalTabsIcon />
      </button>
      {onToggleDiff && (
        <button
          className={`tab-add ${diffMode ? "active" : ""}`}
          aria-label={t("tabs.diff")}
          title={t("tabs.diffHint")}
          onClick={onToggleDiff}
        >
          <DiffIcon />
        </button>
      )}
      {AI_ENABLED && (
        <button
          className={`tab-add ai-toggle ${aiOpen ? "active" : ""}`}
          aria-label={t("ai.title")}
          title={`Copiloto SQL (${kbd("I")})`}
          onClick={() => setAiOpen((v) => !v)}
        >
          <CopilotIcon />
        </button>
      )}
      {tabs.length === 0 && <div className="tabbar-hint">{t("tabbar.hint")}</div>}
    </div>
  );
}
