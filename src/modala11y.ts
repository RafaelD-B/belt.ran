/**
 * Acessibilidade dos modais num lugar só: `<div className="modal" ref={modalA11y}>`.
 *
 * Ref callback do React 19 (devolve a própria limpeza), estável por ser função de
 * módulo — então roda uma vez por abertura, não a cada render. Faz:
 *  - `role="dialog"` (respeita um role já posto, ex.: `alertdialog`) + `aria-modal`;
 *  - nome acessível: `aria-labelledby` no 1º título (h1–h3), se não houver rótulo;
 *  - foco inicial no 1º campo de texto (respeita `autoFocus` de quem já focou);
 *  - Tab/Shift+Tab presos no modal;
 *  - ao fechar, devolve o foco a quem abriu.
 * O Escape continua global (App.tsx) — aqui não se duplica.
 */

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type=hidden])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(",");

let seq = 0;

function focusables(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (n) => !n.closest("[hidden],[inert]"),
  );
}

export function modalA11y(el: HTMLElement | null): void | (() => void) {
  if (!el) return;
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  if (!el.hasAttribute("role")) el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  if (!el.hasAttribute("aria-label") && !el.hasAttribute("aria-labelledby")) {
    const h = el.querySelector("h1, h2, h3");
    if (h) {
      if (!h.id) h.id = `modal-title-${++seq}`;
      el.setAttribute("aria-labelledby", h.id);
    }
  }

  // autoFocus do React pode ainda não ter rodado neste ponto: decide no próximo tick.
  const focusTimer = setTimeout(() => {
    if (el.isConnected && !el.contains(document.activeElement)) {
      const items = focusables(el);
      // Campo de texto primeiro (é onde se digita); senão o 1º focável.
      const first =
        items.find((n) => n.matches('textarea, input:not([type=checkbox]):not([type=radio]):not([type=button])')) ??
        items[0];
      if (first) first.focus();
      else {
        el.tabIndex = -1;
        el.focus();
      }
    }
  }, 0);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Tab") return;
    const items = focusables(el);
    if (items.length === 0) {
      e.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !el.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !el.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  };
  el.addEventListener("keydown", onKeyDown);

  return () => {
    clearTimeout(focusTimer);
    el.removeEventListener("keydown", onKeyDown);
    // Devolve o foco só se ele ficou "órfão" (no body ou dentro do modal que sai).
    const active = document.activeElement;
    if (opener?.isConnected && (!active || active === document.body || el.contains(active))) {
      opener.focus();
    }
  };
}
