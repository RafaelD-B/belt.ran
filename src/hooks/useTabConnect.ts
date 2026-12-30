import { useCallback, useRef } from "react";
import type { MutableRefObject } from "react";
import { closeSession, createSession, execute } from "../api";
import { t } from "../i18n";
import type { ConnectionProfile, QueryTab } from "../types";

/** Pergunta, em PG/SQL Server, qual banco a sessão realmente está usando. */
const CURRENT_DB_PROBE: Partial<Record<ConnectionProfile["driver"], string>> = {
  postgres: "SELECT current_database()",
  sqlserver: "SELECT DB_NAME()",
};

interface Deps {
  tabs: QueryTab[];
  profiles: ConnectionProfile[];
  patchTab: (id: string, patch: Partial<QueryTab>) => void;
  resolveProfile: (p: ConnectionProfile) => Promise<ConnectionProfile>;
  ensureCatalog: (sessionId: string, driver: ConnectionProfile["driver"], profileId: string, force?: boolean) => void;
  syncExplorerForTab: (p: ConnectionProfile) => Promise<void>;
  /** Execuções aguardando a sessão da aba nascer (Executar pede a conexão). */
  pendingRunRef: MutableRefObject<Map<string, "statement" | "script">>;
}

/**
 * (Re)conexão da sessão de uma aba, com estado «conectando» (cronômetro + Cancelar).
 * Cancelar não derruba a tentativa no servidor: se ela terminar depois, a sessão
 * que nasceu é fechada em vez de ser aplicada à aba.
 */
export function useTabConnect({
  tabs,
  profiles,
  patchTab,
  resolveProfile,
  ensureCatalog,
  syncExplorerForTab,
  pendingRunRef,
}: Deps) {
  // aba → número da tentativa vigente. Tentativa que não é mais a vigente
  // (cancelada ou substituída por outra) descarta o próprio resultado.
  const attempts = useRef(new Map<string, number>());
  const seq = useRef(0);
  // aba → sessão vigente, para uma sonda de banco atrasada não valer para a sessão de antes.
  const liveSession = useRef(new Map<string, string>());

  /** O banco REAL da sessão (o rótulo não pode só repetir o que pedimos): PG/SQL Server perguntam ao
   *  servidor. Enfeite: qualquer falha aqui é engolida e NUNCA derruba uma conexão que deu certo. */
  const probeCurrentDb = useCallback(
    (tabId: string, profile: ConnectionProfile, sessionId: string) => {
      try {
        const probe = CURRENT_DB_PROBE[profile.driver];
        if (!probe) return;
        void execute(sessionId, probe, 1)
          .then((o) => {
            const db = String(o.result_sets[0]?.rows[0]?.[0] ?? "");
            if (db && liveSession.current.get(tabId) === sessionId) patchTab(tabId, { currentDb: db });
          })
          .catch(() => {}); // sem sonda o rótulo cai no banco pedido
      } catch {
        /* idem */
      }
    },
    [patchTab],
  );

  /**
   * Abre a sessão de uma aba para `profile`, marcando «conectando» até terminar.
   * Não consulta `tabs`: serve também à aba recém-criada, que ainda não está lá.
   * `dbOverride` (troca de banco pelo seletor) vira o banco-alvo da aba e recarrega o catálogo.
   * `replaces`: a sessão que esta substitui — é fechada quando a nova nasce (senão vazava uma
   * conexão por troca/reconexão). Se a nova falhar, a antiga continua.
   */
  const openSession = useCallback(
    async (tabId: string, profile: ConnectionProfile, database?: string, dbOverride?: string, replaces?: string | null) => {
      const attempt = ++seq.current;
      attempts.current.set(tabId, attempt);
      patchTab(tabId, {
        error: null,
        profileId: profile.id,
        connecting: { since: Date.now(), name: profile.name },
        ...(dbOverride ? { database } : {}),
      });
      try {
        // Respeita o banco-alvo da aba (PG/SQL Server sem banco fixo).
        const target = database ? { ...profile, database } : profile;
        const sessionId = await createSession(await resolveProfile(target));
        if (attempts.current.get(tabId) !== attempt) {
          void closeSession(sessionId); // cancelada/substituída enquanto conectava
          return;
        }
        attempts.current.delete(tabId);
        liveSession.current.set(tabId, sessionId);
        patchTab(tabId, { sessionId, connecting: null, txnActive: false, profileId: profile.id, currentDb: undefined });
        if (replaces && replaces !== sessionId) void closeSession(replaces);
        // Só a troca de banco recarrega aqui; senão o explorador (abaixo) carrega o catálogo.
        if (dbOverride) ensureCatalog(sessionId, profile.driver, profile.id, true);
        // Conectar a aba também acende a conexão no explorador à esquerda.
        void syncExplorerForTab(profile);
        probeCurrentDb(tabId, profile, sessionId);
      } catch (e) {
        if (attempts.current.get(tabId) !== attempt) return; // cancelada: erro não interessa
        attempts.current.delete(tabId);
        pendingRunRef.current.delete(tabId); // falhou ao conectar: não roda depois
        patchTab(tabId, { error: String(e), connecting: null });
      }
    },
    [patchTab, resolveProfile, ensureCatalog, syncExplorerForTab, pendingRunRef, probeCurrentDb],
  );

  /**
   * (Re)conecta a sessão de uma aba. `profileId` permite escolher OUTRA conexão
   * (aponta a aba para ela) — útil quando a queda/erro persiste ou o perfil
   * original sumiu. Sem `profileId`, reconecta ao perfil atual da aba.
   */
  const reconnectTab = useCallback(
    async (tabId: string, profileId?: string, dbOverride?: string) => {
      const tab = tabs.find((x) => x.id === tabId);
      const profile = profiles.find((p) => p.id === (profileId ?? tab?.profileId));
      if (!tab) return;
      if (!profile) {
        patchTab(tabId, { error: t("tab.err.connNotFound"), resultView: "messages" });
        return;
      }
      await openSession(tabId, profile, dbOverride ?? tab.database, dbOverride, tab.sessionId);
    },
    [tabs, profiles, patchTab, openSession],
  );

  /**
   * Troca o banco da aba (PG/SQL Server): reconecta no banco escolhido. Recusa com a aba ocupada
   * (uma query rodando terminaria no banco antigo) e pede confirmação com transação aberta (a troca
   * a descarta: é outra sessão).
   */
  const switchDatabase = useCallback(
    async (tabId: string, db: string, confirm: (title: string, message: string, opts?: { confirmLabel?: string; danger?: boolean }) => Promise<boolean>) => {
      const tab = tabs.find((x) => x.id === tabId);
      if (!tab || db === (tab.currentDb ?? tab.database) || tab.connecting) return;
      if (tab.executing) {
        patchTab(tabId, { error: t("tab.err.switchWhileRunning"), resultView: "messages" });
        return;
      }
      if (tab.txnActive && !(await confirm(t("ctx.switchDb.title"), t("ctx.switchDb.txn"), { confirmLabel: t("ctx.switchDb.go"), danger: true }))) return;
      await reconnectTab(tabId, undefined, db);
    },
    [tabs, patchTab, reconnectTab],
  );

  /** Desiste da conexão em andamento: a aba volta a «desconectada» e nada roda depois. */
  const cancelConnect = useCallback(
    (tabId: string) => {
      attempts.current.delete(tabId);
      pendingRunRef.current.delete(tabId);
      patchTab(tabId, { connecting: null });
    },
    [patchTab, pendingRunRef],
  );

  return { reconnectTab, openSession, cancelConnect, switchDatabase };
}
