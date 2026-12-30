// Pré-visualização de uma escrita do agente na janela de aprovação: quantas linhas ela atinge e como
// ficam (antes → depois). NUNCA executa a escrita: monta SELECTs a partir do UPDATE/DELETE, para rodar
// numa sessão SOMENTE LEITURA. Só entende o caso simples (uma tabela, um statement); qualquer outra
// forma devolve null e o diálogo segue sem prévia.

import type { DriverKind } from "./types";

export interface SimpleWrite {
  kind: "update" | "delete" | "insert";
  /** Tabela como o agente escreveu (já com as aspas dele). */
  table: string;
  /** Texto do WHERE (sem a palavra WHERE); undefined = sem filtro (atinge a tabela toda). */
  where?: string;
  /** UPDATE: colunas atribuídas e a expressão de cada uma. */
  sets?: Array<{ col: string; expr: string }>;
}

/** Engines em que a sessão pode ser aberta SOMENTE LEITURA no próprio banco (a prévia só roda aí). */
export const PREVIEW_ENGINES: DriverKind[] = ["postgres", "mysql", "sqlite", "clickhouse"];

const NAME = String.raw`[\w."\`\[\]$]+`;

/** Índice da 1ª ocorrência de `re` no nível 0 (fora de aspas e parênteses), ou -1. */
function topLevelIndex(s: string, re: RegExp): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") quote = c;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && /\w/.test(c) && (i === 0 || !/\w/.test(s[i - 1]))) {
      const m = re.exec(s.slice(i));
      if (m && m.index === 0) return i;
    }
  }
  return -1;
}

/** Divide por vírgulas do nível 0. */
function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"' || c === "`") quote = c;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out;
}

const FORBIDDEN = /^(from|returning|limit|order\s+by|join|using|inner|left|right|cross|full|natural)\b/i;

/** Entende UPDATE/DELETE/INSERT de uma tabela só; senão null. */
export function parseSimpleWrite(sql: string): SimpleWrite | null {
  const s = sql.trim().replace(/;+\s*$/, "").trim();
  if (!s || /;/.test(s.replace(/'(?:[^']|'')*'|"[^"]*"|`[^`]*`/g, ""))) return null;
  const ins = new RegExp(`^insert\\s+into\\s+(${NAME})`, "i").exec(s);
  if (ins) return { kind: "insert", table: ins[1] };

  const upd = new RegExp(`^update\\s+(?:only\\s+)?(${NAME})\\s+set\\s+([\\s\\S]+)$`, "i").exec(s);
  if (upd) {
    const rest = upd[2];
    const w = topLevelIndex(rest, /^where\b/i);
    const setPart = w >= 0 ? rest.slice(0, w) : rest;
    const where = w >= 0 ? rest.slice(w + 5).trim() : undefined;
    for (const part of [setPart, where ?? ""]) if (topLevelIndex(part, FORBIDDEN) >= 0) return null;
    const sets = splitTopLevel(setPart).map((p) => new RegExp(`^\\s*(${NAME})\\s*=\\s*([\\s\\S]+?)\\s*$`).exec(p));
    if (sets.length === 0 || sets.some((m) => !m)) return null;
    if (where !== undefined && !where) return null;
    return { kind: "update", table: upd[1], where, sets: sets.map((m) => ({ col: m![1], expr: m![2] })) };
  }

  const del = new RegExp(`^delete\\s+from\\s+(?:only\\s+)?(${NAME})(?:\\s+([\\s\\S]*))?$`, "i").exec(s);
  if (del) {
    const tail = (del[2] ?? "").trim();
    if (!tail) return { kind: "delete", table: del[1] };
    const m = /^where\s+([\s\S]+)$/i.exec(tail);
    if (!m || topLevelIndex(m[1], FORBIDDEN) >= 0) return null;
    return { kind: "delete", table: del[1], where: m[1].trim() };
  }
  return null;
}

export const PREVIEW_COUNT_CAP = 10_000;
export const PREVIEW_SAMPLE = 5;

/** SELECTs da prévia (contagem limitada e amostra), ou null quando não há o que prever (INSERT) / o engine não é seguro. */
export function previewQueries(driver: DriverKind, w: SimpleWrite): { count: string; sample: string } | null {
  if (w.kind === "insert" || !PREVIEW_ENGINES.includes(driver)) return null;
  const where = w.where ? ` WHERE ${w.where}` : "";
  return {
    count: `SELECT COUNT(*) FROM (SELECT 1 FROM ${w.table}${where} LIMIT ${PREVIEW_COUNT_CAP + 1}) AS belt_preview`,
    sample: `SELECT * FROM ${w.table}${where} LIMIT ${PREVIEW_SAMPLE}`,
  };
}

export interface DiffCell {
  col: string;
  before: string | null;
  /** Texto do valor novo: literal sem aspas, ou a expressão (`expr`) quando não dá para calcular. */
  after: string;
  /** true quando `after` é uma expressão, não um valor literal. */
  isExpr: boolean;
}

const norm = (c: string) => c.trim().replace(/^["`[]+|["`\]]+$/g, "").split(".").pop()!.toLowerCase();

/** Valor novo de uma atribuição: literal (número, texto, NULL, booleano) ou a expressão como está. */
export function afterValue(expr: string): { text: string; isExpr: boolean } {
  const e = expr.trim();
  if (/^null$/i.test(e)) return { text: "NULL", isExpr: false };
  if (/^(true|false)$/i.test(e)) return { text: e.toLowerCase(), isExpr: false };
  if (/^-?\d+(\.\d+)?$/.test(e)) return { text: e, isExpr: false };
  const q = /^'((?:[^']|'')*)'$/.exec(e);
  if (q) return { text: q[1].replace(/''/g, "'"), isExpr: false };
  return { text: e, isExpr: true };
}

/** Antes → depois das colunas atribuídas, por linha da amostra. */
export function diffRows(w: SimpleWrite, columns: string[], rows: (string | null)[][]): DiffCell[][] {
  if (w.kind !== "update" || !w.sets) return [];
  const idx = new Map(columns.map((c, i) => [norm(c), i]));
  return rows.map((row) =>
    w.sets!
      .filter((s) => idx.has(norm(s.col)))
      .map((s) => {
        const a = afterValue(s.expr);
        return { col: norm(s.col), before: row[idx.get(norm(s.col))!] ?? null, after: a.text, isExpr: a.isExpr };
      }),
  );
}
