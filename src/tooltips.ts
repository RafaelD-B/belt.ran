// Dicas ao passar o mouse, para o app inteiro. O WKWebView do macOS (Tauri) não mostra o tooltip
// nativo do atributo `title`, então todo botão com `title` ficava mudo. Aqui um único ouvinte no
// documento pega o `title` do elemento sob o mouse, guarda em `data-tip` (para o nativo não
// duplicar onde ele existe) e mostra uma dica própria após uma pausa curta. Nenhum componente
// precisa mudar: basta continuar usando `title`.

const DELAY_MS = 450;
const GAP = 6;
const MARGIN = 6;

type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };

/** Posição da dica: centrada abaixo do elemento; acima se não couber; sempre dentro da janela. */
export function placeTip(anchor: Rect, tip: { width: number; height: number }, vw: number, vh: number) {
  let top = anchor.bottom + GAP;
  if (top + tip.height > vh - MARGIN && anchor.top - GAP - tip.height >= MARGIN) top = anchor.top - GAP - tip.height;
  let left = anchor.left + anchor.width / 2 - tip.width / 2;
  left = Math.max(MARGIN, Math.min(left, vw - MARGIN - tip.width));
  return { left: Math.round(left), top: Math.round(Math.max(MARGIN, top)) };
}

/** Texto da dica do elemento (movendo `title` → `data-tip` na primeira vez). */
export function takeTip(el: HTMLElement): string | null {
  const title = el.getAttribute("title");
  if (title !== null) {
    el.removeAttribute("title");
    if (title.trim()) {
      el.dataset.tip = title;
      // `title` era o nome acessível de muito botão só com ícone: preserva.
      if (!el.hasAttribute("aria-label") && !el.textContent?.trim()) el.setAttribute("aria-label", title);
    } else delete el.dataset.tip;
  }
  return el.dataset.tip?.trim() || null;
}

export function installTooltips(doc: Document = document): () => void {
  const tip = doc.createElement("div");
  tip.className = "app-tooltip";
  tip.setAttribute("role", "tooltip");
  doc.body.appendChild(tip);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: HTMLElement | null = null;

  const hide = () => {
    clearTimeout(timer);
    current = null;
    tip.classList.remove("show");
  };

  const show = (el: HTMLElement) => {
    const text = takeTip(el);
    if (!text || !el.isConnected) return;
    tip.textContent = text;
    tip.style.left = "0px";
    tip.style.top = "0px";
    tip.classList.add("show");
    const r = el.getBoundingClientRect();
    const pos = placeTip(r, tip.getBoundingClientRect(), window.innerWidth, window.innerHeight);
    tip.style.left = `${pos.left}px`;
    tip.style.top = `${pos.top}px`;
  };

  const over = (e: MouseEvent) => {
    const el = (e.target as Element | null)?.closest?.<HTMLElement>("[title], [data-tip]") ?? null;
    if (el === current) return;
    hide();
    if (!el) return;
    takeTip(el); // tira o `title` já, antes do tooltip nativo aparecer
    current = el;
    timer = setTimeout(() => current === el && show(el), DELAY_MS);
  };

  doc.addEventListener("mouseover", over, true);
  doc.addEventListener("mousedown", hide, true);
  doc.addEventListener("keydown", hide, true);
  doc.addEventListener("scroll", hide, true);
  window.addEventListener("blur", hide);
  return () => {
    hide();
    doc.removeEventListener("mouseover", over, true);
    doc.removeEventListener("mousedown", hide, true);
    doc.removeEventListener("keydown", hide, true);
    doc.removeEventListener("scroll", hide, true);
    window.removeEventListener("blur", hide);
    tip.remove();
  };
}
