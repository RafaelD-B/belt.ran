import { useCallback, useEffect, useRef } from "react";

interface Args {
  setDragTabId: (id: string | null) => void;
  setDropIndex: (i: number | null) => void;
  dropTabAt: (index: number) => void;
  /** Modo diff: destaca a zona sob o ponteiro ("a"/"b") durante o arraste. */
  setDropZone?: (zone: string | null) => void;
  /** Modo diff: soltar a aba numa zona de comparação em vez de reordenar. */
  onDropZone?: (zone: string, tabId: string) => void;
}

/**
 * Reordenar abas por arraste usando EVENTOS DE MOUSE (não o HTML5 drag-and-drop).
 *
 * O DnD nativo do HTML5 é engolido pelo webview do Tauri (dragDropEnabled), e
 * desligá-lo quebrava o clique no editor. Então fazemos o arraste "na mão":
 * mousedown numa aba arma; passar do limiar inicia o arraste; durante o
 * movimento achamos a aba sob o ponteiro (elementFromPoint) e calculamos o
 * índice de destino; no mouseup, reordena.
 *
 * Cada aba deve ter `data-tab-id`, `data-tab-index` (índice GLOBAL na lista de
 * abas) e um ancestral com `data-tab-axis` ("x" horizontal, "y" vertical).
 */
export function useTabReorder({ setDragTabId, setDropIndex, dropTabAt, setDropZone, onDropZone }: Args) {
  const armed = useRef<{ id: string; x: number; y: number } | null>(null);
  const dragId = useRef<string | null>(null);
  const dropIdx = useRef<number | null>(null);
  const dropZone = useRef<string | null>(null);
  const cbRef = useRef({ setDropZone, onDropZone });
  cbRef.current = { setDropZone, onDropZone };

  const reset = useCallback(() => {
    armed.current = null;
    dragId.current = null;
    dropIdx.current = null;
    dropZone.current = null;
    document.body.classList.remove("reordering-tabs");
    setDragTabId(null);
    setDropIndex(null);
    cbRef.current.setDropZone?.(null);
  }, [setDragTabId, setDropIndex]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      // Ainda não arrastando: verifica se passou do limiar para começar.
      if (!dragId.current) {
        const a = armed.current;
        if (!a) return;
        if (Math.abs(e.clientX - a.x) + Math.abs(e.clientY - a.y) < 5) return;
        dragId.current = a.id;
        document.body.classList.add("reordering-tabs");
        setDragTabId(a.id);
      }
      e.preventDefault();
      const el = document.elementFromPoint(e.clientX, e.clientY);
      // Zona de comparação (modo diff) tem prioridade sobre a reordenação.
      const zoneEl = el?.closest<HTMLElement>("[data-diff-zone]");
      if (zoneEl && cbRef.current.onDropZone) {
        const z = zoneEl.dataset.diffZone ?? null;
        dropZone.current = z;
        dropIdx.current = null;
        setDropIndex(null);
        cbRef.current.setDropZone?.(z);
        return;
      }
      if (dropZone.current !== null) {
        dropZone.current = null;
        cbRef.current.setDropZone?.(null);
      }
      const tabEl = el?.closest<HTMLElement>("[data-tab-id]");
      if (!tabEl) return;
      const idx = Number(tabEl.dataset.tabIndex);
      if (!Number.isFinite(idx)) return;
      const axis = tabEl.closest<HTMLElement>("[data-tab-axis]")?.dataset.tabAxis ?? "y";
      const r = tabEl.getBoundingClientRect();
      const after = axis === "x" ? e.clientX - r.left > r.width / 2 : e.clientY - r.top > r.height / 2;
      const target = idx + (after ? 1 : 0);
      dropIdx.current = target;
      setDropIndex(target);
    };
    const onUp = () => {
      if (dragId.current && dropZone.current !== null && cbRef.current.onDropZone) {
        cbRef.current.onDropZone(dropZone.current, dragId.current);
      } else if (dragId.current && dropIdx.current !== null) {
        dropTabAt(dropIdx.current);
      }
      reset();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dropTabAt, reset, setDragTabId, setDropIndex]);

  /** Handler para o `onMouseDown` de cada aba. */
  const onTabPointerDown = useCallback((e: React.MouseEvent, tabId: string) => {
    if (e.button !== 0) return; // só botão esquerdo
    armed.current = { id: tabId, x: e.clientX, y: e.clientY };
  }, []);

  return { onTabPointerDown };
}
