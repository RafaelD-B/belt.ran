import type { DriverKind } from "./types";

/** Parser CSV com aspas, campos multilinha e detecção de delimitador. */
export function parseCsv(text: string): { rows: string[][]; delimiter: string } {
  const firstLine = text.slice(0, text.indexOf("\n") < 0 ? text.length : text.indexOf("\n"));
  const delimiter = [",", ";", "\t"]
    .map((d) => ({ d, n: firstLine.split(d).length }))
    .sort((a, b) => b.n - a.n)[0].d;

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") rows.push(row);
  }
  return { rows, delimiter };
}

/** Nome de coluna seguro a partir do cabeçalho. */
export function sanitizeIdent(raw: string, index: number): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
  return clean || `coluna_${index + 1}`;
}

export type CsvColType = "integer" | "double" | "text";

/** Inferência simples por amostragem: inteiro → decimal → texto. */
export function inferTypes(dataRows: string[][], columnCount: number): CsvColType[] {
  const types: CsvColType[] = [];
  const sample = dataRows.slice(0, 1000);
  for (let c = 0; c < columnCount; c++) {
    let isInt = true;
    let isNum = true;
    let hasValue = false;
    for (const r of sample) {
      const v = (r[c] ?? "").trim();
      if (v === "") continue;
      hasValue = true;
      if (!/^-?\d{1,18}$/.test(v)) isInt = false;
      if (!/^-?\d+([.,]\d+)?([eE][+-]?\d+)?$/.test(v)) isNum = false;
      if (!isInt && !isNum) break;
    }
    types.push(!hasValue ? "text" : isInt ? "integer" : isNum ? "double" : "text");
  }
  return types;
}

export function sqlType(driver: DriverKind, t: CsvColType): string {
  if (t === "integer") return "BIGINT";
  if (t === "double") return driver === "postgres" ? "DOUBLE PRECISION" : "DOUBLE";
  return "TEXT";
}

/** Normaliza célula para inserção: vazio vira NULL; decimal com vírgula vira ponto. */
export function normalizeCell(value: string | undefined, t: CsvColType): string | null {
  const v = (value ?? "").trim();
  if (v === "") return null;
  if (t === "double") return v.replace(",", ".");
  return v;
}
