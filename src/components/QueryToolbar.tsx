import type React from "react";
import { CheckIcon, RunIcon, StopIcon, FormatIcon, PlanIcon, PlanRealIcon, RefreshIcon, SettingsIcon } from "./Icons";
import { ContextBar } from "./ContextBar";
import { kbd } from "../platform";
import type { PlanMode } from "../explain";
import type { QueryTab } from "../types";
import { fmtNumber, t } from "../i18n";

interface QueryToolbarProps {
  activeTab: QueryTab;
  maxRowsOptions: number[];
  onRun: (e: React.MouseEvent) => void;
  onCancel: () => void;
  onFormat: () => void;
  onExplain: (mode: PlanMode) => void;
  onEndTransaction: (kind: "commit" | "rollback") => void;
  patchTab: (id: string, patch: Partial<QueryTab>) => void;
  /** Engine tem painel de sessão (isolamento/timeouts/flags)? PG e SQL Server. */
  sessionSupported?: boolean;
  onOpenSession?: () => void;
  /** Editor SQL (mostra "Formatar"). Mongo/Kafka: false. */
  isSql?: boolean;
  /** Engine cancela a query in-flight de verdade (mostra "Cancelar"). */
  canCancel?: boolean;
  /** Engine tem plano de execução (mostra Plano / Plano real). */
  hasPlan?: boolean;
  /** Engine tem transação manual (autocommit / commit / rollback). */
  hasTransactions?: boolean;
  /** Nome e cor da conexão da aba ativa (indicador "você está aqui"). */
  connName?: string;
  connColor?: string | null;
  /** Seletor de banco (PG/SQL Server) na barra de contexto. */
  canSwitchDb?: boolean;
  dbSwitcher?: { loading: boolean; list: string[] } | null;
  onOpenDbSwitcher?: () => void;
  onCloseDbSwitcher?: () => void;
  onPickDatabase?: (db: string) => void;
}

/** Barra de ações da aba de query: executar/cancelar/formatar/plano,
 *  autocommit + transação manual e limite de linhas. */
export function QueryToolbar({
  activeTab,
  maxRowsOptions,
  onRun,
  onCancel,
  onFormat,
  onExplain,
  onEndTransaction,
  patchTab,
  sessionSupported,
  onOpenSession,
  isSql = true,
  canCancel = true,
  hasPlan = true,
  hasTransactions = true,
  connName,
  connColor,
  canSwitchDb = false,
  dbSwitcher = null,
  onOpenDbSwitcher = () => {},
  onCloseDbSwitcher = () => {},
  onPickDatabase = () => {},
}: QueryToolbarProps) {
  return (
    <div className="toolbar query-toolbar">
      <ContextBar
        conn={connName ?? t("toolbar.noConnection")}
        database={activeTab.currentDb ?? activeTab.database}
        connected={!!activeTab.sessionId}
        color={connColor}
        canSwitchDb={canSwitchDb}
        switcher={dbSwitcher}
        onOpenSwitcher={onOpenDbSwitcher}
        onCloseSwitcher={onCloseDbSwitcher}
        onPickDatabase={onPickDatabase}
      />
      <button
        className="primary"
        disabled={activeTab.executing}
        onClick={onRun}
        title={
          activeTab.sessionId
            ? t("toolbar.runHint", { key: kbd("Enter") })
            : t("toolbar.runHintDisconnected")
        }
      >
        <RunIcon /> {t("toolbar.run")}
      </button>
      {canCancel && (
        <button
          disabled={!activeTab.executing}
          onClick={onCancel}
          title={t("toolbar.cancelHint")}
          aria-label={t("toolbar.cancel")}
        >
          <StopIcon /> <span className="tb-label">{t("toolbar.cancel")}</span>
        </button>
      )}
      {isSql && (
        <button onClick={onFormat} title={t("toolbar.formatHint", { key: kbd("F", { shift: true }) })} aria-label={t("toolbar.format")}>
          <FormatIcon /> <span className="tb-label">{t("toolbar.format")}</span>
        </button>
      )}
      {hasPlan && (
        <>
          <button
            disabled={activeTab.executing || !activeTab.sessionId}
            onClick={() => onExplain("estimated")}
            title={t("toolbar.planHint")}
            aria-label={t("results.tab.plan")}
          >
            <PlanIcon /> <span className="tb-label">{t("results.tab.plan")}</span>
          </button>
          <button
            disabled={activeTab.executing || !activeTab.sessionId}
            onClick={() => onExplain("analyze")}
            title={t("toolbar.planRealHint")}
            aria-label={t("toolbar.planReal")}
          >
            <PlanRealIcon /> <span className="tb-label">{t("toolbar.planReal")}</span>
          </button>
        </>
      )}
      {sessionSupported && (
        <button
          disabled={!activeTab.sessionId}
          onClick={onOpenSession}
          title={t("toolbar.sessionHint")}
          aria-label={t("toolbar.session")}
        >
          <SettingsIcon /> <span className="tb-label">{t("toolbar.session")}</span>
        </button>
      )}
      <span className="toolbar-spacer" />
      {hasTransactions && (
        <>
          <button
            type="button"
            role="switch"
            aria-checked={activeTab.autocommit}
            className={`switch-label ${activeTab.autocommit ? "on" : ""}`}
            title={t("toolbar.autocommitHint")}
            onClick={() => {
              // Desligar com transação aberta seria ambíguo: exige finalizar antes.
              if (activeTab.autocommit && activeTab.txnActive) return;
              patchTab(activeTab.id, { autocommit: !activeTab.autocommit });
            }}
          >
            <span className="switch-track">
              <span className="switch-knob" />
            </span>
            autocommit
          </button>
          {!activeTab.autocommit && (
            <span className={`txn-badge ${activeTab.txnActive ? "active" : ""}`}>
              {t(activeTab.txnActive ? "toolbar.txnOpen" : "toolbar.txnNone")}
            </span>
          )}
          {activeTab.txnActive && (
            <>
              <button
                className="txn-commit"
                onClick={() => onEndTransaction("commit")}
                title={t("toolbar.commitHint")}
              >
                <CheckIcon /> Commit
              </button>
              <button
                className="txn-rollback"
                onClick={() => onEndTransaction("rollback")}
                title={t("toolbar.rollbackHint")}
              >
                <RefreshIcon size={12} /> Rollback
              </button>
            </>
          )}
        </>
      )}
      <span className="toolbar-sep" />
      <label className="maxrows-label">
        {t("toolbar.limit")}
        <select
          value={activeTab.maxRows}
          onChange={(e) => patchTab(activeTab.id, { maxRows: Number(e.target.value) })}
        >
          {maxRowsOptions.map((n) => (
            <option key={n} value={n}>
              {fmtNumber(n)}
            </option>
          ))}
        </select>
      </label>
      {activeTab.executing && <span className="toolbar-status">{t("toolbar.running")}</span>}
    </div>
  );
}
