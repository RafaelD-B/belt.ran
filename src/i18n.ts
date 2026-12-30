// i18n do belt.ran: catálogo tipado (src/locales/) sobre `Intl` nativo, sem
// biblioteca.

import { en } from "./locales/en";
import type { MessageKey } from "./locales/en";
import { pt } from "./locales/pt";
import { es } from "./locales/es";

export type { MessageKey };
export type Lang = "pt" | "en" | "es";

type Params = Record<string, string | number>;

const DICTS: Record<Lang, Record<MessageKey, string>> = { pt, en, es };
/** Locale do `Intl` para cada idioma da UI. */
const LOCALES: Record<Lang, string> = { pt: "pt-BR", en: "en-US", es: "es" };
const LANG_KEY = "beltran.lang";

function readSavedLang(): Lang | null {
  try {
    const v = localStorage.getItem(LANG_KEY);
    return v === "pt" || v === "en" || v === "es" ? v : null;
  } catch {
    return null;
  }
}

// Idioma padrão do produto: inglês. A escolha salva pelo usuário prevalece;
// quem prefere português seleciona nas Configurações (fica persistido).
let current: Lang = readSavedLang() ?? "en";

const listeners = new Set<() => void>();

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang): void {
  current = lang;
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // sem storage: vale só nesta sessão
  }
  listeners.forEach((l) => l());
}

export function onLangChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Troca `{nome}` pelos parâmetros; placeholder sem valor fica como está. */
function interpolate(text: string, params?: Params): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in params ? String(params[name]) : whole,
  );
}

/** Traduz uma chave; cai no inglês (idioma base) e, por fim, na própria chave. */
export function t(key: MessageKey, params?: Params): string {
  return interpolate(DICTS[current][key] ?? en[key] ?? key, params);
}

/** Texto que NÃO se traduz (nome técnico, marca): `raw("statement_timeout")`. */
export interface Raw {
  raw: string;
}
/** Rótulo de registry: chave do catálogo ou texto técnico cru. */
export type Text = MessageKey | Raw;

export const raw = (s: string): Raw => ({ raw: s });

/** Resolve um `Text`: traduz a chave ou devolve o texto cru. */
export function tx(x: Text): string {
  return typeof x === "string" ? t(x) : x.raw;
}

/** Bases de plural: chaves que existem como `<base>.one` e `<base>.other`. */
export type PluralBase = {
  [K in MessageKey]: K extends `${infer B}.other` ? (`${B}.one` extends MessageKey ? B : never) : never;
}[MessageKey];

/** Plural pelo idioma da UI: `<base>.one` / `<base>.other`, com `{count}` já formatado.
 *  Zero é sempre plural: o CLDR põe 0 no singular em pt ("0 linha"), mas no
 *  Brasil se escreve "0 linhas" (em inglês o resultado é o mesmo). */
export function tn(base: PluralBase, count: number, params?: Params): string {
  const one = count !== 0 && new Intl.PluralRules(LOCALES[current]).select(count) === "one";
  const form = one ? "one" : "other";
  return t(`${base}.${form}` as MessageKey, { ...params, count: fmtNumber(count) });
}

/** Número no formato do idioma da UI (1,234.5 em en · 1.234,5 em pt). */
export function fmtNumber(n: number, opts?: Intl.NumberFormatOptions): string {
  return n.toLocaleString(LOCALES[current], opts);
}

/** Data/hora no formato do idioma da UI. */
export function fmtDate(d: Date | number | string, opts?: Intl.DateTimeFormatOptions): string {
  return new Date(d).toLocaleString(LOCALES[current], opts);
}

export const LANGS: Array<{ id: Lang; label: string }> = [
  { id: "pt", label: "Português" },
  { id: "en", label: "English" },
  { id: "es", label: "Español" },
];
