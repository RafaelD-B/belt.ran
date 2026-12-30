import { QueryErrorView } from "./QueryErrorView";
import type { DriverKind, QueryTab } from "../types";
import { t } from "../i18n";

/** Aba «Mensagens» dos resultados: o erro formatado, ou o resumo da execução (tempo, conjuntos,
 *  linhas afetadas/retornadas e os avisos do servidor). Extraído do App.tsx. */
export function MessagesPane({ tab, driver, profileId }: { tab: QueryTab; driver?: DriverKind; profileId?: string }) {
  if (tab.error) return <QueryErrorView error={tab.error} driver={driver} profileId={profileId} />;
  const outcome = tab.outcome;
  if (!outcome) return <div className="grid-message dim">{t("results.noMessages")}</div>;
  return (
    <div className="messages-view mono">
      <div className="msg-ok">
        ✓ {t("results.msg.done", { ms: outcome.elapsed_ms, n: outcome.result_sets.length })}
      </div>
      {outcome.reconnected && <div className="msg-warn">{t("results.reconnectedDuring")}</div>}
      {outcome.result_sets.map((rs, i) =>
        rs.affected_rows != null ? (
          <div key={i}>{t("results.msg.affected", { i: i + 1, n: rs.affected_rows })}</div>
        ) : rs.columns.length > 0 ? (
          <div key={i}>
            {t("results.msg.returned", { i: i + 1, n: rs.rows.length })}
            {rs.rows.length === 0 ? t("results.noRowsSuffix") : ""}
          </div>
        ) : null,
      )}
      {outcome.messages.map((m, i) => (
        <div key={`m${i}`}>{m}</div>
      ))}
    </div>
  );
}
