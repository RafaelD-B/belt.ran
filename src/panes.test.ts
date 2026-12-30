import { describe, expect, it } from "vitest";
import { MAIN_MIN, PANES, clampPane, fitPanes } from "./panes";

const total = (r: Record<string, number>) => r.sidebar + r.vtabs + r.ai;

describe("fitPanes", () => {
  it("janela grande: cada painel no tamanho preferido", () => {
    expect(fitPanes(2560, { sidebar: 480, vtabs: 360, ai: 600 })).toEqual({ sidebar: 480, vtabs: 360, ai: 600 });
  });

  it("painel fechado não ocupa espaço", () => {
    expect(fitPanes(1440, { sidebar: 300, vtabs: null, ai: null })).toEqual({ sidebar: 300, vtabs: 0, ai: 0 });
  });

  it("monitor menor: encolhe até sobrar MAIN_MIN para o editor (caso reproduzido no QA)", () => {
    const r = fitPanes(1100, { sidebar: 480, vtabs: 360, ai: null });
    expect(1100 - total(r)).toBeGreaterThanOrEqual(MAIN_MIN);
    // as abas cedem antes do explorer
    expect(r.vtabs).toBe(PANES.vtabs.min);
    expect(r.sidebar).toBe(1100 - MAIN_MIN - PANES.vtabs.min);
  });

  it("a IA é a primeira a ceder", () => {
    const r = fitPanes(1400, { sidebar: 300, vtabs: null, ai: 640 });
    expect(r.sidebar).toBe(300);
    expect(r.ai).toBe(1400 - MAIN_MIN - 300);
  });

  it("janela pequena demais: todos no mínimo, nunca negativo", () => {
    expect(fitPanes(600, { sidebar: 480, vtabs: 360, ai: 600 })).toEqual({
      sidebar: PANES.sidebar.min,
      vtabs: PANES.vtabs.min,
      ai: PANES.ai.min,
    });
  });

  it("rails fixos (painel recolhido) contam no espaço", () => {
    const r = fitPanes(900, { sidebar: null, vtabs: 400, ai: null }, 48);
    expect(r.vtabs).toBe(900 - 48 - MAIN_MIN);
  });

  it("preferência inválida cai no padrão; fora da faixa é limitada", () => {
    expect(fitPanes(3000, { sidebar: Number.NaN, vtabs: 9999, ai: 10 })).toEqual({
      sidebar: PANES.sidebar.def,
      vtabs: PANES.vtabs.max,
      ai: PANES.ai.min,
    });
  });
});

describe("clampPane", () => {
  it("arredonda e limita", () => {
    expect(clampPane("sidebar", 250.6)).toBe(251);
    expect(clampPane("sidebar", 9999)).toBe(PANES.sidebar.max);
  });
});
