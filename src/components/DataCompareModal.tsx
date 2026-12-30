import { useState } from "react";
import type { CompareResult, DiffStatus } from "../compare";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";
import { CloseIcon } from "./Icons";

interface Props {
  result: CompareResult;
  leftName: string;
  rightName: string;
  keyColName: string;
  onClose: () => void;
}

const STATUS_LABEL: Record<DiffStatus, string> = {
  same: "=",
  changed: "≠",
  onlyLeft: "◀",
  onlyRight: "▶",
};

const NULL = "∅";
const show = (v: string | null | undefined) => (v === null || v === undefined ? NULL : v);

/** Diff de dois result sets lado a lado (mesma query em duas conexões). */
export function DataCompareModal({ result, leftName, rightName, keyColName, onClose }: Props) {
  const [hideSame, setHideSame] = useState(true);
  const rows = hideSame ? result.rows.filter((r) => r.status !== "same") : result.rows;
  const { summary } = result;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal compare-modal" ref={modalA11y} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>
            {t("cmp.title")}{" "}
            <span className="col-type">
              ◀ {leftName} · {rightName} ▶ · {t("cmp.key")}: {keyColName || t("cmp.column1")}
            </span>
          </h2>
          <button className="icon-btn" onClick={onClose} title={t("common.close")} aria-label={t("common.close")}>
            <CloseIcon />
          </button>
        </div>

        <div className="compare-summary">
          <span className="cmp-pill same">{t("cmp.same", { n: summary.same })}</span>
          <span className="cmp-pill changed">{t("cmp.changed", { n: summary.changed })}</span>
          <span className="cmp-pill only-left">{t("cmp.onlyLeft", { n: summary.onlyLeft })}</span>
          <span className="cmp-pill only-right">{t("cmp.onlyRight", { n: summary.onlyRight })}</span>
          <label className="cmp-toggle">
            <input type="checkbox" checked={hideSame} onChange={(e) => setHideSame(e.target.checked)} />
            {t("cmp.hideSame")}
          </label>
        </div>

        <div className="compare-scroll">
          <table className="compare-table">
            <thead>
              <tr>
                <th className="cmp-status-col">{t("cmp.status")}</th>
                {result.columns.map((c, i) => (
                  <th key={i}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td className="cmp-empty" colSpan={result.columns.length + 1}>
                    {t("cmp.noDiff")}
                  </td>
                </tr>
              )}
              {rows.map((r, ri) => (
                <tr key={ri} className={`cmp-row ${r.status}`}>
                  <td className="cmp-status">{STATUS_LABEL[r.status]}</td>
                  {result.columns.map((_, ci) => {
                    if (r.status === "changed" && r.changed.has(ci)) {
                      return (
                        <td key={ci} className="cmp-cell changed">
                          <span className="cmp-old">{show(r.left?.[ci])}</span>
                          <span className="cmp-arrow"> → </span>
                          <span className="cmp-new">{show(r.right?.[ci])}</span>
                        </td>
                      );
                    }
                    const v = r.status === "onlyRight" ? r.right?.[ci] : r.left?.[ci];
                    return (
                      <td key={ci} className="cmp-cell">
                        {show(v)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
