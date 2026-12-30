/**
 * Raio de impacto: antes de rodar um UPDATE/DELETE/TRUNCATE, transforma o
 * comando numa sonda `SELECT count(*)` do MESMO alvo para saber, de verdade,
 * quantas linhas serão afetadas — em vez de só chutar "sem WHERE = todas".
 *
 * Módulo puro (sem I/O): o runner executa a sonda e mostra o número na
 * confirmação. Casos com JOIN/USING/FROM extra são marcados `exact:false` e
 * caem no aviso textual (não dá pra contar com segurança via count simples).
 */

export type WriteKind = "update" | "delete" | "truncate";

export interface BlastProbe {
  kind: WriteKind;
  /** Nome da tabela alvo, como escrito no comando (com aspas/schema se houver). */
  table: string;
  /** `SELECT count(*) …` que conta exatamente as linhas afetadas. */
  countSql: string;
  /** Havia WHERE? (false em UPDATE/DELETE sem escopo e em TRUNCATE). */
  scoped: boolean;
  /**
   * true = a contagem é exata para o comando. false = o comando tem
   * JOIN/USING/FROM/subquery e a sonda simples não representa o alvo real;
   * o chamador deve usar só o aviso textual.
   */
  exact: boolean;
}

function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
}

/** Identificador de tabela: `schema.tabela`, com aspas/crase/colchete opcionais. */
const IDENT = `(?:[A-Za-z_][\\w$]*|"[^"]+"|\`[^\`]+\`|\\[[^\\]]+\\])`;
const TABLE = `(${IDENT}(?:\\s*\\.\\s*${IDENT})*)`;

/**
 * Constrói a sonda de contagem para um único comando de escrita, ou null se
 * não for UPDATE/DELETE/TRUNCATE. Comandos com cláusulas que a contagem simples
 * não cobre (JOIN, USING, FROM extra) voltam com `exact:false`.
 */
export function countProbe(sql: string): BlastProbe | null {
  const s = stripComments(sql).trim().replace(/;+\s*$/, "").trim();
  if (!s) return null;
  const first = s.split(/\s+/, 1)[0]?.toLowerCase();

  if (first === "truncate") {
    // TRUNCATE [TABLE] t  → conta a tabela inteira.
    const m = new RegExp(`^truncate\\s+(?:table\\s+)?${TABLE}`, "i").exec(s);
    if (!m) return null;
    const table = m[1].trim();
    // Vários alvos (TRUNCATE a, b) → não dá pra contar num count simples.
    const rest = s.slice(m[0].length).trim();
    const exact = !/^,/.test(rest);
    return {
      kind: "truncate",
      table,
      countSql: `SELECT count(*) FROM ${table}`,
      scoped: false,
      exact,
    };
  }

  if (first === "delete") {
    // DELETE FROM t [alias] [WHERE …].  USING/JOIN → não é exato.
    const m = new RegExp(`^delete\\s+from\\s+${TABLE}`, "i").exec(s);
    if (!m) return null;
    const table = m[1].trim();
    const after = s.slice(m[0].length);
    if (/\b(using|join)\b/i.test(after)) {
      return { kind: "delete", table, countSql: "", scoped: /\bwhere\b/i.test(after), exact: false };
    }
    const where = extractWhere(after);
    return {
      kind: "delete",
      table,
      countSql: `SELECT count(*) FROM ${table}${where ? ` WHERE ${where}` : ""}`,
      scoped: where !== null,
      exact: true,
    };
  }

  if (first === "update") {
    // UPDATE t SET … [WHERE …].  FROM/JOIN → não é exato.
    const m = new RegExp(`^update\\s+${TABLE}\\s+set\\b`, "i").exec(s);
    if (!m) return null;
    const table = m[1].trim();
    const after = s.slice(m[0].length);
    if (/\b(from|join)\b/i.test(after)) {
      return { kind: "update", table, countSql: "", scoped: /\bwhere\b/i.test(after), exact: false };
    }
    const where = extractWhere(after);
    return {
      kind: "update",
      table,
      countSql: `SELECT count(*) FROM ${table}${where ? ` WHERE ${where}` : ""}`,
      scoped: where !== null,
      exact: true,
    };
  }

  return null;
}

/**
 * Extrai a expressão do WHERE (respeitando aspas), até o fim ou até um
 * terminador de cláusula (RETURNING/ORDER BY/LIMIT). Null se não houver WHERE.
 */
function extractWhere(tail: string): string | null {
  const m = /\bwhere\b/i.exec(tail);
  if (!m) return null;
  let expr = tail.slice(m.index + m[0].length);
  // Corta caudas que não pertencem ao filtro (só fora de aspas).
  const cut = firstKeywordOutsideQuotes(expr, ["returning", "order by", "limit"]);
  if (cut >= 0) expr = expr.slice(0, cut);
  return expr.trim() || null;
}

/** Posição da 1ª ocorrência de qualquer keyword (limite de palavra) fora de aspas. */
function firstKeywordOutsideQuotes(text: string, keywords: string[]): number {
  const re = new RegExp(`\\b(?:${keywords.join("|")})\\b`, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (!insideQuotes(text, m.index)) return m.index;
  }
  return -1;
}

function insideQuotes(text: string, idx: number): boolean {
  let quote: string | null = null;
  for (let i = 0; i < idx; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    }
  }
  return quote !== null;
}
