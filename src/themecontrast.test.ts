import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Trava o contraste dos temas: lê os tokens de cor de App.css e calcula a razão WCAG.
const css = readFileSync(resolve(__dirname, "App.css"), "utf8");

function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  return Object.fromEntries([...body.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]));
}

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe.each([
  [':root[data-theme="light"]', "claro"],
  [':root[data-theme="beltran"]', "escuro"],
])("contraste do tema %s", (selector) => {
  const c = tokens(selector);
  const grounds = ["bg", "bg-panel", "bg-raised"] as const;

  it("tem todos os tokens esperados", () => {
    for (const k of ["bg", "bg-panel", "bg-raised", "bg-hover", "border", "text", "text-dim", "accent", "ok", "error", "warn"]) expect(c[k], k).toBeTruthy();
  });
  it.each(grounds)("texto principal ≥ 7:1 sobre %s", (g) => expect(ratio(c.text, c[g])).toBeGreaterThanOrEqual(7));
  it.each(grounds)("texto secundário ≥ 4.5:1 sobre %s", (g) => expect(ratio(c["text-dim"], c[g])).toBeGreaterThanOrEqual(4.5));
  it.each(["accent", "ok", "error", "warn"])("%s ≥ 4.5:1 sobre o fundo", (k) => expect(ratio(c[k], c.bg)).toBeGreaterThanOrEqual(4.5));
});

describe("tema claro: separação entre as áreas", () => {
  const c = tokens(':root[data-theme="light"]');
  // Divisões (painéis, grade, abas) são suaves de propósito — só precisam aparecer.
  // O que identifica um CONTROLE (input/select/textarea) é o --border-ctl: ≥ 3:1 (WCAG 1.4.11).
  it("as divisões aparecem contra o fundo e o painel (≥ 1.4:1)", () => {
    expect(ratio(c.border, c.bg)).toBeGreaterThanOrEqual(1.4);
    expect(ratio(c.border, c["bg-panel"])).toBeGreaterThanOrEqual(1.4);
  });
  it("o contorno dos controles tem ≥ 3:1 contra o fundo", () => expect(ratio(c["border-ctl"], c.bg)).toBeGreaterThanOrEqual(3));
  it("cores semânticas legíveis também sobre o painel (≥ 4.5:1)", () => {
    for (const k of ["accent", "ok", "error", "warn"]) expect(ratio(c[k], c["bg-panel"]), k).toBeGreaterThanOrEqual(4.5);
  });
  it("o painel e a área elevada se distinguem do fundo", () => {
    expect(c["bg-panel"]).not.toBe(c.bg);
    expect(c["bg-raised"]).not.toBe(c["bg-panel"]);
    expect(c["bg-hover"]).not.toBe(c["bg-raised"]);
  });
});

describe("tema Alto contraste: tudo ≥ 7:1", () => {
  const c = tokens(':root[data-theme="contrast"]');
  const grounds = ["bg", "bg-panel", "bg-raised", "bg-hover"] as const;
  it.each(grounds)("texto sobre %s", (g) => expect(ratio(c.text, c[g])).toBeGreaterThanOrEqual(7));
  it.each(grounds)("texto secundário sobre %s", (g) => expect(ratio(c["text-dim"], c[g])).toBeGreaterThanOrEqual(7));
  it.each(["accent", "ok", "error", "warn"])("%s sobre o fundo e o painel", (k) => {
    expect(ratio(c[k], c.bg)).toBeGreaterThanOrEqual(7);
    expect(ratio(c[k], c["bg-panel"])).toBeGreaterThanOrEqual(7);
  });
  it("a borda aparece (≥ 3:1)", () => expect(ratio(c.border, c.bg)).toBeGreaterThanOrEqual(3));
  it("texto branco sobre o preenchimento de seleção ≥ 4.5:1", () => expect(ratio("#ffffff", c["accent-fill"])).toBeGreaterThanOrEqual(4.5));
});
