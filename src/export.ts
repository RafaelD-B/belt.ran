import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import * as XLSX from "xlsx";
import type { DriverKind, ResultSet } from "./types";
import { t } from "./i18n";

export type ExportFormat = "csv" | "json" | "xlsx" | "sql";

function csvField(value: string | null): string {
  if (value === null) return "";
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function toCsv(rs: ResultSet): string {
  const header = rs.columns.map((c) => csvField(c.name)).join(",");
  const lines = rs.rows.map((row) => row.map(csvField).join(","));
  return [header, ...lines].join("\r\n") + "\r\n";
}

/** Um result set como TSV (cabeçalho + linhas), para copiar pra área de transferência. */
export function toTsv(rs: ResultSet): string {
  const header = rs.columns.map((c) => c.name).join("\t");
  const lines = rs.rows.map((row) => row.map((v) => v ?? "").join("\t"));
  return [header, ...lines].join("\n");
}

/** TODOS os result sets (com colunas) como TSV, separados por linha em branco.
 *  É o "Copiar tudo" da barra quando o script tem vários resultados. */
export function resultSetsToTsv(sets: ResultSet[]): string {
  return sets
    .filter((rs) => rs.columns.length > 0)
    .map(toTsv)
    .join("\n\n");
}

export function toJson(rs: ResultSet): string {
  const objects = rs.rows.map((row) =>
    Object.fromEntries(rs.columns.map((c, i) => [c.name, row[i]])),
  );
  return JSON.stringify(objects, null, 2);
}

/** Result set como INSERTs para uma tabela alvo. */
export function toInserts(rs: ResultSet, driver: DriverKind, table: string): string {
  const q = driver === "postgres" ? '"' : "`";
  const qid = (n: string) => `${q}${n}${q}`;
  const lit = (v: string | null) => {
    if (v === null) return "NULL";
    let s = v;
    if (driver === "mysql") s = s.replace(/\\/g, "\\\\");
    return `'${s.replace(/'/g, "''")}'`;
  };
  const cols = rs.columns.map((c) => qid(c.name)).join(", ");
  const target = table || "minha_tabela";
  const lines: string[] = [];
  for (let i = 0; i < rs.rows.length; i += 100) {
    const values = rs.rows
      .slice(i, i + 100)
      .map((row) => `(${row.map(lit).join(", ")})`)
      .join(",\n");
    lines.push(`INSERT INTO ${target} (${cols}) VALUES\n${values};`);
  }
  return lines.join("\n") + "\n";
}

/** Result set como planilha .xlsx (base64). */
export function toXlsxBase64(rs: ResultSet): string {
  const aoa = [rs.columns.map((c) => c.name), ...rs.rows.map((r) => r.map((v) => v ?? ""))];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, t("rdiff.result"));
  return XLSX.write(wb, { type: "base64", bookType: "xlsx" });
}

/** Vários result sets numa planilha .xlsx — um por aba (base64). */
export function toXlsxManyBase64(sets: ResultSet[]): string {
  const wb = XLSX.utils.book_new();
  sets.forEach((rs, i) => {
    const aoa = [rs.columns.map((c) => c.name), ...rs.rows.map((r) => r.map((v) => v ?? ""))];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), t("results.resultN", { n: i + 1 }));
  });
  return XLSX.write(wb, { type: "base64", bookType: "xlsx" });
}

/** Abre o diálogo de salvar e grava o result set no formato pedido.
 *  Retorna o caminho gravado, ou null se o usuário cancelou. */
export async function exportResultSet(
  rs: ResultSet,
  format: ExportFormat,
  opts?: { driver?: DriverKind; table?: string },
): Promise<string | null> {
  const ext = format;
  const filterNames: Record<ExportFormat, string> = {
    csv: "CSV",
    json: "JSON",
    xlsx: "Excel",
    sql: "SQL",
  };
  const path = await save({
    defaultPath: `${t("export.fileName")}.${ext}`,
    filters: [{ name: filterNames[format], extensions: [ext] }],
  });
  if (!path) return null;

  if (format === "xlsx") {
    await invoke("save_base64_file", { path, base64: toXlsxBase64(rs) });
    return path;
  }
  const content =
    format === "csv"
      ? toCsv(rs)
      : format === "json"
        ? toJson(rs)
        : toInserts(rs, opts?.driver ?? "postgres", opts?.table ?? "minha_tabela");
  await invoke("save_text_file", { path, content });
  return path;
}

/** Exporta TODOS os result sets (com colunas) num arquivo só. xlsx vira um
 *  arquivo com uma aba por resultado; csv/sql concatenam blocos; json vira um
 *  objeto `{ "Resultado 1": [...], … }`. Com um único resultado, cai no export
 *  simples. Retorna o caminho, ou null se cancelou/não há o que exportar. */
export async function exportResultSets(
  sets: ResultSet[],
  format: ExportFormat,
  opts?: { driver?: DriverKind; table?: string },
): Promise<string | null> {
  const exportable = sets.filter((s) => s.columns.length > 0);
  if (exportable.length === 0) return null;
  if (exportable.length === 1) return exportResultSet(exportable[0], format, opts);

  const filterNames: Record<ExportFormat, string> = {
    csv: "CSV",
    json: "JSON",
    xlsx: "Excel",
    sql: "SQL",
  };
  const path = await save({
    defaultPath: `resultados.${format}`,
    filters: [{ name: filterNames[format], extensions: [format] }],
  });
  if (!path) return null;

  if (format === "xlsx") {
    await invoke("save_base64_file", { path, base64: toXlsxManyBase64(exportable) });
    return path;
  }
  let content: string;
  if (format === "csv") {
    // blocos separados por linha em branco; cada um com seu próprio cabeçalho
    content = exportable.map((rs) => toCsv(rs)).join("\r\n");
  } else if (format === "json") {
    const obj: Record<string, unknown> = {};
    exportable.forEach((rs, i) => {
      obj[t("results.resultN", { n: i + 1 })] = rs.rows.map((row) =>
        Object.fromEntries(rs.columns.map((c, j) => [c.name, row[j]])),
      );
    });
    content = JSON.stringify(obj, null, 2);
  } else {
    content = exportable
      .map((rs) => toInserts(rs, opts?.driver ?? "postgres", opts?.table ?? "minha_tabela"))
      .join("\n");
  }
  await invoke("save_text_file", { path, content });
  return path;
}
