import { useEffect, useRef } from "react";
import { t } from "../i18n";

const KEY = "beltran.lowerPanelH";
const MIN = 80;

function readSaved(): number | null {
  try {
    const v = Number(localStorage.getItem(KEY));
    return Number.isFinite(v) && v >= MIN ? v : null;
  } catch {
    return null;
  }
}

/**
 * Alça no topo dos painéis de baixo da lateral (Agentes, Cadernos, Salvas, Histórico): arrastar
 * divide o espaço com a árvore de conexões. A altura fica salva por
 * pessoa; duplo-clique volta ao automático (até 40% da lateral).
 */
export function LowerPanelResizer() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const panel = ref.current?.parentElement;
    const saved = readSaved();
    if (panel && saved) panel.style.maxHeight = `${saved}px`;
  }, []);

  const onMouseDown = (e: React.MouseEvent) => {
    const panel = ref.current?.parentElement;
    const side = panel?.parentElement;
    if (!panel || !side) return;
    e.preventDefault();
    document.body.classList.add("resizing-row");
    const move = (ev: MouseEvent) => {
      const bottom = panel.getBoundingClientRect().bottom;
      const max = side.getBoundingClientRect().height * 0.8;
      const h = Math.round(Math.min(max, Math.max(MIN, bottom - ev.clientY)));
      panel.style.maxHeight = `${h}px`;
      panel.style.height = `${h}px`;
    };
    const up = () => {
      document.body.classList.remove("resizing-row");
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      try {
        localStorage.setItem(KEY, String(parseInt(panel.style.maxHeight, 10)));
      } catch {
        /* sem storage: vale só nesta sessão */
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const reset = () => {
    const panel = ref.current?.parentElement;
    if (!panel) return;
    panel.style.maxHeight = "";
    panel.style.height = "";
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* nada */
    }
  };

  return (
    <div
      ref={ref}
      className="lower-resizer"
      role="separator"
      aria-orientation="horizontal"
      aria-label={t("side.resizeLower")}
      title={t("side.resizeLower")}
      onMouseDown={onMouseDown}
      onDoubleClick={reset}
    />
  );
}
