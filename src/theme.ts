import type { Monaco } from "@monaco-editor/react";
import { raw } from "./i18n";
import type { Text } from "./i18n";

/** `system` é preferência (segue o claro/escuro do SO); o tema EFETIVO é sempre um dos três outros. */
export type ThemeName = "beltran" | "dim" | "light" | "contrast" | "system";
export type EffectiveTheme = Exclude<ThemeName, "system">;

export const THEMES: Array<{ id: ThemeName; label: Text; monaco: string }> = [
  { id: "beltran", label: raw("belt.ran"), monaco: "beltran-fusion" },
  // Meio-termo entre o escuro e o claro: cinza neutro, menos contraste que o preto-azulado.
  { id: "dim", label: "theme.dim", monaco: "beltran-dim" },
  { id: "light", label: "theme.light", monaco: "beltran-light" },
  { id: "contrast", label: "theme.contrast", monaco: "beltran-contrast" },
  { id: "system", label: "theme.system", monaco: "beltran-fusion" },
];

/** Claro/escuro que o sistema operacional pede agora. */
export function systemTheme(): "beltran" | "light" {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "beltran";
}

/** O tema que vale agora: «Sistema» vira o claro ou o escuro conforme o SO. */
export function resolveTheme(theme: ThemeName): EffectiveTheme {
  return theme === "system" ? systemTheme() : theme;
}

/** Temas antigos (removidos) → o mais próximo que ficou: os claros viram
 *  "Claro"; os escuros, o belt.ran. */
const LEGACY_LIGHT = new Set(["gelo", "solarized-light"]);

// Cor das keywords de JOIN no editor (INNER/LEFT/RIGHT/FULL/CROSS/OUTER/JOIN).
// Troque aqui para ajustar o tom por tema.
const JOIN_COLOR = { dark: "d74581", light: "b3205f" };

const THEME_KEY = "beltran.theme";

export function loadTheme(): ThemeName {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "beltran" || saved === "dim" || saved === "light" || saved === "contrast" || saved === "system") return saved;
  return saved && LEGACY_LIGHT.has(saved) ? "light" : "beltran";
}

let monacoInstance: Monaco | null = null;
let stopSystemWatch: (() => void) | null = null;

export function applyTheme(theme: ThemeName): void {
  document.documentElement.setAttribute("data-theme", resolveTheme(theme));
  localStorage.setItem(THEME_KEY, theme);
  // «Sistema»: acompanha a troca do SO ao vivo (CSS e editor).
  stopSystemWatch?.();
  stopSystemWatch = null;
  if (theme === "system" && typeof window !== "undefined" && window.matchMedia) {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const on = () => {
      document.documentElement.setAttribute("data-theme", resolveTheme("system"));
      monacoInstance?.editor.setTheme(monacoThemeFor("system"));
    };
    mq.addEventListener?.("change", on);
    stopSystemWatch = () => mq.removeEventListener?.("change", on);
  }
}

export function monacoThemeFor(theme: ThemeName): string {
  const eff = resolveTheme(theme);
  return THEMES.find((t) => t.id === eff)?.monaco ?? "beltran-fusion";
}

/** Define os temas customizados do Monaco (belt.ran e Claro). */
export function defineMonacoThemes(monaco: Monaco): void {
  monacoInstance = monaco;
  // Tema "belt.ran" (fusão): paleta profunda azulada do mock + JOIN rosa.
  monaco.editor.defineTheme("beltran-fusion", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "6b7686", fontStyle: "italic" },
      { token: "keyword", foreground: "c792ea" },
      { token: "keyword.join", foreground: JOIN_COLOR.dark, fontStyle: "bold" },
      { token: "operator", foreground: "8b96a6" },
      { token: "string", foreground: "ece7b0" },
      { token: "number", foreground: "f78c6c" },
      { token: "predefined", foreground: "82aaff" },
      { token: "identifier", foreground: "d6dde7" },
      { token: "delimiter", foreground: "8b96a6" },
      // o vs-dark pinta string.sql de vermelho: fica a cor de string do tema
      { token: "string.sql", foreground: "ece7b0" },
      { token: "operator.sql", foreground: "8b96a6" },
      { token: "predefined.sql", foreground: "82aaff" },
      // MongoDB: a coleção e os operadores `$…` (mongohighlight.ts)
      { token: "type.collection", foreground: "7fdbca" },
      { token: "attribute.operator", foreground: "ffcb6b" },
    ],
    colors: {
      "editor.background": "#0d1117",
      "editor.foreground": "#d6dde7",
      "editor.lineHighlightBackground": "#161d28",
      "editorCursor.foreground": "#4d9fff",
      "editor.selectionBackground": "#233450",
      "editorLineNumber.foreground": "#4b5563",
      "editorLineNumber.activeForeground": "#4d9fff",
      "editorIndentGuide.background": "#1b2431",
      "editorWidget.background": "#131a24",
      "editorSuggestWidget.background": "#131a24",
      "editorSuggestWidget.selectedBackground": "#222d3d",
      "input.background": "#131a24",
    },
  });

  // Grafite: cinza médio neutro (sem o azul do belt.ran), cores de sintaxe um pouco mais suaves.
  monaco.editor.defineTheme("beltran-dim", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "8a919b", fontStyle: "italic" },
      { token: "keyword", foreground: "c9a5f0" },
      { token: "keyword.join", foreground: "e07aa5", fontStyle: "bold" },
      { token: "operator", foreground: "a3aab4" },
      { token: "string", foreground: "dfd59a" },
      { token: "number", foreground: "f0a07c" },
      { token: "predefined", foreground: "8fb7ff" },
      { token: "identifier", foreground: "e3e6ea" },
      { token: "delimiter", foreground: "a3aab4" },
      { token: "string.sql", foreground: "dfd59a" },
      { token: "operator.sql", foreground: "a3aab4" },
      { token: "predefined.sql", foreground: "8fb7ff" },
      { token: "type.collection", foreground: "86d8c8" },
      { token: "attribute.operator", foreground: "f0c36b" },
    ],
    colors: {
      "editor.background": "#2c2f34",
      "editor.foreground": "#e3e6ea",
      "editor.lineHighlightBackground": "#34383e",
      "editorCursor.foreground": "#6aa9ff",
      "editor.selectionBackground": "#3d5374",
      "editorLineNumber.foreground": "#6c737d",
      "editorLineNumber.activeForeground": "#cfd4da",
      "editorIndentGuide.background": "#3a3f46",
      "editorWidget.background": "#33363c",
      "editorSuggestWidget.background": "#33363c",
      "editorSuggestWidget.selectedBackground": "#41464e",
      "input.background": "#26292d",
    },
  });

  monaco.editor.defineTheme("beltran-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: "5f6773", fontStyle: "italic" },
      { token: "keyword", foreground: "0033b3", fontStyle: "bold" },
      { token: "keyword.join", foreground: JOIN_COLOR.light, fontStyle: "bold" },
      { token: "operator", foreground: "3f4b5b" },
      { token: "string", foreground: "03661a" },
      { token: "number", foreground: "0b3fc4" },
      { token: "predefined", foreground: "00506a" },
      { token: "identifier", foreground: "0f1720" },
      { token: "delimiter", foreground: "3f4b5b" },
      // o vs-base pinta string.sql de vermelho puro (4:1): mais escuro
      { token: "string.sql", foreground: "03661a" },
      { token: "operator.sql", foreground: "3f4b5b" },
      { token: "predefined.sql", foreground: "7a1fa2" },
      { token: "keyword.sql", foreground: "0033b3", fontStyle: "bold" },
      { token: "string.escape", foreground: "8a3b00" },
      // MongoDB: a coleção e os operadores `$…` (mongohighlight.ts)
      { token: "type.collection", foreground: "00726b" },
      { token: "attribute.operator", foreground: "9a4a00" },
    ],
    colors: {
      "editor.background": "#ffffff",
      "editor.foreground": "#0f1720",
      "editor.lineHighlightBackground": "#e8eefb",
      "editorCursor.foreground": "#1a56cc",
      "editor.selectionBackground": "#a9c7ff",
      "editorLineNumber.foreground": "#6b7482",
      "editorLineNumber.activeForeground": "#1a56cc",
      "editorIndentGuide.background": "#cfd6e0",
      "editorBracketHighlight.foreground1": "#0b3fc4",
      "editorBracketHighlight.foreground2": "#7a3e00",
      "editorBracketHighlight.foreground3": "#6a1b9a",
      "editorBracketHighlight.foreground4": "#00506a",
      "editorBracketHighlight.foreground5": "#8a1538",
      "editorBracketHighlight.foreground6": "#03661a",
      "editorWidget.background": "#eceff4",
      "editorWidget.border": "#9aa5b6",
      "editorSuggestWidget.background": "#ffffff",
      "editorSuggestWidget.border": "#9aa5b6",
      "editorSuggestWidget.selectedBackground": "#d2d9e5",
      "input.background": "#ffffff",
      "input.border": "#9aa5b6",
    },
  });

  // Alto contraste: fundo preto, texto branco, bordas e foco bem marcados (base hc-black do Monaco).
  monaco.editor.defineTheme("beltran-contrast", {
    base: "hc-black",
    inherit: true,
    rules: [
      { token: "comment", foreground: "b8c4d6", fontStyle: "italic" },
      { token: "keyword", foreground: "ffb3ff", fontStyle: "bold" },
      { token: "keyword.join", foreground: "ff9ec6", fontStyle: "bold" },
      { token: "string", foreground: "fff59d" },
      { token: "number", foreground: "ffb48a" },
      { token: "predefined", foreground: "9fd0ff" },
      { token: "identifier", foreground: "ffffff" },
      { token: "operator", foreground: "ffffff" },
      { token: "delimiter", foreground: "ffffff" },
      // MongoDB: a coleção e os operadores `$…` (mongohighlight.ts)
      { token: "type.collection", foreground: "7fffd4" },
      { token: "attribute.operator", foreground: "ffd84d" },
    ],
    colors: {
      "editor.background": "#000000",
      "editor.foreground": "#ffffff",
      "editorCursor.foreground": "#ffd84d",
      "editor.selectionBackground": "#1f4f99",
      "editorLineNumber.foreground": "#c8d0dc",
      "editorLineNumber.activeForeground": "#ffd84d",
    },
  });
}
