// Larguras de coluna do grid de resultados. Puro/testável.
// Padrão: largura pelo CONTEÚDO (amostra das primeiras linhas + cabeçalho), com piso e teto —
// coluna de id fica estreita, texto longo não engole a tela; o usuário pode redimensionar.

export const DEFAULT_COL_W = 180;
export const MIN_COL_W = 64;

/** Larguras padrão: uma largura fixa por coluna. */
export function defaultColWidths(count: number, w: number = DEFAULT_COL_W): number[] {
  return Array.from({ length: Math.max(0, count) }, () => w);
}

/** Largura ao arrastar a borda: base + delta, com piso. */
export function clampColW(startW: number, dx: number, min: number = MIN_COL_W): number {
  return Math.max(min, Math.round(startW + dx));
}

/** Assinatura estável do conjunto de colunas (para saber quando resetar larguras). */
export function colSignature(names: readonly string[]): string {
  return `${names.length}${names.join("")}`;
}

/** Teto da largura automática (texto longo trunca com reticências; arrastar alarga). */
export const MAX_FIT_W = 360;

/**
 * Largura pelo conteúdo. A fonte do grid é monoespaçada (JetBrains Mono), então largura ≈
 * caracteres × `charPx`: sem medir o DOM. Mede só as `sample` primeiras linhas (resultado grande
 * não custa) e a primeira linha de cada valor (multilinha aparece numa linha só na célula).
 */
export function fitColWidths(
  names: readonly string[],
  rows: readonly (readonly (string | null)[])[],
  {
    charPx = 7.3,
    pad = 22,
    headerExtra = 3,
    sample = 200,
    types,
  }: { charPx?: number; pad?: number; headerExtra?: number; sample?: number; types?: readonly (string | undefined)[] } = {},
): number[] {
  return names.map((name, ci) => {
    // Cabeçalho = nome + tipo ao lado (fonte 11px ≈ 0,92 da célula, mais o espaço entre eles).
    const type = types?.[ci]?.trim() ?? "";
    let chars = name.length + headerExtra + (type ? Math.ceil(type.length * 0.92) + 1 : 0); // folga p/ o indicador de ordenação
    const n = Math.min(rows.length, sample);
    for (let r = 0; r < n; r++) {
      const v = rows[r][ci];
      const text = v === null || v === undefined ? "NULL" : String(v);
      const nl = text.indexOf("\n");
      const len = nl < 0 ? text.length : nl;
      if (len > chars) chars = len;
    }
    return Math.min(MAX_FIT_W, Math.max(MIN_COL_W, Math.round(chars * charPx + pad)));
  });
}

const NUMBER_RE = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

/**
 * Coluna sem tipo informado pelo driver (SQLite em expressões, comandos): é numérica se todos os
 * valores não nulos da amostra são números. Coluna toda nula não conta como numérica.
 */
export function looksNumeric(rows: readonly (readonly (string | null)[])[], ci: number, sample = 200): boolean {
  let seen = false;
  const n = Math.min(rows.length, sample);
  for (let r = 0; r < n; r++) {
    const v = rows[r][ci];
    if (v === null || v === undefined) continue;
    if (!NUMBER_RE.test(String(v).trim())) return false;
    seen = true;
  }
  return seen;
}
