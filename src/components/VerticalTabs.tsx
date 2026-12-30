import { useState } from "react";
import { TabName } from "./TabName";
import { tabDisplayTitle } from "../tabtitle";
import type React from "react";
import { ActivityIcon, AgentIcon, CloseIcon, CopilotIcon, DiffIcon, EngineIcon, NotebookIcon, PinIcon, PlusIcon, SidebarIcon } from "./Icons";
import { AI_ENABLED } from "../features";
import type { MenuItem } from "./ContextMenu";
import type { ConnectionProfile, QueryTab, TabGroup } from "../types";
import { t, tn } from "../i18n";

interface Props {
  tabs: QueryTab[];
  groups: TabGroup[];
  profiles: ConnectionProfile[];
  activeTabId: string | null;
  setActiveTabId: (id: string) => void;
  patchTab: (id: string, patch: Partial<QueryTab>) => void;
  closeTab: (id: string) => void;
  duplicateTab: (id: string) => void;
  togglePin: (id: string) => void;
  closeOtherTabs: (id: string) => void;
  closeAllTabs: () => void;
  showMenu: (e: React.MouseEvent, items: MenuItem[]) => void;
  onNewTab: () => void;
  onToggleOrientation: () => void;
  aiOpen: boolean;
  setAiOpen: (v: boolean) => void;
  width: number;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /* Reordenar abas por arraste (eventos de mouse — ver useTabReorder). */
  dragTabId: string | null;
  dropIndex: number | null;
  onTabPointerDown: (e: React.MouseEvent, tabId: string) => void;
}

/** Ícone de uma aba conforme o tipo (caderno/monitor/consulta). */
function TabIcon({ tab }: { tab: QueryTab }) {
  // Executando: o spinner assume o ícone — no rail recolhido é o único sinal
  // visível de que a aba está rodando (não há título nem outro indicador).
  if (tab.executing) return <span className="spinner" />;
  if (tab.kind === "notebook") return <NotebookIcon />;
  if (tab.kind === "monitor") return <ActivityIcon />;
  if (tab.kind === "diff") return <span className="vtab-ic"><DiffIcon size={13} /></span>;
  if (tab.kind === "agents") return <AgentIcon />;
  return <span className="vtab-ic">≡</span>;
}

/** Abas na vertical: agrupadas por conexão, colapsável. */
export function VerticalTabs({
  tabs,
  profiles,
  activeTabId,
  setActiveTabId,
  patchTab,
  closeTab,
  duplicateTab,
  togglePin,
  closeOtherTabs,
  closeAllTabs,
  showMenu,
  onNewTab,
  onToggleOrientation,
  aiOpen,
  setAiOpen,
  width,
  collapsed,
  onToggleCollapsed,
  dragTabId,
  dropIndex,
  onTabPointerDown,
}: Props) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [collapsedConns, setCollapsedConns] = useState<Set<string>>(new Set());

  // Agrupa as abas por conexão, preservando a ordem de aparição.
  const order: string[] = [];
  const byConn = new Map<string, QueryTab[]>();
  for (const tab of tabs) {
    const pid = tab.profileId;
    if (!byConn.has(pid)) {
      byConn.set(pid, []);
      order.push(pid);
    }
    byConn.get(pid)!.push(tab);
  }
  const profileOf = (pid: string) => profiles.find((p) => p.id === pid);

  const tabMenu = (tab: QueryTab): MenuItem[] => [
    { label: t("common.rename"), onClick: () => tab.kind === "query" && setRenamingId(tab.id) },
    { label: t("tabs.duplicate"), onClick: () => duplicateTab(tab.id) },
    { label: t(tab.pinned ? "tabs.unpin" : "tabs.pin"), onClick: () => togglePin(tab.id) },
    { separator: true },
    { label: t("common.close"), onClick: () => closeTab(tab.id) },
    { label: t("tabs.closeOthers"), onClick: () => closeOtherTabs(tab.id) },
    { label: t("tabs.closeAll"), danger: true, onClick: () => closeAllTabs() },
  ];

  const toggleConn = (pid: string) =>
    setCollapsedConns((prev) => {
      const next = new Set(prev);
      next.has(pid) ? next.delete(pid) : next.add(pid);
      return next;
    });

  // Cor da conexão para o "tronco" que liga a conexão às suas abas. Usa a cor
  // escolhida pelo usuário; senão deriva uma estável do id (efeito alluvial).
  const connColor = (pid: string) => {
    const c = profileOf(pid)?.color;
    if (c) return c;
    let h = 0;
    for (const ch of pid) h = (h * 31 + ch.charCodeAt(0)) % 360;
    return `hsl(${h} 55% 58%)`;
  };

  const renderTab = (tab: QueryTab) => {
    const label = tabDisplayTitle(tab, tabs);
    const gi = tabs.findIndex((t) => t.id === tab.id);
    return (
      <div
        key={tab.id}
        className={[
          "vtab",
          tab.id === activeTabId ? "active" : "",
          dragTabId === tab.id ? "dragging" : "",
          dragTabId && dropIndex === gi ? "drop-before" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        style={{ "--tab-accent": tab.color } as React.CSSProperties}
        data-tab-id={tab.id}
        data-tab-index={gi}
        onMouseDown={(e) => onTabPointerDown(e, tab.id)}
        onClick={() => setActiveTabId(tab.id)}
        onDoubleClick={() => tab.kind === "query" && setRenamingId(tab.id)}
        onContextMenu={(e) => showMenu(e, tabMenu(tab))}
        title={tab.title}
      >
        {tab.color && <span className="vtab-stripe" />}
        {tab.pinned && <PinIcon size={12} />}
        {/* O spinner de execução vem do TabIcon (assume o ícone da aba). */}
        <TabIcon tab={tab} />
        {renamingId === tab.id ? (
          <input
            className="vtab-rename"
            autoFocus
            defaultValue={tab.title}
            onFocus={(e) => e.target.select()}
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => {
              const n = e.target.value.trim();
              if (n) patchTab(tab.id, { title: n });
              setRenamingId(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") setRenamingId(null);
            }}
          />
        ) : (
          <span className="vtab-title"><TabName text={label} /></span>
        )}
        <button
          className="vtab-close"
          aria-label={t("palette.cmd.closeTab")}
          title={t("common.close")}
          onClick={(e) => {
            e.stopPropagation();
            closeTab(tab.id);
          }}
        >
          <CloseIcon />
        </button>
      </div>
    );
  };

  // ---- Modo rail (colapsado): só ícones, separados por conexão ----
  if (collapsed) {
    return (
      <div className="vtabs collapsed" style={{ width, minWidth: width }}>
        <div className="vtabs-head">
          <button className="icon-btn" aria-label={t("tabs.expand")} title={t("tabs.expand")} onClick={onToggleCollapsed}>
            »
          </button>
        </div>
        <div className="vtabs-list rail" data-tab-axis="y">
          {order.map((pid, gi) => (
            <div key={pid} className="vrail-group">
              {gi > 0 && <div className="vrail-sep" />}
              {byConn.get(pid)!.map((tab) => {
                const gidx = tabs.findIndex((t) => t.id === tab.id);
                return (
                  <button
                    key={tab.id}
                    className={[
                      "vrail-tab",
                      tab.id === activeTabId ? "active" : "",
                      dragTabId === tab.id ? "dragging" : "",
                      dragTabId && dropIndex === gidx ? "drop-before" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{ "--tab-accent": tab.color ?? profileOf(pid)?.color } as React.CSSProperties}
                    aria-label={`${profileOf(pid)?.name ?? ""} · ${tabDisplayTitle(tab, tabs)}`}
                    title={`${profileOf(pid)?.name ?? ""} · ${tabDisplayTitle(tab, tabs)}`}
                    data-tab-id={tab.id}
                    data-tab-index={gidx}
                    onMouseDown={(e) => onTabPointerDown(e, tab.id)}
                    onClick={() => setActiveTabId(tab.id)}
                    onContextMenu={(e) => showMenu(e, tabMenu(tab))}
                  >
                    <TabIcon tab={tab} />
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="vtabs-foot">
          <button className="icon-btn" aria-label={t("tabs.newTab")} title={t("tabs.newTab")} onClick={onNewTab}>
            <PlusIcon />
          </button>
        </div>
      </div>
    );
  }

  // ---- Modo expandido: grupos por conexão ----
  return (
    <div className="vtabs" style={{ width, minWidth: width }}>
      <div className="vtabs-head">
        <span className="vtabs-title">{t("tabs.title")}</span>
        <button className="icon-btn" title={t("tabs.newTab")} aria-label={t("tabs.newTab")} onClick={onNewTab}>
          <PlusIcon />
        </button>
        <button className="icon-btn" aria-label={t("palette.cmd.tabsHorizontal")} title={t("palette.cmd.tabsHorizontal")} onClick={onToggleOrientation}>
          ⇥
        </button>
        <button className="icon-btn" aria-label={t("tabs.collapse")} title={t("tabs.collapse")} onClick={onToggleCollapsed}>
          <SidebarIcon />
        </button>
      </div>
      <div className="vtabs-list linked" data-tab-axis="y">
        {order.map((pid) => {
          const profile = profileOf(pid);
          const connTabs = byConn.get(pid)!;
          // Abas de agentes não pertencem a conexão: grupo próprio, com o nome do recurso.
          const isAgents = connTabs.every((x) => x.kind === "agents");
          const groupName = isAgents ? t("tab.agents") : (profile?.name ?? t("toolbar.noConnection"));
          const connCollapsed = collapsedConns.has(pid);
          return (
            <div
              key={pid}
              className={`vlink-group ${connCollapsed ? "closed" : ""}`}
              style={
                {
                  "--conn": connColor(pid),
                  // espessura do "fluxo" proporcional ao nº de abas (efeito alluvial)
                  "--conn-w": `${Math.min(9, 2 + connTabs.length * 0.7).toFixed(1)}px`,
                } as React.CSSProperties
              }
            >
              <div
                className="vlink-conn"
                title={`${groupName} — ${tn("tabs.count", connTabs.length)}`}
                onClick={() => toggleConn(pid)}
              >
                {isAgents ? <AgentIcon /> : profile ? <EngineIcon driver={profile.driver} /> : <span className="vtab-ic">≡</span>}
                <span className="vlink-count">{connTabs.length}</span>
              </div>
              {!connCollapsed && (
                <div className="vlink-tabs">
                  <span className="vlink-name">{groupName}</span>
                  {connTabs.map(renderTab)}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {AI_ENABLED && (
        <div className="vtabs-foot">
          <button
            className={`icon-btn ${aiOpen ? "active" : ""}`}
            aria-label={t("ai.title")}
            title={t("ai.title")}
            onClick={() => setAiOpen(!aiOpen)}
          >
            <CopilotIcon /> IA
          </button>
        </div>
      )}
    </div>
  );
}
