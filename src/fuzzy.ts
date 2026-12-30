/**
 * Correspondência fuzzy: a busca casa como
 * subsequência (mesma ordem, sem exigir contiguidade) e recebe uma pontuação
 * que premia casamentos consecutivos e em início de palavra. Retorna também as
 * posições casadas para realçar no texto.
 */

export interface FuzzyResult {
  score: number;
  /** Índices (em `text`) dos caracteres que casaram com a query. */
  positions: number[];
}

const SCORE_CONSECUTIVE = 8; // casou logo após o caractere anterior
const SCORE_WORD_START = 10; // casou em fronteira de palavra (após separador/camelCase)
const SCORE_START = 12; // casou no primeiro caractere do texto
const SCORE_MATCH = 1; // base por caractere casado
const PENALTY_GAP = 1; // por caractere pulado entre casamentos

const SEPARATORS = new Set([" ", "-", "_", "/", ".", ":", "(", ")", "…"]);

function isWordStart(text: string, i: number): boolean {
  if (i === 0) return true;
  const prev = text[i - 1];
  if (SEPARATORS.has(prev)) return true;
  // camelCase / limite maiúscula: "novaAba" → A
  const cur = text[i];
  return prev === prev.toLowerCase() && cur !== cur.toLowerCase() && cur === cur.toUpperCase();
}

/**
 * Casa `query` contra `text`. Retorna `null` se não for subsequência.
 * Case-insensitive; a pontuação usa o texto original para detectar fronteiras.
 */
export function fuzzyMatch(query: string, text: string): FuzzyResult | null {
  const q = query.trim();
  if (!q) return { score: 0, positions: [] };
  const ql = q.toLowerCase();
  const tl = text.toLowerCase();
  if (ql.length > tl.length) return null;

  const positions: number[] = [];
  let score = 0;
  let ti = 0;
  let lastMatch = -1;

  for (let qi = 0; qi < ql.length; qi++) {
    const c = ql[qi];
    const found = tl.indexOf(c, ti);
    if (found === -1) return null;

    let bonus = SCORE_MATCH;
    if (found === 0) bonus += SCORE_START;
    else if (isWordStart(text, found)) bonus += SCORE_WORD_START;
    if (found === lastMatch + 1) bonus += SCORE_CONSECUTIVE;
    else if (lastMatch >= 0) bonus -= Math.min((found - lastMatch - 1) * PENALTY_GAP, 6);

    score += bonus;
    positions.push(found);
    lastMatch = found;
    ti = found + 1;
  }

  // Query casando o texto inteiro (ex.: comando curto) ganha um empurrãozinho.
  if (ql.length === tl.length) score += 4;
  return { score, positions };
}

/**
 * Filtra e ordena candidatos por pontuação fuzzy. `key` extrai o texto a casar
 * (label + palavras-chave). Empates preservam a ordem original (estável).
 */
export function fuzzyRank<T>(
  query: string,
  items: T[],
  key: (item: T) => string,
): { item: T; positions: number[] }[] {
  const q = query.trim();
  if (!q) return items.map((item) => ({ item, positions: [] }));
  const scored: { item: T; score: number; positions: number[]; idx: number }[] = [];
  items.forEach((item, idx) => {
    const m = fuzzyMatch(q, key(item));
    if (m) scored.push({ item, score: m.score, positions: m.positions, idx });
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.map(({ item, positions }) => ({ item, positions }));
}
