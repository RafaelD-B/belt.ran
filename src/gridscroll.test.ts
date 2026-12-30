import { describe, it, expect } from "vitest";
import { ROWNUM_W, scrollLeftToReveal } from "./gridscroll";

const W = Array.from({ length: 60 }, () => 180); // 60 colunas de 180 px
const VIEW = 741;

describe("scrollLeftToReveal — setas ←/→ acompanham a coluna selecionada", () => {
  it("coluna já visível: não rola", () => {
    expect(scrollLeftToReveal(W, 0, 0, VIEW)).toBeNull();
    expect(scrollLeftToReveal(W, 2, 0, VIEW)).toBeNull();
  });

  it("→ além da borda direita: rola o suficiente para a coluna caber inteira", () => {
    // a coluna 4 termina em 52 + 5*180 = 952 > 741 → rola 952 - 741
    expect(scrollLeftToReveal(W, 4, 0, VIEW)).toBe(952 - VIEW);
  });

  it("← antes da borda esquerda: alinha a coluna logo depois da «#» (que é sticky)", () => {
    // rolado 1000: a coluna 3 começa em 52 + 540 = 592 → está à esquerda → scrollLeft = 592 - 52
    expect(scrollLeftToReveal(W, 3, 1000, VIEW)).toBe(592 - ROWNUM_W);
  });

  it("navegar até a última coluna chega ao fim da tabela", () => {
    const last = scrollLeftToReveal(W, 59, 0, VIEW)!;
    expect(last).toBe(ROWNUM_W + 60 * 180 - VIEW);
  });

  it("coluna mais larga que a área visível: alinha o começo dela", () => {
    expect(scrollLeftToReveal([300, 900, 300], 1, 0, 600)).toBe(300 + ROWNUM_W - ROWNUM_W);
  });

  it("índice fora da faixa: nada a fazer", () => {
    expect(scrollLeftToReveal(W, -1, 0, VIEW)).toBeNull();
    expect(scrollLeftToReveal(W, 60, 0, VIEW)).toBeNull();
    expect(scrollLeftToReveal([], 0, 0, VIEW)).toBeNull();
  });
});
