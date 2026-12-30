// Funções built-in por família de engine, para o autocomplete de SQL.
// Dados puros (sem Monaco) — o provider os transforma em snippets `nome($0)`.

import type { SqlFunction } from "./sqlcomplete";
import { ENGINES } from "./engines";
import type { DriverKind } from "./types";
import { t } from "./i18n";
import type { MessageKey } from "./i18n";

/** Comuns ao SQL padrão — disponíveis em praticamente todos os dialetos. */
const COMMON: readonly SqlFunction[] = [
  { name: "COUNT", args: true, detail: "COUNT(*|expr) · number of rows" },
  { name: "SUM", args: true, detail: "SUM(expr) · sum" },
  { name: "AVG", args: true, detail: "AVG(expr) · average" },
  { name: "MIN", args: true, detail: "MIN(expr) · smallest value" },
  { name: "MAX", args: true, detail: "MAX(expr) · largest value" },
  { name: "COALESCE", args: true, detail: "COALESCE(a, b, …) · first non-null" },
  { name: "NULLIF", args: true, detail: "NULLIF(a, b) · NULL if a = b" },
  { name: "CAST", args: true, detail: "CAST(expr AS type)" },
  { name: "ABS", args: true, detail: "ABS(n) · absolute value" },
  { name: "ROUND", args: true, detail: "ROUND(n [, digits])" },
  { name: "FLOOR", args: true, detail: "FLOOR(n) · rounds down" },
  { name: "CEIL", args: true, detail: "CEIL(n) · rounds up" },
  { name: "LOWER", args: true, detail: "LOWER(text)" },
  { name: "UPPER", args: true, detail: "UPPER(text)" },
  { name: "TRIM", args: true, detail: "TRIM(texto) · removes spaces" },
  { name: "LENGTH", args: true, detail: "LENGTH(texto) · length" },
  { name: "SUBSTRING", args: true, detail: "SUBSTRING(text, start, len)" },
  { name: "REPLACE", args: true, detail: "REPLACE(text, from, to)" },
];

const POSTGRES: readonly SqlFunction[] = [
  { name: "NOW", args: false, detail: "NOW() · current timestamp" },
  { name: "CURRENT_DATE", args: false, detail: "current date" },
  { name: "CURRENT_TIMESTAMP", args: false, detail: "current timestamp" },
  { name: "COALESCE", args: true, detail: "COALESCE(a, b, …) · first non-null" },
  { name: "CONCAT", args: true, detail: "CONCAT(a, b, …)" },
  { name: "CONCAT_WS", args: true, detail: "CONCAT_WS(sep, a, b, …)" },
  { name: "STRING_AGG", args: true, detail: "STRING_AGG(expr, sep) · aggregates text" },
  { name: "ARRAY_AGG", args: true, detail: "ARRAY_AGG(expr) · aggregates into an array" },
  { name: "JSONB_BUILD_OBJECT", args: true, detail: "JSONB_BUILD_OBJECT(k, v, …)" },
  { name: "DATE_TRUNC", args: true, detail: "DATE_TRUNC('day', ts) · truncates a date" },
  { name: "TO_CHAR", args: true, detail: "TO_CHAR(value, format)" },
  { name: "EXTRACT", args: true, detail: "EXTRACT(field FROM ts)" },
  { name: "GENERATE_SERIES", args: true, detail: "GENERATE_SERIES(start, stop [, step])" },
  { name: "ROW_NUMBER", args: false, detail: "ROW_NUMBER() OVER (…) · window" },
  { name: "RANK", args: false, detail: "RANK() OVER (…) · window" },
];

const MYSQL: readonly SqlFunction[] = [
  { name: "NOW", args: false, detail: "NOW() · current timestamp" },
  { name: "CURDATE", args: false, detail: "CURDATE() · current date" },
  { name: "CURRENT_TIMESTAMP", args: false, detail: "current timestamp" },
  { name: "IFNULL", args: true, detail: "IFNULL(a, b) · b if a is NULL" },
  { name: "IF", args: true, detail: "IF(cond, a, b)" },
  { name: "CONCAT", args: true, detail: "CONCAT(a, b, …)" },
  { name: "CONCAT_WS", args: true, detail: "CONCAT_WS(sep, a, b, …)" },
  { name: "GROUP_CONCAT", args: true, detail: "GROUP_CONCAT(expr) · aggregates text" },
  { name: "DATE_FORMAT", args: true, detail: "DATE_FORMAT(date, format)" },
  { name: "DATEDIFF", args: true, detail: "DATEDIFF(a, b) · days between dates" },
  { name: "JSON_EXTRACT", args: true, detail: "JSON_EXTRACT(doc, path)" },
  { name: "ROW_NUMBER", args: false, detail: "ROW_NUMBER() OVER (…) · window" },
];

const SQLSERVER: readonly SqlFunction[] = [
  { name: "GETDATE", args: false, detail: "GETDATE() · current date/time" },
  { name: "SYSDATETIME", args: false, detail: "SYSDATETIME() · high precision" },
  { name: "ISNULL", args: true, detail: "ISNULL(a, b) · b if a is NULL" },
  { name: "IIF", args: true, detail: "IIF(cond, a, b)" },
  { name: "CONCAT", args: true, detail: "CONCAT(a, b, …)" },
  { name: "CONCAT_WS", args: true, detail: "CONCAT_WS(sep, a, b, …)" },
  { name: "STRING_AGG", args: true, detail: "STRING_AGG(expr, sep) · aggregates text" },
  { name: "FORMAT", args: true, detail: "FORMAT(value, format)" },
  { name: "DATEADD", args: true, detail: "DATEADD(part, n, date)" },
  { name: "DATEDIFF", args: true, detail: "DATEDIFF(part, start, end)" },
  { name: "CONVERT", args: true, detail: "CONVERT(type, expr [, style])" },
  { name: "TRY_CONVERT", args: true, detail: "TRY_CONVERT(tipo, expr) · NULL if it fails" },
  { name: "ROW_NUMBER", args: false, detail: "ROW_NUMBER() OVER (…) · window" },
];

const SQLITE: readonly SqlFunction[] = [
  { name: "IFNULL", args: true, detail: "IFNULL(a, b) · b if a is NULL" },
  { name: "DATE", args: true, detail: "DATE(ts [, modifiers])" },
  { name: "DATETIME", args: true, detail: "DATETIME('now' [, …])" },
  { name: "STRFTIME", args: true, detail: "STRFTIME(format, ts)" },
  { name: "GROUP_CONCAT", args: true, detail: "GROUP_CONCAT(expr [, sep])" },
  { name: "JSON_EXTRACT", args: true, detail: "JSON_EXTRACT(doc, path)" },
];

const CLICKHOUSE: readonly SqlFunction[] = [
  { name: "now", args: false, detail: "now() · current timestamp" },
  { name: "today", args: false, detail: "today() · current date" },
  { name: "toDateTime", args: true, detail: "toDateTime(expr)" },
  { name: "toStartOfDay", args: true, detail: "toStartOfDay(ts)" },
  { name: "uniqExact", args: true, detail: "uniqExact(expr) · exact distinct count" },
  { name: "uniq", args: true, detail: "uniq(expr) · approximate distinct count" },
  { name: "quantile", args: true, detail: "quantile(level)(expr)" },
  { name: "arrayJoin", args: true, detail: "arrayJoin(arr) · explodes an array" },
  { name: "groupArray", args: true, detail: "groupArray(expr) · aggregates into an array" },
];

const BY_FAMILY: Record<string, readonly SqlFunction[]> = {
  postgres: [...POSTGRES, ...COMMON],
  mysql: [...MYSQL, ...COMMON],
  sqlserver: [...SQLSERVER, ...COMMON],
  sqlite: [...SQLITE, ...COMMON],
  clickhouse: [...CLICKHOUSE, ...COMMON],
};

/** Remove duplicatas por nome (mantém a 1ª ocorrência — específica do dialeto
 *  antes das comuns). */
function dedupe(list: readonly SqlFunction[]): readonly SqlFunction[] {
  const seen = new Set<string>();
  const out: SqlFunction[] = [];
  for (const fn of list) {
    const k = fn.name.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(fn);
  }
  return out;
}

/** Descrições (a parte depois do «·» no detail) traduzidas pelo catálogo; as
 *  assinaturas ficam em inglês, como na documentação dos próprios bancos. */
const DESC_KEYS: Record<string, MessageKey> = {
  "absolute value": "func.abs",
  "aggregates into an array": "func.arrayAgg",
  "average": "func.avg",
  "rounds up": "func.ceil",
  "first non-null": "func.firstNonNull",
  "number of rows": "func.count",
  "current date": "func.currentDate",
  "days between dates": "func.daysBetween",
  "truncates a date": "func.truncDate",
  "rounds down": "func.floor",
  "current date/time": "func.currentDateTime",
  "aggregates text": "func.aggText",
  "b if a is NULL": "func.bIfNull",
  "length": "func.length",
  "largest value": "func.max",
  "smallest value": "func.min",
  "current timestamp": "func.currentTimestamp",
  "NULL if a = b": "func.nullIfEqual",
  "window": "func.window",
  "sum": "func.sum",
  "high precision": "func.highPrecision",
  "removes spaces": "func.trim",
  "NULL if it fails": "func.nullIfFails",
  "explodes an array": "func.explodeArray",
  "approximate distinct count": "func.uniqApprox",
  "exact distinct count": "func.uniqExact",
};

function localize(fn: SqlFunction): SqlFunction {
  if (!fn.detail) return fn;
  const [sig, desc] = fn.detail.includes(" · ") ? fn.detail.split(" · ") : ["", fn.detail];
  const key = DESC_KEYS[desc];
  if (!key) return fn;
  return { ...fn, detail: sig ? `${sig} · ${t(key)}` : t(key) };
}

/** Funções built-in do driver ativo. `null`/família sem lista → o conjunto
 *  comum do SQL padrão. */
export function functionsForDriver(driver: DriverKind | null): readonly SqlFunction[] {
  if (!driver) return dedupe(COMMON).map(localize);
  const family = ENGINES[driver]?.family;
  const list = (family && BY_FAMILY[family]) || COMMON;
  return dedupe(list).map(localize);
}
