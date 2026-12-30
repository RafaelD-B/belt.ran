import { useEffect, useRef, useState, type RefObject } from "react";
import { t } from "../i18n";
import { EDITOR_FONT, UI_ZOOM, uiZoomLabel } from "../zoom";
import { readDensity, setDensity, type Density } from "../density";
import { MinusIcon, PlusIcon } from "./Icons";

interface Props {
  uiZoom: number;
  editorFont: number;
  onZoom: (dir: 1 | -1) => void;
  onZoomReset: () => void;
  onFont: (dir: 1 | -1) => void;
  /** Editor da aba ativa: o rodapé mostra «Ln, Col» (e o tamanho da seleção). */
  editorRef?: RefObject<CursorSource | null>;
}

/** O pedaço do editor Monaco que o rodapé usa (posição/seleção + eventos). */
interface CursorSource {
  getPosition(): { lineNumber: number; column: number } | null;
  getSelection(): { startLineNumber: number; endLineNumber: number; startColumn: number; endColumn: number } | null;
  getModel(): { getValueInRange(r: unknown): string } | null;
  onDidChangeCursorSelection(cb: () => void): { dispose(): void };
  onDidChangeModel(cb: () => void): { dispose(): void };
}

/** «Ln 3, Col 14» (+ «· 42 sel.» com seleção). Vazio sem editor. */
function CursorPos({ editorRef }: { editorRef: RefObject<CursorSource | null> }) {
  const [text, setText] = useState("");
  const editor = editorRef.current;
  useEffect(() => {
    if (!editor) return;
    const update = () => {
      const p = editor.getPosition();
      const sel = editor.getSelection();
      const selLen =
        sel && (sel.startLineNumber !== sel.endLineNumber || sel.startColumn !== sel.endColumn)
          ? (editor.getModel()?.getValueInRange(sel).length ?? 0)
          : 0;
      setText(p ? t("status.cursor", { line: p.lineNumber, col: p.column }) + (selLen ? ` · ${t("status.selected", { n: selLen })}` : "") : "");
    };
    update();
    const a = editor.onDidChangeCursorSelection(update);
    const b = editor.onDidChangeModel(update);
    return () => {
      a.dispose();
      b.dispose();
    };
  }, [editor]);
  return text ? <span className="status-cursor">{text}</span> : null;
}

/**
 * Zoom da interface + fonte do editor, recolhidos num botão só no rodapé (antes eram 8 controles
 * sempre à vista). O botão mostra o valor quando foge do padrão, para o usuário notar o ajuste.
 */
export function StatusZoom({ uiZoom, editorFont, onZoom, onZoomReset, onFont, editorRef }: Props) {
  const [open, setOpen] = useState(false);
  const [density, setDensityState] = useState<Density>(readDensity);
  const pickDensity = (d: Density) => {
    setDensity(d);
    setDensityState(d);
  };
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const custom = uiZoom !== UI_ZOOM.default || editorFont !== EDITOR_FONT.default;
  return (
    <span className="statusbar-zoom" ref={ref}>
      {editorRef && <CursorPos editorRef={editorRef} />}
      <button
        className={`sz-toggle${custom ? " custom" : ""}`}
        aria-expanded={open}
        aria-label={t("status.zoomHint")}
        title={t("status.zoomHint")}
        onClick={() => setOpen((v) => !v)}
      >
        Aa{custom && <span className="sz-val">{uiZoomLabel(uiZoom)} · {editorFont}px</span>}
      </button>
      {open && (
        <div className="sz-pop" role="dialog" aria-label={t("status.zoomHint")}>
          <div className="sz-row">
            <span className="sz-label" title={t("status.zoomHint")}>{t("status.zoom")}</span>
            <button className="sz-btn" aria-label={t("status.zoomOut")} title={t("status.zoomOut")} onClick={() => onZoom(-1)}>
              <MinusIcon size={11} />
            </button>
            <button className="sz-btn sz-num" title={t("status.zoomReset")} onClick={onZoomReset}>
              {uiZoomLabel(uiZoom)}
            </button>
            <button className="sz-btn" aria-label={t("status.zoomIn")} title={t("status.zoomIn")} onClick={() => onZoom(1)}>
              <PlusIcon size={11} />
            </button>
          </div>
          <div className="sz-row">
            <span className="sz-label" title={t("status.fontHint")}>{t("status.font")}</span>
            <button className="sz-btn" aria-label={t("status.fontDown")} title={t("status.fontDown")} onClick={() => onFont(-1)}>
              <MinusIcon size={11} />
            </button>
            <span className="sz-num">{editorFont}px</span>
            <button className="sz-btn" aria-label={t("status.fontUp")} title={t("status.fontUp")} onClick={() => onFont(1)}>
              <PlusIcon size={11} />
            </button>
          </div>
          <div className="sz-row" role="radiogroup" aria-label={t("status.density")}>
            <span className="sz-label" title={t("status.densityHint")}>{t("status.density")}</span>
            {(["compact", "comfortable"] as const).map((d) => (
              <button
                key={d}
                role="radio"
                aria-checked={density === d}
                className={`sz-btn sz-choice${density === d ? " on" : ""}`}
                onClick={() => pickDensity(d)}
              >
                {t(d === "compact" ? "status.densityCompact" : "status.densityComfortable")}
              </button>
            ))}
          </div>
        </div>
      )}
    </span>
  );
}
