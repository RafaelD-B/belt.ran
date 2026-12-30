import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";

export type ClientKind = "claude-code" | "claude-desktop" | "cursor" | "codex";
export type ClientState = "not-installed" | "not-connected" | "connected" | "outdated";

export interface ClientStatus {
  kind: ClientKind;
  state: ClientState;
  config_path: string | null;
}

/** Nomes de produto: não se traduzem. */
const LABEL: Record<ClientKind, string> = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
  cursor: "Cursor",
  codex: "Codex",
};

/**
 * «Conectar agentes» em um clique: registra o `beltran mcp` em cada cliente MCP
 * instalado (Claude Code, Claude Desktop, Cursor, Codex). Vazio enquanto
 * carrega; erro de um cliente aparece na linha dele.
 */
export function AgentClients({ onStatus }: { onStatus?: (clients: ClientStatus[]) => void }) {
  const [clients, setClients] = useState<ClientStatus[] | null>(null);
  const [busy, setBusy] = useState<ClientKind | null>(null);
  const [errors, setErrors] = useState<Partial<Record<ClientKind, string>>>({});
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    invoke<ClientStatus[]>("agent_clients")
      .then((c) => {
        setClients(c);
        setLoadError(null);
      })
      .catch((e) => setLoadError(String(e)));
  }, []);

  useEffect(refresh, [refresh]);
  useEffect(() => {
    if (clients) onStatus?.(clients);
  }, [clients, onStatus]);

  const act = async (kind: ClientKind, cmd: "agent_client_connect" | "agent_client_disconnect") => {
    setBusy(kind);
    setErrors((e) => ({ ...e, [kind]: undefined }));
    try {
      const st = await invoke<ClientStatus>(cmd, { kind });
      setClients((cs) => cs?.map((c) => (c.kind === kind ? st : c)) ?? null);
    } catch (e) {
      setErrors((x) => ({ ...x, [kind]: String(e) }));
    } finally {
      setBusy(null);
    }
  };

  if (loadError) return <p className="agent-clients-error">{loadError}</p>;
  if (!clients) return <p className="dim-text">{t("agents.clients.loading")}</p>;

  return (
    <div className="agent-clients">
      <p className="agent-clients-title">{t("agents.clients.title")}</p>
      <ul>
        {clients.map((c) => (
          <li key={c.kind} className={`agent-client ${c.state}`}>
            <span className="agent-client-name">{LABEL[c.kind]}</span>
            <span className="agent-client-state" title={c.config_path ?? undefined}>
              {t(`agents.clients.state.${c.state}`)}
            </span>
            <span className="agent-client-actions">
              {c.state === "connected" ? (
                <button disabled={busy !== null} onClick={() => void act(c.kind, "agent_client_disconnect")}>
                  {t("agents.clients.disconnect")}
                </button>
              ) : c.state !== "not-installed" ? (
                <button className="primary" disabled={busy !== null} onClick={() => void act(c.kind, "agent_client_connect")}>
                  {busy === c.kind
                    ? "…"
                    : t(c.state === "outdated" ? "agents.clients.reconnect" : "agents.clients.connect")}
                </button>
              ) : null}
            </span>
            {errors[c.kind] && <span className="agent-client-error">{errors[c.kind]}</span>}
          </li>
        ))}
      </ul>
      <p className="dim-text">{t("agents.clients.restartHint")}</p>
    </div>
  );
}
