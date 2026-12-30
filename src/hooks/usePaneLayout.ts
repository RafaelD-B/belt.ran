import { useEffect, useState } from "react";
import { usePersistedSize } from "../components/Split";
import { PANES, RAIL_W, clampPane, fitPanes } from "../panes";
import { cssZoomFactor } from "../zoom";

interface Open {
  /** Explorer recolhido no rail de ícones. */
  sidebarCollapsed: boolean;
  /** Abas verticais visíveis (e se recolhidas no rail). */
  tabsVertical: boolean;
  vtabsCollapsed: boolean;
  aiOpen: boolean;
  /** Zoom da interface: sob o CSS `zoom` a janela «cabe» `innerWidth / zoom`
   *  px de layout; com o zoom nativo o viewport já vem em px de layout. */
  uiZoom: number;
}

/**
 * Larguras dos painéis laterais que cabem na janela (ver `panes.ts`).
 * Guarda o tamanho PREFERIDO de cada um (arrastado pelo usuário) e devolve o
 * EFETIVO, recalculado a cada redimensionamento/troca de monitor.
 */
export function usePaneLayout({ sidebarCollapsed, tabsVertical, vtabsCollapsed, aiOpen, uiZoom }: Open) {
  const [sidebarPref, setSidebarPref] = usePersistedSize("beltran.ui.sidebar", PANES.sidebar.def);
  const [vtabsPref, setVtabsPref] = usePersistedSize("beltran.ui.vtabs", PANES.vtabs.def);
  const [aiPref, setAiPref] = usePersistedSize("beltran.ui.ai", PANES.ai.def);
  const [winW, setWinW] = useState(() => window.innerWidth);

  useEffect(() => {
    // A troca de monitor (escala) também dispara `resize` (ver App: onScaleChanged).
    const onResize = () => setWinW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const layoutW = winW / cssZoomFactor(uiZoom);
  const fixed = (sidebarCollapsed ? RAIL_W : 0) + (tabsVertical && vtabsCollapsed ? RAIL_W : 0);
  const fit = fitPanes(
    layoutW,
    {
      sidebar: sidebarCollapsed ? null : sidebarPref,
      vtabs: tabsVertical && !vtabsCollapsed ? vtabsPref : null,
      ai: aiOpen ? aiPref : null,
    },
    fixed,
  );
  const sidebarW = sidebarCollapsed ? RAIL_W : fit.sidebar;

  return {
    /** Larguras efetivas (já cabendo na janela). */
    sidebarW,
    vtabsW: vtabsCollapsed ? RAIL_W : fit.vtabs,
    aiW: fit.ai,
    /** Arrastes: a posição do mouse vira a nova preferência (limitada ao painel). */
    dragSidebar: (x: number) => setSidebarPref(clampPane("sidebar", x)),
    dragVtabs: (x: number) => setVtabsPref(clampPane("vtabs", x - sidebarW)),
    dragAi: (x: number) => setAiPref(clampPane("ai", window.innerWidth - x)),
  };
}
