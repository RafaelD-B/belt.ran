import { useEffect, useRef } from "react";

interface ShortcutHandlers {
  palette: () => void;
  newTab: () => void;
  closeTab: () => void;
  ai: () => void;
  save: () => void;
  tabSwitcher: () => void;
  toggleSidebar: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  zoomReset: () => void;
}

/**
 * Instala os atalhos globais (⌘/Ctrl + K/T/W/I/S). Os handlers ficam num ref
 * para o listener enxergar sempre a versão atual sem reanexar.
 */
export function useGlobalShortcuts(handlers: ShortcutHandlers) {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      const map: Record<string, keyof ShortcutHandlers> = {
        k: "palette",
        t: "newTab",
        w: "closeTab",
        i: "ai",
        s: "save",
        e: "tabSwitcher",
        b: "toggleSidebar",
        // Zoom da interface (convenção do navegador: ⌘ +/−/0).
        "=": "zoomIn",
        "+": "zoomIn",
        "-": "zoomOut",
        _: "zoomOut",
        "0": "zoomReset",
      };
      const action = map[key];
      if (!action) return;
      // Fase de captura + stopPropagation: rodamos ANTES do Monaco (que no
      // macOS trata ⌘K como prefixo de chord e engoliria o evento), garantindo
      // o atalho independentemente de onde está o foco.
      e.preventDefault();
      e.stopPropagation();
      ref.current[action]();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
