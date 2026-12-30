import { useMemo, useState } from "react";
import { fmtNumber, t, tn } from "../i18n";
import { modalA11y } from "../modala11y";

interface Props {
  content: string;
  columnName: string;
  onClose: () => void;
}

function tryParseJson(text: string): unknown | undefined {
  const t = text.trim();
  if (!t.startsWith("{") && !t.startsWith("[")) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

/** Detecta a assinatura de imagem em bytes hex e retorna o mime, se houver. */
function imageMimeFromHex(hex: string): string | null {
  const h = hex.toLowerCase();
  if (h.startsWith("89504e47")) return "image/png";
  if (h.startsWith("ffd8ff")) return "image/jpeg";
  if (h.startsWith("47494638")) return "image/gif";
  if (h.startsWith("52494646") && h.slice(16, 24) === "57454250") return "image/webp";
  return null;
}

/** Converte a representação de bytes (0x… ou \x…) para hex puro, se aplicável. */
function toHex(content: string): string | null {
  const t = content.trim();
  let hex: string | null = null;
  if (/^0x[0-9a-fA-F]+$/.test(t)) hex = t.slice(2);
  else if (/^\\x[0-9a-fA-F]+$/.test(t)) hex = t.slice(2); // bytea do Postgres
  return hex && hex.length % 2 === 0 ? hex.toLowerCase() : null;
}

function hexToBase64(hex: string): string {
  let bin = "";
  for (let i = 0; i < hex.length; i += 2) bin += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  return btoa(bin);
}

function formatHexDump(hex: string): string {
  const lines: string[] = [];
  for (let i = 0; i < hex.length; i += 32) {
    const chunk = hex.slice(i, i + 32);
    const pairs = chunk.match(/.{1,2}/g) ?? [];
    const ascii = pairs
      .map((p) => {
        const c = parseInt(p, 16);
        return c >= 32 && c < 127 ? String.fromCharCode(c) : ".";
      })
      .join("");
    lines.push(`${(i / 2).toString(16).padStart(8, "0")}  ${pairs.join(" ").padEnd(47)}  ${ascii}`);
  }
  return lines.join("\n");
}

type ViewMode = "formatted" | "raw" | "image" | "hex";

/** Visualizador de conteúdo de célula: JSON formatado, e para BLOBs (0x…/\x…)
 *  detecta imagem (PNG/JPEG/GIF/WebP) e oferece hex dump. */
export function CellViewer({ content, columnName, onClose }: Props) {
  const parsed = useMemo(() => tryParseJson(content), [content]);
  const isJson = parsed !== undefined;
  const hex = useMemo(() => toHex(content), [content]);
  const imgMime = useMemo(() => (hex ? imageMimeFromHex(hex) : null), [hex]);
  const [view, setView] = useState<ViewMode>(
    imgMime ? "image" : hex ? "hex" : isJson ? "formatted" : "raw",
  );
  const [wrap, setWrap] = useState(true);
  const [copied, setCopied] = useState(false);

  const text =
    view === "formatted" && isJson
      ? JSON.stringify(parsed, null, 2)
      : view === "hex" && hex
        ? formatHexDump(hex)
        : content;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal cell-viewer" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <div className="viewer-header">
          <h2>
            {columnName}
            {isJson && <span className="driver-badge">JSON</span>}
            {imgMime && <span className="driver-badge">{imgMime.split("/")[1].toUpperCase()}</span>}
            {hex && !imgMime && <span className="driver-badge">BLOB</span>}
            <span className="col-type">
              {hex
                ? `${fmtNumber(hex.length / 2)} bytes`
                : tn("viewer.chars", content.length)}
            </span>
          </h2>
          <div className="viewer-actions">
            {(isJson || hex) && (
              <div className="rs-tabs" style={{ padding: 0 }}>
                {imgMime && (
                  <button
                    className={view === "image" ? "active" : ""}
                    onClick={() => setView("image")}
                  >
                    {t("viewer.image")}
                  </button>
                )}
                {isJson && (
                  <button
                    className={view === "formatted" ? "active" : ""}
                    onClick={() => setView("formatted")}
                  >
                    {t("viewer.formatted")}
                  </button>
                )}
                {hex && (
                  <button
                    className={view === "hex" ? "active" : ""}
                    onClick={() => setView("hex")}
                  >
                    Hex
                  </button>
                )}
                <button
                  className={view === "raw" ? "active" : ""}
                  onClick={() => setView("raw")}
                >
                  {t("plan.raw")}
                </button>
              </div>
            )}
            <label className="monitor-auto">
              <input
                type="checkbox"
                checked={wrap}
                onChange={(e) => setWrap(e.target.checked)}
              />
              {t("viewer.wrap")}
            </label>
            <button
              onClick={() => {
                void navigator.clipboard.writeText(text);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }}
            >
              {copied ? t("conn.modal.copied") : t("viewer.copy")}
            </button>
            <button onClick={onClose}>{t("common.close")}</button>
          </div>
        </div>
        {view === "image" && imgMime && hex ? (
          <div className="viewer-image">
            <img src={`data:${imgMime};base64,${hexToBase64(hex)}`} alt={columnName} />
          </div>
        ) : (
          <pre className={`viewer-pre ${wrap ? "wrap" : ""}`}>{text}</pre>
        )}
      </div>
    </div>
  );
}
