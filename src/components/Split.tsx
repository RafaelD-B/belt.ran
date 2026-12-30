import { useCallback, useEffect, useRef, useState } from "react";

/** Tamanho de painel persistido em localStorage (sidebar, split editor/grid). */
export function usePersistedSize(
  key: string,
  initial: number,
): [number, (v: number) => void] {
  const [value, setValue] = useState<number>(() => {
    const saved = Number(localStorage.getItem(key));
    return Number.isFinite(saved) && saved > 0 ? saved : initial;
  });
  const set = useCallback(
    (v: number) => {
      setValue(v);
      localStorage.setItem(key, String(v));
    },
    [key],
  );
  return [value, set];
}

interface HandleProps {
  /** "col" arrasta no eixo X (sidebar); "row" no eixo Y (editor/resultados). */
  direction: "col" | "row";
  onDrag: (clientPos: number) => void;
}

/** Alça de redimensionamento entre painéis. */
export function SplitHandle({ direction, onDrag }: HandleProps) {
  const dragging = useRef(false);
  const onDragRef = useRef(onDrag);
  onDragRef.current = onDrag;

  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!dragging.current) return;
      e.preventDefault();
      onDragRef.current(direction === "col" ? e.clientX : e.clientY);
    };
    const up = () => {
      if (!dragging.current) return;
      dragging.current = false;
      document.body.classList.remove(
        direction === "col" ? "resizing-col" : "resizing-row",
      );
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, [direction]);

  return (
    <div
      className={`split-handle split-${direction}`}
      onMouseDown={(e) => {
        e.preventDefault();
        dragging.current = true;
        document.body.classList.add(
          direction === "col" ? "resizing-col" : "resizing-row",
        );
      }}
    />
  );
}
