// Detecta a tabela de um SELECT simples de uma única tabela, para habilitar a
// edição no grid (e a geração de UPDATE/DELETE) em queries manuais — não só nas
// tabelas abertas pelo explorer. Conservador: recusa JOIN, UNION, subquery no
// FROM e múltiplas tabelas.

import { statementBounds } from "./sqlcursor";

export interface DetectedTable {
  schema?: string;
  table: string;
}

/** Apaga o miolo de literais '…' e de grupos entre parênteses (subconsultas, listas): só o nível
 *  de cima do comando fica visível. Mantém os próprios parênteses e as aspas de identificador. */
export function maskNested(s: string): string {
  let out = "";
  let depth = 0;
  let str = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (str) {
      if (ch === "'" && s[i + 1] === "'") {
        out += "  ";
        i++;
      } else {
        if (ch === "'") str = false;
        out += ch === "'" ? "'" : " ";
      }
    } else if (ch === "'") {
      str = true;
      out += depth > 0 ? " " : "'";
    } else if (ch === "(") {
      out += depth === 0 ? "(" : " ";
      depth++;
    } else if (ch === ")") {
      if (depth > 0) depth--;
      out += depth === 0 ? ")" : " ";
    } else {
      out += depth > 0 ? " " : ch;
    }
  }
  return out;
}

export function detectSingleTable(sql: string): DetectedTable | null {
  const s = maskNested(
    sql
      .replace(/--[^\n]*/g, " ")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );

  if (!/^select\b/i.test(s)) return null;
  if (/\bjoin\b/i.test(s)) return null;
  if (/\bunion\b/i.test(s)) return null;

  const m = /\bfrom\s+(.+?)(?:\s+\b(?:where|group|order|having|limit|offset|fetch|for)\b|;|$)/i.exec(s);
  if (!m) return null;

  const fromPart = m[1].trim();
  if (fromPart.startsWith("(")) return null; // subquery
  if (fromPart.includes(",")) return null; // múltiplas tabelas

  // primeira palavra = tabela (schema.tabela); o resto é alias
  const first = fromPart.split(" ")[0].replace(/["`]/g, "");
  const parts = first.split(".");
  if (parts.length > 2) return null;
  const table = parts.pop()!;
  const schema = parts.pop();
  if (!table || !/^[A-Za-z_$][\w$]*$/.test(table)) return null;
  if (schema && !/^[A-Za-z_$][\w$]*$/.test(schema)) return null;

  return schema ? { schema, table } : { table };
}

/** Comandos que devolvem linhas (viram resultado com colunas). */
const ROW_RETURNING = /^(select|with|show|describe|desc|explain|values|table|pragma|call|exec)\b/i;

const clean = (s: string) => s.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ").trim();

export type EditTarget =
  | { ok: true; statement: string; detected: DetectedTable }
  /** `ambiguous`: não dá para saber qual comando gerou o resultado; `unsupported`: não é um SELECT de tabela única. */
  | { ok: false; reason: "ambiguous" | "unsupported" };

/**
 * Qual comando gerou o resultado ativo? O texto pode ter VÁRIOS comandos (script, ou o texto inteiro do
 * editor): o modo edição tem de usar o SELECT daquele resultado, não o primeiro do texto.
 * `colCounts` = nº de colunas de cada resultado (0 = comando sem linhas, como INSERT).
 */
export function detectEditTarget(sql: string, resultIndex: number, colCounts: number[]): EditTarget {
  const r = resultStatement(sql, resultIndex, colCounts);
  if (!r.ok) return r;
  const detected = detectSingleTable(r.statement);
  return detected ? { ok: true, statement: r.statement, detected } : { ok: false, reason: "unsupported" };
}

/** O comando que gerou o resultado `resultIndex`, desde que seja um SELECT (com JOIN ou não):
 *  é dele que o modo edição tira a origem das colunas. */
export function resultStatement(
  sql: string,
  resultIndex: number,
  colCounts: number[],
): { ok: true; statement: string } | { ok: false; reason: "ambiguous" | "unsupported" } {
  const stmts = statementBounds(sql)
    .map(([a, b]) => sql.slice(a, b).trim())
    .filter((x) => clean(x));
  if (stmts.length === 0) return { ok: false, reason: "unsupported" };
  let stmt: string | undefined;
  if (stmts.length === 1) {
    stmt = stmts[0];
  } else if (colCounts.length === stmts.length) {
    stmt = stmts[resultIndex]; // um resultado por comando, na ordem
  } else {
    // Só os comandos que devolvem linhas viram resultado com colunas: casa pela ordem entre eles.
    const rowStmts = stmts.filter((x) => ROW_RETURNING.test(clean(x)));
    const withCols = colCounts.filter((c) => c > 0).length;
    if (rowStmts.length === withCols && (colCounts[resultIndex] ?? 0) > 0) {
      stmt = rowStmts[colCounts.slice(0, resultIndex).filter((c) => c > 0).length];
    }
  }
  if (!stmt) return { ok: false, reason: "ambiguous" };
  return /^select\b/i.test(clean(stmt)) ? { ok: true, statement: stmt } : { ok: false, reason: "unsupported" };
}

/** Normaliza para comparar comandos (sem comentários, espaços nem `;` final). */
const norm = (s: string) => clean(s).replace(/\s+/g, " ").replace(/;+\s*$/, "").trim().toLowerCase();

/**
 * O que sobra do modo edição depois de rodar `ranSql` na aba. Antes, a tabela de origem de uma aba
 * aberta pelo explorer ficava para sempre: reescrever o SELECT com JOIN e editar gerava UPDATE na
 * tabela original com colunas de OUTRA tabela. Agora a edição só sobrevive se o comando ainda é
 * da mesma tabela; senão desliga e o usuário liga de novo (que lê a origem das colunas do zero).
 */
export function sourceAfterRun<S extends { namespace: string; table: string; sql?: string; columns?: unknown }>(
  source: S | null,
  ranSql: string,
): S | null {
  if (!source) return null;
  const stmts = statementBounds(ranSql)
    .map(([a, b]) => ranSql.slice(a, b))
    .filter((x) => clean(x));
  // Edição com mapa de colunas (JOIN/alias): só o MESMO comando mantém o mapa válido.
  if (source.columns || stmts.length !== 1) {
    return source.sql !== undefined && stmts.some((x) => norm(x) === norm(source.sql!)) ? source : null;
  }
  const d = detectSingleTable(stmts[0]);
  const same =
    !!d &&
    d.table.toLowerCase() === source.table.toLowerCase() &&
    (!d.schema || d.schema.toLowerCase() === source.namespace.toLowerCase());
  if (!same) return null;
  // Edição ligada numa query manual: o comando recarregado passa a ser o que rodou agora.
  return source.sql !== undefined ? { ...source, sql: stmts[0].trim(), resultSet: 0 } : source;
}

/** Trocar de resultado desliga a edição se ela era de OUTRO resultado (outra tabela). */
export function selectResultSetPatch(
  tab: { source: { resultSet?: number } | null },
  index: number,
): { activeResultSet: number; source?: null } {
  const stale = tab.source?.resultSet !== undefined && tab.source.resultSet !== index;
  return stale ? { activeResultSet: index, source: null } : { activeResultSet: index };
}
