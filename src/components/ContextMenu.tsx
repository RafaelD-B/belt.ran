import { t } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { Chevron } from "./Icons";

export interface MenuItem {
  label?: string;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  /** Submenu (flyout) — abre à direita ao passar o mouse. */
  submenu?: MenuItem[];
  /** Linha de amostras de cor (null = sem cor). */
  swatches?: { colors: (string | null)[]; onPick: (color: string | null) => void };
}

export interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

export function ContextMenu({ menu, onClose }: { menu: MenuState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [openSub, setOpenSub] = useState<number | null>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  // Não deixa o menu vazar para fora da janela.
  const x = Math.min(menu.x, window.innerWidth - 240);
  const y = Math.min(menu.y, window.innerHeight - menu.items.length * 28 - 16);

  return (
    <div className="context-menu" ref={ref} style={{ left: x, top: y }}>
      {menu.items.map((item, i) =>
        item.separator ? (
          <div key={i} className="menu-sep" />
        ) : item.swatches ? (
          <div key={i} className="menu-swatches">
            {item.label && <span className="menu-swatches-label">{item.label}</span>}
            <div className="menu-swatches-row">
              {item.swatches.colors.map((color, ci) => (
                <button
                  key={ci}
                  className={`swatch ${color === null ? "swatch-none" : ""}`}
                  style={color ? { background: color } : undefined}
                  title={color ?? t("conn.modal.noColor")}
                  aria-label={color ?? t("conn.modal.noColor")}
                  onClick={() => {
                    onClose();
                    item.swatches!.onPick(color);
                  }}
                >
                  {color === null ? "×" : ""}
                </button>
              ))}
            </div>
          </div>
        ) : item.submenu ? (
          <div
            key={i}
            className="menu-item-sub"
            onMouseEnter={() => setOpenSub(i)}
            onMouseLeave={() => setOpenSub((s) => (s === i ? null : s))}
          >
            <button className="menu-item" disabled={item.disabled}>
              {item.label}
              <span className="menu-caret"><Chevron /></span>
            </button>
            {openSub === i && (
              <div className="context-menu submenu">
                {item.submenu.map((sub, si) =>
                  sub.separator ? (
                    <div key={si} className="menu-sep" />
                  ) : (
                    <button
                      key={si}
                      className={`menu-item ${sub.danger ? "danger" : ""}`}
                      disabled={sub.disabled}
                      onClick={() => {
                        onClose();
                        sub.onClick?.();
                      }}
                    >
                      {sub.label}
                    </button>
                  ),
                )}
              </div>
            )}
          </div>
        ) : (
          <button
            key={i}
            className={`menu-item ${item.danger ? "danger" : ""}`}
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onClick?.();
            }}
          >
            {item.label}
          </button>
        ),
      )}
    </div>
  );
}
