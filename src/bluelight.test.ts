import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_BLUELIGHT, isBlueLightActive, isNight, loadBlueLight, parseBlueLight, saveBlueLight, TINTS, tintCss } from "./bluelight";

const at = (h: number, m = 0) => new Date(2026, 9, 10, h, m);

describe("isNight (19h–7h)", () => {
  it.each([[19, true], [23, true], [0, true], [3, true], [6, true], [7, false], [12, false], [18, false]])("%ih → %s", (h, esperado) => {
    expect(isNight(at(h))).toBe(esperado);
  });
  it("fronteiras: 18h59 dia, 19h00 noite; 6h59 noite, 7h00 dia", () => {
    expect(isNight(at(18, 59))).toBe(false);
    expect(isNight(at(19, 0))).toBe(true);
    expect(isNight(at(6, 59))).toBe(true);
    expect(isNight(at(7, 0))).toBe(false);
  });
  it("janela que não cruza a meia-noite", () => {
    expect(isNight(at(13), 12, 14)).toBe(true);
    expect(isNight(at(15), 12, 14)).toBe(false);
  });
});

describe("isBlueLightActive", () => {
  it("desligado nunca", () => expect(isBlueLightActive({ mode: "off", level: 2 }, at(23))).toBe(false));
  it("ligado sempre", () => expect(isBlueLightActive({ mode: "on", level: 2 }, at(12))).toBe(true));
  it("noite: só de noite", () => {
    expect(isBlueLightActive({ mode: "night", level: 2 }, at(22))).toBe(true);
    expect(isBlueLightActive({ mode: "night", level: 2 }, at(14))).toBe(false);
  });
});

describe("persistência", () => {
  beforeEach(() => localStorage.clear());
  it("padrão: desligado, intensidade média", () => expect(loadBlueLight()).toEqual(DEFAULT_BLUELIGHT));
  it("grava e relê", () => {
    saveBlueLight({ mode: "night", level: 3 });
    expect(loadBlueLight()).toEqual({ mode: "night", level: 3 });
  });
  it("avisa quem está ouvindo", () => {
    const f = vi.fn();
    window.addEventListener("beltran:bluelight", f);
    saveBlueLight({ mode: "on", level: 1 });
    expect(f).toHaveBeenCalledOnce();
    window.removeEventListener("beltran:bluelight", f);
  });
  it.each([null, "", "{", "[]", '{"mode":"x","level":9}', '{"mode":"on"}'])("valor inválido %j cai nos padrões campo a campo", (raw) => {
    const c = parseBlueLight(raw);
    expect(["off", "on", "night"]).toContain(c.mode);
    expect([1, 2, 3]).toContain(c.level);
  });
  it("aproveita o campo válido e troca o inválido", () => {
    expect(parseBlueLight('{"mode":"on","level":9}')).toEqual({ mode: "on", level: 2 });
  });
});

describe("véu", () => {
  it("cada nível tira mais azul que o anterior, e o vermelho fica", () => {
    expect(TINTS[1][2]).toBeGreaterThan(TINTS[2][2]);
    expect(TINTS[2][2]).toBeGreaterThan(TINTS[3][2]);
    for (const l of [1, 2, 3] as const) expect(TINTS[l][0]).toBe(255);
  });
  it("css", () => expect(tintCss(2)).toBe("rgb(255,230,185)"));
});

// O véu multiplica a tela: o texto continua legível? (mesma conta WCAG do teste de temas)
describe("véu × contraste dos temas", () => {
  const css = readFileSync(resolve(__dirname, "App.css"), "utf8");
  const tokens = (sel: string) => {
    const a = css.indexOf(sel);
    const body = css.slice(css.indexOf("{", a) + 1, css.indexOf("}", a));
    return Object.fromEntries([...body.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]));
  };
  const rgb = (h: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
  const mult = (c: [number, number, number], t: [number, number, number]) => c.map((v, i) => Math.round((v * t[i]) / 255)) as [number, number, number];
  const lum = (c: number[]) => {
    const [r, g, b] = c.map((v) => v / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: number[], b: number[]) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  for (const [sel, nome] of [[':root[data-theme="light"]', "claro"], [':root[data-theme="beltran"]', "escuro"], [':root[data-theme="contrast"]', "alto contraste"]] as const) {
    for (const level of [1, 2, 3] as const) {
      it(`${nome}, intensidade ${level}: texto ≥ 7:1 e secundário ≥ 4.5:1`, () => {
        const c = tokens(sel);
        const t = TINTS[level];
        const bg = mult(rgb(c.bg), t);
        expect(ratio(mult(rgb(c.text), t), bg)).toBeGreaterThanOrEqual(7);
        expect(ratio(mult(rgb(c["text-dim"]), t), bg)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
