import { explainConnError, formatRawError } from "../dberror";
import { t } from "../i18n";
import { WarnIcon } from "./Icons";

/**
 * Erro embaixo de um nó da árvore: só o título curto (o texto cru do driver tem centenas de
 * caracteres e não cabe numa linha). O texto completo fica no tooltip e, com `onOpen`, um clique
 * abre o diálogo de erro inteiro.
 */
export function TreeError({ error, onOpen }: { error: string; onOpen?: (raw: string) => void }) {
  const info = explainConnError(error);
  const title = info.category ? info.title : info.title.replace(/^connection failed:\s*/i, "");
  return (
    <div
      className={`tree-error${onOpen ? " clickable" : ""}`}
      title={`${formatRawError(error)}${onOpen ? `\n\n${t("agents.details")}` : ""}`}
      role={onOpen ? "button" : undefined}
      tabIndex={onOpen ? 0 : undefined}
      onClick={onOpen ? () => onOpen(error) : undefined}
      onKeyDown={onOpen ? (e) => (e.key === "Enter" || e.key === " ") && onOpen(error) : undefined}
    >
      <WarnIcon size={12} />
      <span className="tree-error-text">{title}</span>
    </div>
  );
}
