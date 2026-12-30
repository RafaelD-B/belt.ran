// Detecção de SO para exibir os atalhos com o modificador correto.
// A funcionalidade já é cross-platform (Monaco CtrlCmd + metaKey||ctrlKey);
// aqui é só a APRESENTAÇÃO dos atalhos.
//
// Fonte da verdade: o Rust (`os_platform`), resolvido no boot (ver initPlatform,
// chamado em main.tsx antes do render). O webview pode mentir sobre o SO — o
// backend não. Até o boot resolver (e no browser/dev, sem IPC), caímos numa
// heurística de userAgent que acerta pelo menos mac vs. resto.

export type OS = "macos" | "windows" | "linux" | "other";

/** Heurística de fallback (sync, roda na importação; browser/dev também). */
function guessOS(): OS {
  if (typeof navigator === "undefined") return "other";
  const ua = navigator.userAgent || "";
  // userAgentData.platform é o substituto moderno de navigator.platform.
  const uaPlat =
    (navigator as unknown as { userAgentData?: { platform?: string } }).userAgentData?.platform ?? "";
  const plat = uaPlat || navigator.platform || "";
  if (/Mac|iPhone|iPad|iPod/i.test(plat) || /Mac OS X/i.test(ua)) return "macos";
  if (/Win/i.test(plat) || /Windows/i.test(ua)) return "windows";
  if (/Linux|X11/i.test(plat) || /Linux/i.test(ua)) return "linux";
  return "other";
}

// SO corrente. Começa na heurística; initPlatform() sobrescreve com a verdade
// do Rust antes do primeiro render, então kbd() já sai correto.
let currentOS: OS = guessOS();

/**
 * Resolve o SO real via backend (Rust) e fixa `currentOS`. Idempotente e
 * tolerante a falha (browser/dev sem IPC mantêm a heurística). Deve ser
 * aguardado em main.tsx ANTES do render para os atalhos nascerem corretos.
 */
export async function initPlatform(): Promise<void> {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const os = await invoke<string>("os_platform");
    if (os === "macos" || os === "windows" || os === "linux") currentOS = os;
    else currentOS = "other";
  } catch {
    // sem IPC: mantém a heurística
  }
}

export const isMac = () => currentOS === "macos";
export const isWindows = () => currentOS === "windows";
export const isLinux = () => currentOS === "linux";
/** SO corrente (para lógica que precise diferenciar Windows/Linux/Mac). */
export const osName = (): OS => currentOS;

/**
 * Formata um atalho no padrão do SO.
 *   kbd("T")               → "⌘T"      (mac) | "Ctrl+T"        (win/linux)
 *   kbd("F", { shift: true }) → "⇧⌘F"  (mac) | "Ctrl+Shift+F" (win/linux)
 * `key` já pode ser uma tecla especial ("Enter", "F5"). F-keys não levam modificador.
 */
export function kbd(key: string, opts: { shift?: boolean; alt?: boolean } = {}): string {
  if (/^F\d{1,2}$/.test(key)) return key; // F5 etc. — sem modificador
  if (isMac()) {
    // ⌥ (Option) e ⇧ (Shift) antes do ⌘, como no padrão macOS.
    return `${opts.alt ? "⌥" : ""}${opts.shift ? "⇧" : ""}⌘${key}`;
  }
  const parts = ["Ctrl"];
  if (opts.shift) parts.push("Shift");
  if (opts.alt) parts.push("Alt");
  parts.push(key);
  return parts.join("+");
}
