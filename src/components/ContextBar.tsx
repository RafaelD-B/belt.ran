import { t } from "../i18n";
import { Chevron, ChevronDownIcon } from "./Icons";

interface ContextBarProps {
  conn: string;
  database?: string | null;
  connected: boolean;
  /** Cor da conexão (`--conn`) para distinguir prod/dev à primeira vista. */
  color?: string | null;
  /** Engine com múltiplos bancos (PG/SQL Server): habilita o «banco ▾». */
  canSwitchDb: boolean;
  /** Estado do dropdown de bancos (null = fechado). */
  switcher: { loading: boolean; list: string[] } | null;
  onOpenSwitcher: () => void;
  onCloseSwitcher: () => void;
  onPickDatabase: (db: string) => void;
}

/**
 * "Você está aqui": conexão + banco da aba ativa, sempre visível acima do
 * editor. Em PG/SQL Server o banco é um
 * seletor que reconecta a aba ao banco escolhido.
 */
export function ContextBar({
  conn,
  database,
  connected,
  color,
  canSwitchDb,
  switcher,
  onOpenSwitcher,
  onCloseSwitcher,
  onPickDatabase,
}: ContextBarProps) {
  const dbLabel = database || t("ctx.defaultDb");
  return (
    <span
      className={`context-bar ${connected ? "is-connected" : "is-disconnected"}`}
      style={color ? ({ "--conn": color } as React.CSSProperties) : undefined}
    >
      <span className="ctx-dot" title={t(connected ? "ctx.connected" : "ctx.disconnected")} />
      <span className="ctx-conn" title={conn}>
        {conn}
      </span>
      <span className="ctx-sep"><Chevron /></span>
      {canSwitchDb ? (
        <span className="ctx-db-wrap">
          <button
            type="button"
            className="ctx-db"
            title={t("ctx.switchDb")}
            onClick={() => (switcher ? onCloseSwitcher() : onOpenSwitcher())}
          >
            {dbLabel} <span className="ctx-caret"><ChevronDownIcon size={9} /></span>
          </button>
          {switcher && (
            <>
              <div className="ctx-backdrop" onClick={onCloseSwitcher} />
              <div className="ctx-menu" role="listbox">
                {switcher.loading ? (
                  <div className="ctx-menu-empty">{t("ctx.loadingDbs")}</div>
                ) : switcher.list.length === 0 ? (
                  <div className="ctx-menu-empty">{t("ctx.noDbs")}</div>
                ) : (
                  switcher.list.map((db) => (
                    <button
                      key={db}
                      type="button"
                      role="option"
                      aria-selected={db === database}
                      className={`ctx-menu-item ${db === database ? "current" : ""}`}
                      onClick={() => onPickDatabase(db)}
                    >
                      {db === database ? "● " : ""}
                      {db}
                    </button>
                  ))
                )}
              </div>
            </>
          )}
        </span>
      ) : (
        database && (
          <span className="ctx-db static" title={dbLabel}>
            {dbLabel}
          </span>
        )
      )}
    </span>
  );
}
