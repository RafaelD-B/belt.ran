import type { ResultSet } from "../types";
import { t, tn } from "../i18n";
import type { MessageKey } from "../i18n";

export type GridView = "table" | "tree" | "text" | "transpose";

export const GRID_VIEWS: Array<{ id: GridView; label: MessageKey }> = [
  { id: "table", label: "views.table" },
  { id: "tree", label: "views.tree" },
  { id: "text", label: "views.text" },
  { id: "transpose", label: "views.transpose" },
];

const NULL = "∅";
const cell = (v: string | null) => (v === null ? NULL : v);

/** Texto monoespaçado alinhado, estilo saída de console (psql/mysql). */
function TextView({ rs, limit }: { rs: ResultSet; limit: number }) {
  const rows = rs.rows.slice(0, limit);
  const headers = rs.columns.map((c) => c.name);
  const widths = headers.map((h, i) =>
    Math.min(
      60,
      Math.max(h.length, ...rows.map((r) => cell(r[i]).length), 3),
    ),
  );
  const pad = (s: string, w: number) => (s.length > w ? s.slice(0, w - 1) + "…" : s.padEnd(w));
  const line = (cells: string[]) => cells.map((c, i) => pad(c, widths[i])).join("  ");
  const sep = widths.map((w) => "─".repeat(w)).join("  ");
  const body = rows.map((r) => line(r.map((v) => cell(v))));
  return (
    <pre className="rv-text">
      {[line(headers), sep, ...body].join("\n")}
      {rs.rows.length > limit ? `\n… +${tn("results.rows", rs.rows.length - limit)}` : ""}
    </pre>
  );
}

/** Cada linha como um objeto JSON expansível. */
function TreeView({ rs, limit }: { rs: ResultSet; limit: number }) {
  const rows = rs.rows.slice(0, limit);
  return (
    <div className="rv-tree">
      {rows.map((r, ri) => {
        const preview = rs.columns
          .map((c, i) => `${c.name}: ${cell(r[i])}`)
          .join(", ");
        return (
          <details key={ri} className="rv-tree-row">
            <summary>
              <span className="rv-idx">{ri + 1}</span>
              <span className="rv-preview">{`{ ${preview} }`}</span>
            </summary>
            <div className="rv-tree-fields">
              {rs.columns.map((c, i) => (
                <div className="rv-field" key={i}>
                  <span className="rv-key">{c.name}</span>
                  <span className="rv-type">{c.type_name}</span>
                  <span className={`rv-val ${r[i] === null ? "null" : ""}`}>{cell(r[i])}</span>
                </div>
              ))}
            </div>
          </details>
        );
      })}
      {rs.rows.length > limit && (
        <div className="rv-more">… +{rs.rows.length - limit} linha(s)</div>
      )}
    </div>
  );
}

/** Transposto: colunas viram linhas (campo | linha 1 | linha 2 …). Útil para
 *  poucas linhas muito largas. */
function TransposeView({ rs, limit }: { rs: ResultSet; limit: number }) {
  const rows = rs.rows.slice(0, limit);
  return (
    <div className="rv-scroll">
      <table className="rv-transpose">
        <thead>
          <tr>
            <th>{t("views.field")}</th>
            {rows.map((_, ri) => (
              <th key={ri}>{t("grid.form.row", { n: ri + 1 })}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rs.columns.map((c, ci) => (
            <tr key={ci}>
              <th className="rv-fieldname">
                {c.name}
                <span className="rv-type">{c.type_name}</span>
              </th>
              {rows.map((r, ri) => (
                <td key={ri} className={r[ci] === null ? "null" : ""}>
                  {cell(r[ci])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rs.rows.length > limit && (
        <div className="rv-more">… +{rs.rows.length - limit} linha(s) ocultas (transpor mostra poucas)</div>
      )}
    </div>
  );
}

/** Visões alternativas do result set (não-tabela). "table" é tratada fora,
 *  pela ResultsGrid completa (edição/FK/streaming). */
export function AltResultView({ resultSet, view }: { resultSet: ResultSet; view: GridView }) {
  if (view === "text") return <TextView rs={resultSet} limit={2000} />;
  if (view === "tree") return <TreeView rs={resultSet} limit={2000} />;
  if (view === "transpose") return <TransposeView rs={resultSet} limit={50} />;
  return null;
}
