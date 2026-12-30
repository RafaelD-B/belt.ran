// Modo «luz azul reduzida»: um véu quente (multiply) sobre a tela toda, sem mexer nas cores do tema.
// Modos: desligado, ligado, ou «noite» (liga sozinho entre 19h e 7h, hora local).

export type BlueLightMode = "off" | "on" | "night";
export type BlueLightLevel = 1 | 2 | 3;

export interface BlueLightConfig {
  mode: BlueLightMode;
  level: BlueLightLevel;
}

export const BLUELIGHT_KEY = "beltran.bluelight";
export const BLUELIGHT_EVENT = "beltran:bluelight";
export const NIGHT_FROM = 19;
export const NIGHT_TO = 7;
export const DEFAULT_BLUELIGHT: BlueLightConfig = { mode: "off", level: 2 };

/** Cor do véu por intensidade (multiplicada com o que há por baixo: derruba o canal azul, pouco o verde). */
export const TINTS: Record<BlueLightLevel, [number, number, number]> = {
  1: [255, 244, 222],
  2: [255, 230, 185],
  3: [255, 212, 150],
};

export const tintCss = (level: BlueLightLevel): string => `rgb(${TINTS[level].join(",")})`;

/** É noite (de `from` até `to`, passando pela meia-noite)? */
export function isNight(now: Date, from = NIGHT_FROM, to = NIGHT_TO): boolean {
  const h = now.getHours();
  return from > to ? h >= from || h < to : h >= from && h < to;
}

/** O véu está valendo agora? */
export function isBlueLightActive(cfg: BlueLightConfig, now: Date): boolean {
  return cfg.mode === "on" || (cfg.mode === "night" && isNight(now));
}

export function parseBlueLight(raw: string | null): BlueLightConfig {
  try {
    const j = JSON.parse(raw ?? "null");
    const mode = j?.mode === "on" || j?.mode === "night" || j?.mode === "off" ? j.mode : DEFAULT_BLUELIGHT.mode;
    const level = j?.level === 1 || j?.level === 2 || j?.level === 3 ? j.level : DEFAULT_BLUELIGHT.level;
    return { mode, level };
  } catch {
    return { ...DEFAULT_BLUELIGHT };
  }
}

export function loadBlueLight(): BlueLightConfig {
  try {
    return parseBlueLight(localStorage.getItem(BLUELIGHT_KEY));
  } catch {
    return { ...DEFAULT_BLUELIGHT };
  }
}

/** Grava e avisa as outras instâncias (menu, véu) e as outras janelas (evento `storage`). */
export function saveBlueLight(cfg: BlueLightConfig): void {
  try {
    localStorage.setItem(BLUELIGHT_KEY, JSON.stringify(cfg));
  } catch {
    /* sem armazenamento: vale só nesta sessão */
  }
  window.dispatchEvent(new CustomEvent(BLUELIGHT_EVENT, { detail: cfg }));
}
