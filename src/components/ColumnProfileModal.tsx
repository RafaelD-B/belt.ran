import { useEffect, useState } from "react";
import { execute } from "../api";
import { profileColumnQueries } from "../profile";
import type { DriverKind } from "../types";
import { fmtNumber, t } from "../i18n";
import { modalA11y } from "../modala11y";

interface Stats {
  total: number;
  naoNulos: number;
  distintos: number;
  minimo: string;
  maximo: string;
}
interface TopValue {
  value: string;
  freq: number;
}

/** Perfil de dados de uma coluna: cardinalidade, nulos, min/max e top valores. */
export function ColumnProfileModal({
  sessionId,
  driver,
  ns,
  table,
  column,
  onClose,
}: {
  sessionId: string;
  driver: DriverKind;
  ns: string;
  table: string;
  column: string;
  onClose: () => void;
}) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [top, setTop] = useState<TopValue[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const q = profileColumnQueries(driver, ns, table, column);
        const [s, t] = await Promise.all([execute(sessionId, q.stats, 1), execute(sessionId, q.top, 50)]);
        if (!alive) return;
        const r = s.result_sets[0]?.rows[0] ?? [];
        setStats({
          total: Number(r[0] ?? 0),
          naoNulos: Number(r[1] ?? 0),
          distintos: Number(r[2] ?? 0),
          minimo: r[3] == null ? "∅" : String(r[3]),
          maximo: r[4] == null ? "∅" : String(r[4]),
        });
        setTop(
          (t.result_sets[0]?.rows ?? []).map((row) => ({
            value: row[0] == null ? "(null)" : String(row[0]),
            freq: Number(row[1] ?? 0),
          })),
        );
      } catch (e) {
        if (alive) setError(String(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [sessionId, driver, ns, table, column]);

  const nulos = stats ? stats.total - stats.naoNulos : 0;
  const pct = (n: number) => (stats && stats.total > 0 ? Math.round((n / stats.total) * 1000) / 10 : 0);
  const maxFreq = top.reduce((m, v) => Math.max(m, v.freq), 0);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal col-profile" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <h2>
          Perfil · <span className="cp-col">{column}</span>
        </h2>
        <p className="dim cp-sub">
          {ns}.{table}
        </p>

        {loading && <div className="cp-msg dim">{t("cprof.computing")}</div>}
        {error && <div className="cp-msg conn-error">{error}</div>}

        {stats && !loading && (
          <>
            <div className="cp-cards">
              <div className="cp-card">
                <div className="cp-num">{fmtNumber(stats.total)}</div>
                <div className="cp-lbl">{t("cprof.rows")}</div>
              </div>
              <div className="cp-card">
                <div className="cp-num">{fmtNumber(stats.distintos)}</div>
                <div className="cp-lbl">{t("cprof.distinct", { pct: pct(stats.distintos) })}</div>
              </div>
              <div className="cp-card">
                <div className="cp-num">{fmtNumber(nulos)}</div>
                <div className="cp-lbl">{t("cprof.nulls", { pct: pct(nulos) })}</div>
              </div>
            </div>
            <div className="cp-minmax">
              <span>
                <b>{t("grid.agg.min")}:</b> {stats.minimo}
              </span>
              <span>
                <b>{t("grid.agg.max")}:</b> {stats.maximo}
              </span>
            </div>

            <div className="cp-top-title">{t("cprof.top")}</div>
            <div className="cp-top">
              {top.length === 0 && <div className="dim">{t("cprof.noData")}</div>}
              {top.map((v, i) => (
                <div key={i} className="cp-row" title={`${v.value} — ${fmtNumber(v.freq)}`}>
                  <div className="cp-row-val">{v.value}</div>
                  <div className="cp-bar-wrap">
                    <div
                      className="cp-bar"
                      style={{ width: `${maxFreq > 0 ? (v.freq / maxFreq) * 100 : 0}%` }}
                    />
                  </div>
                  <div className="cp-row-freq">{fmtNumber(v.freq)}</div>
                </div>
              ))}
            </div>
          </>
        )}

        <div className="cp-actions">
          <button className="rt-btn" onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
