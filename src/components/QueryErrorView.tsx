import { completionCatalogFor } from "../catalog";
import { didYouMean, explainQueryError } from "../queryError";
import { explainConnError, formatRawError } from "../dberror";
import type { DriverKind } from "../types";
import { t } from "../i18n";
import { BulbIcon, WarnIcon } from "./Icons";

/** Candidatos (colunas ou tabelas) do catálogo da conexão, para "você quis dizer". */
function candidates(profileId: string | undefined, category: string | undefined): string[] {
  if (!profileId) return [];
  const cat = completionCatalogFor(profileId);
  if (!cat) return [];
  const out = new Set<string>();
  if (category === "undefined-column") {
    for (const cols of cat.columns.values()) for (const c of cols) out.add(c.name);
  } else if (category === "undefined-table") {
    for (const tables of cat.tables.values()) for (const t of tables) out.add(t);
  }
  return [...out];
}

/** Trechos entre crases na dica viram `<code>` (nome de método, operador, sintaxe). */
export function withCode(text: string): React.ReactNode[] {
  return text.split("`").map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part));
}

/** Erro de execução com título claro + dica acionável + texto cru do servidor. */
export function QueryErrorView({
  error,
  driver,
  profileId,
}: {
  error: string;
  driver?: DriverKind;
  profileId?: string;
}) {
  // Erro de query tem prioridade; se não for reconhecido como query, tenta
  // explicar como erro de CONEXÃO (pg_hba, auth, TLS…). Em ambos o cru é
  // preservado e mostrado no <pre>.
  const q = explainQueryError(error, driver);
  const info = q.category ? q : explainConnError(error);
  const showRaw = info.raw.trim() !== info.title.trim();

  // "Você quis dizer?" — fuzzy contra o catálogo (só faz sentido para erros de
  // query com objeto identificado).
  let suggestion: string | null = null;
  if (q.subject && (q.category === "undefined-column" || q.category === "undefined-table")) {
    suggestion = didYouMean(q.subject, candidates(profileId, q.category));
  }

  const line = q.line;
  return (
    <div className="query-error">
      <div className="qerr-title">
        <WarnIcon /> {info.title}
        {line != null && <span className="qerr-line">{t("qerr.line", { line })}</span>}
      </div>
      {suggestion && (
        <div className="qerr-suggest">
          {t("qerr.didYouMean")} <b>{suggestion}</b>?
        </div>
      )}
      {info.hint && <div className="qerr-hint"><BulbIcon /> <span>{withCode(info.hint)}</span></div>}
      {showRaw && <pre className="qerr-raw">{formatRawError(info.raw)}</pre>}
    </div>
  );
}
