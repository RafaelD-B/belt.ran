/** Largura da coluna «#» (fixa à esquerda do grid): cobre o começo da área visível. */
export const ROWNUM_W = 52;

/**
 * Para onde rolar na horizontal para a coluna `col` ficar inteira à vista, ou `null` se já está.
 * `widths` = largura de cada coluna de dados. A coluna «#» é sticky: a área útil começa depois dela.
 * Coluna mais larga que a área visível: alinha o começo dela (o resto fica para a rolagem normal).
 */
export function scrollLeftToReveal(
  widths: number[],
  col: number,
  scrollLeft: number,
  viewportW: number,
): number | null {
  if (col < 0 || col >= widths.length) return null;
  const left = ROWNUM_W + widths.slice(0, col).reduce((a, b) => a + b, 0);
  const right = left + widths[col];
  if (left - ROWNUM_W < scrollLeft) return Math.max(0, left - ROWNUM_W);
  if (right > scrollLeft + viewportW) {
    // cabe inteira? alinha pela direita; senão, pelo começo
    return widths[col] <= viewportW - ROWNUM_W ? right - viewportW : left - ROWNUM_W;
  }
  return null;
}
