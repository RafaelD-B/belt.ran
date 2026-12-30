import type { ColumnDetail } from "./catalog";
import type { DriverKind } from "./types";
// `tr`: este arquivo usa `t` como tipo da coluna.
import { t as tr, tn } from "./i18n";

const FIRST = ["Ana", "Bruno", "Carla", "Diego", "Elena", "Felipe", "Gabi", "Hugo", "Iris", "Jonas", "Lara", "Marco", "Nina", "Otto", "Paula", "Rafa", "Sofia", "Theo"];
const LAST = ["Smith", "Lima", "Costa", "Novak", "Rocha", "Kim", "Silva", "Meyer", "Nunes", "Rossi", "Tanaka", "Barros"];
const WORDS = ["alpha", "beta", "gamma", "delta", "vega", "orion", "atlas", "nova", "lumen", "arc", "prism", "vertex"];

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}
function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}
function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function sqlLiteral(value: string | number | boolean | null, driver: DriverKind): string {
  if (value === null) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") {
    if (driver === "mysql") return value ? "1" : "0";
    return value ? "TRUE" : "FALSE";
  }
  return `'${value.replace(/'/g, "''")}'`;
}

/** Gera um valor plausível para uma coluna, guiado pelo tipo e pelo nome. */
function valueFor(col: ColumnDetail, rowIndex: number): string | number | boolean | null {
  if (col.nullable && Math.random() < 0.08) return null; // ~8% de nulos
  const t = col.dataType.toLowerCase();
  const name = col.name.toLowerCase();

  if (/bool/.test(t)) return Math.random() < 0.5;
  if (/uuid/.test(t)) return crypto.randomUUID();
  if (/serial|^int|integer|bigint|smallint|int\d/.test(t)) {
    if (name === "id" || name.endsWith("_id")) return rowIndex + 1;
    return randInt(0, 10000);
  }
  if (/numeric|decimal|real|double|float|money/.test(t)) {
    return Math.round(Math.random() * 100000) / 100;
  }
  if (/timestamp|datetime/.test(t)) {
    return `2024-${pad(randInt(1, 12))}-${pad(randInt(1, 28))} ${pad(randInt(0, 23))}:${pad(randInt(0, 59))}:00`;
  }
  if (/date/.test(t)) {
    return `2024-${pad(randInt(1, 12))}-${pad(randInt(1, 28))}`;
  }
  if (/time/.test(t)) {
    return `${pad(randInt(0, 23))}:${pad(randInt(0, 59))}:00`;
  }
  if (/json/.test(t)) return '{"example": true}';
  // texto — heurística pelo nome da coluna
  if (/email/.test(name)) return `${pick(FIRST).toLowerCase()}.${pick(WORDS)}@example.com`;
  if (/(^|_)(name|nome)($|_)/.test(name)) return `${pick(FIRST)} ${pick(LAST)}`;
  if (/phone|fone|tel/.test(name)) return `+55 11 9${randInt(1000, 9999)}-${randInt(1000, 9999)}`;
  if (/status|state|situa/.test(name)) return pick(["new", "active", "pending", "done", "cancelled"]);
  if (/url|link|site/.test(name)) return `https://example.com/${pick(WORDS)}`;
  return `${pick(WORDS)}-${randInt(1, 999)}`;
}

/** Gera um INSERT multi-linha com dados aleatórios plausíveis. */
export function generateInserts(
  driver: DriverKind,
  qualifiedTable: string,
  columns: ColumnDetail[],
  count: number,
): string {
  if (columns.length === 0) return `-- ${tr("gen.noColumns", { table: qualifiedTable })}`;
  const q = driver === "postgres" ? '"' : "`";
  const colList = columns.map((c) => `${q}${c.name}${q}`).join(", ");
  const rows: string[] = [];
  for (let i = 0; i < count; i++) {
    const vals = columns.map((c) => sqlLiteral(valueFor(c, i), driver)).join(", ");
    rows.push(`  (${vals})`);
  }
  return (
    `-- ${tr("gen.header", { table: qualifiedTable, rows: tn("results.rows", count) })}\n` +
    `-- ${tr("gen.review")}\n` +
    `INSERT INTO ${qualifiedTable} (${colList})\nVALUES\n${rows.join(",\n")};\n`
  );
}
