import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";

// Zoom da interface (nativo do webview no app; CSS `zoom` no root fora do
// Tauri) e do editor de query (fontSize do Monaco).
// Dois níveis independentes, persistidos em localStorage.

export const UI_ZOOM = { min: 0.6, max: 1.6, step: 0.1, default: 1 };
export const EDITOR_FONT = { min: 10, max: 30, step: 1, default: 13 };

const UI_KEY = "beltran.zoom.ui";
const ED_KEY = "beltran.zoom.editor";

const round2 = (n: number) => Math.round(n * 100) / 100;

/* ----------------------------- interface ----------------------------- */

export function clampUiZoom(z: number): number {
  if (!Number.isFinite(z)) return UI_ZOOM.default;
  return Math.min(UI_ZOOM.max, Math.max(UI_ZOOM.min, round2(z)));
}

/** Novo nível ao aumentar (+1) / diminuir (-1) um passo. */
export function stepUiZoom(z: number, dir: 1 | -1): number {
  return clampUiZoom(round2(z + dir * UI_ZOOM.step));
}

export function loadUiZoom(): number {
  return clampUiZoom(Number(localStorage.getItem(UI_KEY) ?? UI_ZOOM.default));
}

export function saveUiZoom(z: number): void {
  localStorage.setItem(UI_KEY, String(clampUiZoom(z)));
}

/** O zoom em vigor é o nativo do webview (true) ou o CSS de fallback (false). */
let nativeZoom = false;

/** Fator que o layout precisa compensar: 1 com zoom nativo (o viewport já
 *  encolhe em px de CSS); o próprio zoom quando é o CSS `zoom` no root. */
export function cssZoomFactor(z: number): number {
  return nativeZoom ? 1 : clampUiZoom(z);
}

/**
 * Aplica o zoom da interface. No app (Tauri) usa o zoom NATIVO do webview
 * (`setZoom`): coordenadas de mouse, larguras e nitidez ficam corretas, e o
 * sistema re-rasteriza ao trocar de monitor/DPI. Fora do Tauri (QA, testes) ou
 * sem a permissão, cai no CSS `zoom` do root — que exige o contra-zoom do
 * editor (`--editor-unzoom`, ver App.css `.editor-pane`).
 */
export async function applyUiZoom(z: number): Promise<void> {
  const root = document.documentElement;
  const zoom = clampUiZoom(z);
  if (isTauri()) {
    try {
      await getCurrentWebview().setZoom(zoom);
      nativeZoom = true;
      (root.style as unknown as Record<string, string>).zoom = "";
      root.style.setProperty("--editor-unzoom", "1");
      return;
    } catch {
      nativeZoom = false; // sem permissão: segue no CSS
    }
  }
  // `zoom` não é padrão mas é o que o WKWebView/WebView2 entendem; string.
  (root.style as unknown as Record<string, string>).zoom = String(zoom);
  // O Monaco erra o hit-test do clique sob CSS `zoom` no WKWebView (mapeia a
  // linha de cima). Expomos o inverso para CONTRA-ZOOMar só o painel do editor.
  root.style.setProperty("--editor-unzoom", String(round2(1 / zoom)));
}

/* ------------------------------ editor ------------------------------- */

export function clampEditorFont(px: number): number {
  if (!Number.isFinite(px)) return EDITOR_FONT.default;
  return Math.min(EDITOR_FONT.max, Math.max(EDITOR_FONT.min, Math.round(px)));
}

export function stepEditorFont(px: number, dir: 1 | -1): number {
  return clampEditorFont(px + dir * EDITOR_FONT.step);
}

export function loadEditorFont(): number {
  return clampEditorFont(Number(localStorage.getItem(ED_KEY) ?? EDITOR_FONT.default));
}

export function saveEditorFont(px: number): void {
  localStorage.setItem(ED_KEY, String(clampEditorFont(px)));
}

/** Rótulo de porcentagem para exibir o zoom da interface (ex.: "110%"). */
export function uiZoomLabel(z: number): string {
  return `${Math.round(clampUiZoom(z) * 100)}%`;
}
