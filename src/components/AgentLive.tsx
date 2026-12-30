import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";

/** Execução do agente em andamento (= `live::Running` no Rust). */
export interface AgentRunning {
  id: string;
  ts: number;
  deadline: number;
  client?: string;
  tool: string;
  connection: string;
  connection_id: string;
  driver: string;
  environment?: string;
  query: string;
}

export const LIVE_POLL_MS = 1000;

/**
 * Painel flutuante «Agente rodando»: o que o `beltran mcp` está executando
 * agora, com o tempo correndo e Cancelar (mata a query no servidor). Some
 * quando não há nada em andamento.
 */
export function AgentLive({ pollMs = LIVE_POLL_MS }: { pollMs?: number }) {
  const [running, setRunning] = useState<AgentRunning[]>([]);
  const [cancelling, setCancelling] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const refresh = useCallback(async () => {
    try {
      setRunning(await invoke<AgentRunning[]>("agent_live"));
    } catch {
      // fora do Tauri: nada em andamento
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => {
      setNow(Date.now());
      void refresh();
    }, pollMs);
    return () => clearInterval(id);
  }, [refresh, pollMs]);

  if (running.length === 0) return null;

  const cancel = async (id: string) => {
    setCancelling((s) => new Set(s).add(id));
    setError(null);
    try {
      await invoke("agent_live_cancel", { id });
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="agent-live" role="status" aria-label={t("live.title")}>
      <div className="agent-live-title">{t("live.title")}</div>
      {running.map((r) => (
        <div key={r.id} className="agent-live-item">
          <div className="agent-live-head">
            <span className="agent-live-conn">
              {r.connection}
              {r.environment === "production" && <span className="approval-env">{t("conn.env.production")}</span>}
            </span>
            <span className="agent-live-time">{t("live.elapsed", { s: Math.max(0, Math.round((now - r.ts) / 1000)) })}</span>
          </div>
          <code className="agent-live-sql" title={r.query}>
            {r.query.replace(/\s+/g, " ")}
          </code>
          <div className="agent-live-foot">
            <span className="dim-text">{r.client ?? t("approval.anAgent")}</span>
            <button className="danger" disabled={cancelling.has(r.id)} onClick={() => void cancel(r.id)}>
              {cancelling.has(r.id) ? t("live.cancelling") : t("live.cancel")}
            </button>
          </div>
        </div>
      ))}
      {error && <p className="approval-error">{error}</p>}
    </div>
  );
}
