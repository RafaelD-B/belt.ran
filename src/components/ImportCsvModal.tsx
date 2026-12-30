import { ModalHead } from "./ui/Form";
import { ENGINES } from "../engines";
import { UploadIcon } from "./ui/icons";
import { useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import * as XLSX from "xlsx";
import { execute, readFileBase64, readTextFile } from "../api";
import { buildInserts } from "../backup";
import { inferTypes, normalizeCell, parseCsv, sanitizeIdent, sqlType } from "../csv";
import type { ConnectionProfile } from "../types";
import { fmtNumber, t, tn } from "../i18n";
import { modalA11y } from "../modala11y";

/** Converte um array de objetos JSON em linhas [cabeçalho, ...dados]. */
function jsonToRows(text: string): string[][] {
  const data = JSON.parse(text);
  const arr = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [data];
  const keys: string[] = [];
  for (const obj of arr) {
    if (obj && typeof obj === "object") {
      for (const k of Object.keys(obj)) if (!keys.includes(k)) keys.push(k);
    }
  }
  const toCell = (v: unknown) =>
    v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return [keys, ...arr.map((o: Record<string, unknown>) => keys.map((k) => toCell(o?.[k])))];
}

const MAX_ROWS = 200_000;
const BATCH = 100;

interface Props {
  profile: ConnectionProfile;
  namespace: string;
  sessionId: string;
  onDone: (table: string) => void;
  onClose: () => void;
}

export function ImportCsvModal({ profile, namespace, sessionId, onDone, onClose }: Props) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [rows, setRows] = useState<string[][]>([]);
  const [delimiter, setDelimiter] = useState(",");
  const [tableName, setTableName] = useState("");
  const [hasHeader, setHasHeader] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const q = profile.driver === "postgres" ? '"' : "`";
  const qid = (name: string) => `${q}${name}${q}`;

  const header = useMemo(() => {
    if (rows.length === 0) return [];
    const width = Math.max(...rows.slice(0, 50).map((r) => r.length));
    return Array.from({ length: width }, (_, i) =>
      hasHeader ? sanitizeIdent(rows[0]?.[i] ?? "", i) : `coluna_${i + 1}`,
    );
  }, [rows, hasHeader]);

  const dataRows = useMemo(
    () => (hasHeader ? rows.slice(1) : rows),
    [rows, hasHeader],
  );
  const types = useMemo(
    () => inferTypes(dataRows, header.length),
    [dataRows, header.length],
  );

  const pickFile = async () => {
    setError(null);
    const path = await open({
      multiple: false,
      filters: [
        { name: t("props.data"), extensions: ["csv", "tsv", "txt", "xlsx", "xls", "json"] },
      ],
    });
    if (typeof path !== "string") return;
    try {
      const ext = path.split(".").pop()?.toLowerCase() ?? "";
      let parsedRows: string[][];
      let delim = ",";
      if (ext === "xlsx" || ext === "xls") {
        const b64 = await readFileBase64(path);
        const wb = XLSX.read(b64, { type: "base64" });
        const ws = wb.Sheets[wb.SheetNames[0]];
        parsedRows = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, defval: "", raw: false });
        setHasHeader(true);
      } else if (ext === "json") {
        parsedRows = jsonToRows(await readTextFile(path));
        setHasHeader(true);
      } else {
        const parsed = parseCsv(await readTextFile(path));
        parsedRows = parsed.rows;
        delim = parsed.delimiter;
      }
      if (parsedRows.length === 0) {
        setError(t("import.empty"));
        return;
      }
      setRows(parsedRows);
      setDelimiter(delim);
      setFileName(path);
      const base = path.split("/").pop()?.replace(/\.[^.]+$/, "") ?? "importado";
      setTableName(sanitizeIdent(base, 0));
    } catch (e) {
      setError(String(e));
    }
  };

  const runImport = async () => {
    if (!tableName.trim() || header.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const target = `${qid(namespace)}.${qid(tableName.trim())}`;
      const columnsDdl = header
        .map((name, i) => `    ${qid(name)} ${sqlType(profile.driver, types[i])} NULL`)
        .join(",\n");
      setProgress(t("import.creating"));
      await execute(sessionId, `CREATE TABLE ${target} (\n${columnsDdl}\n)`, 10);

      const limited = dataRows.slice(0, MAX_ROWS);
      const normalized = limited.map((r) =>
        header.map((_, i) => normalizeCell(r[i], types[i])),
      );
      const statements = buildInserts(
        profile.driver,
        target,
        header.map(qid),
        normalized,
      );
      for (let i = 0; i < statements.length; i += BATCH) {
        const chunk = statements.slice(i, i + BATCH).join("\n");
        await execute(sessionId, chunk, 10);
        setProgress(
          t("import.inserting", { done: fmtNumber(Math.min((i + BATCH) * 100, normalized.length)), total: fmtNumber(normalized.length) }),
        );
      }
      onDone(tableName.trim());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={busy ? undefined : onClose}>
      <div className="modal import-modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <ModalHead
          icon={<UploadIcon />}
          title={
            <>
              {t("import.title")}
              <span className="driver-badge">{ENGINES[profile.driver].badge}</span>
            </>
          }
          subtitle={namespace}
        />

        {!fileName ? (
          <>
            <p className="modal-hint">
              {t("import.hint")}
            </p>
            <button className="primary" onClick={() => void pickFile()}>
              {t("import.pickFile")}
            </button>
          </>
        ) : (
          <>
            <p className="modal-hint">
              {fileName.split("/").pop()}
              {/\.(csv|tsv|txt)$/i.test(fileName) && (
                <>
                  {" · delimitador "}
                  <code>{delimiter === "\t" ? "TAB" : delimiter}</code>
                </>
              )}{" · "}
              {tn("results.rows", dataRows.length)}
              {dataRows.length > MAX_ROWS &&
                t("import.firstN", { n: fmtNumber(MAX_ROWS) })}
            </p>
            <label className="check-row">
              <input
                type="checkbox"
                checked={hasHeader}
                onChange={(e) => setHasHeader(e.target.checked)}
              />
              {t("import.hasHeader")}
            </label>
            <label>
              {t("import.tableName")}
              <input value={tableName} onChange={(e) => setTableName(e.target.value)} />
            </label>

            <div className="import-preview">
              <table className="grid-table">
                <thead>
                  <tr>
                    {header.map((h, i) => (
                      <th key={i}>
                        {h}
                        <span className="col-type"> {sqlType(profile.driver, types[i]).toLowerCase()}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {dataRows.slice(0, 8).map((r, ri) => (
                    <tr key={ri}>
                      {header.map((_, ci) => (
                        <td key={ci} className={!r[ci]?.trim() ? "cell-null" : undefined}>
                          {r[ci]?.trim() || "NULL"}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {progress && <div className="test-ok">{progress}</div>}
        {error && <div className="test-fail">{error}</div>}

        <div className="modal-actions">
          <button disabled={busy} onClick={onClose}>
            {t(busy ? "import.importing" : "toolbar.cancel")}
          </button>
          <div style={{ flex: 1 }} />
          {fileName && (
            <button
              className="primary"
              disabled={busy || !tableName.trim()}
              onClick={() => void runImport()}
            >
              {busy ? t("import.importing") : t("import.importN", { rows: tn("results.rows", Math.min(dataRows.length, MAX_ROWS)) })}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
