import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { AgentApprovalRequest } from "../agentaudit";
import { highlightSql } from "../sqlhl";
import { notify } from "../notify";
import { modalA11y } from "../modala11y";
import { t } from "../i18n";
import { WritePreview } from "./WritePreview";

/** Intervalo de leitura da fila (o agente espera até 120 s). */
export const APPROVAL_POLL_MS = 1500;
/** Botões travados após o pedido exibido mudar. */
export const ARM_DELAY_MS = 1200;

/** Caracteres invisíveis/de direção (bidi, largura zero) ficam VISÍVEIS: o
 *  texto aprovado é o que se vê. Linhas em branco em sequência são resumidas. */
export function revealHidden(sql: string): string {
  const named: Record<string, string> = {
    "\u200b": "⟨ZWSP⟩", "\u200c": "⟨ZWNJ⟩", "\u200d": "⟨ZWJ⟩", "\u2060": "⟨WJ⟩", "\ufeff": "⟨BOM⟩",
    "\u202a": "⟨LRE⟩", "\u202b": "⟨RLE⟩", "\u202c": "⟨PDF⟩", "\u202d": "⟨LRO⟩", "\u202e": "⟨RLO⟩",
    "\u2066": "⟨LRI⟩", "\u2067": "⟨RLI⟩", "\u2068": "⟨FSI⟩", "\u2069": "⟨PDI⟩", "\u200e": "⟨LRM⟩", "\u200f": "⟨RLM⟩",
  };
  return sql
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, (c) => named[c] ?? "⟨?⟩")
    .replace(/(\s*\n){4,}/g, (m) => `\n⟨${t("approval.blankLines", { n: m.split("\n").length - 1 })}⟩\n`);
}

/** Statements no texto (fora de aspas): mais de um é destacado no diálogo. */
export function statementCount(sql: string): number {
  let n = 0;
  let code = false;
  let quote: string | null = null;
  for (const ch of sql) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      code = true;
    } else if (ch === ";") {
      if (code) n++;
      code = false;
    } else if (!/\s/.test(ch)) code = true;
  }
  return code ? n + 1 : n;
}

/**
 * Aprovação humana das escritas do agente: lê a fila do `beltran mcp`
 * (`agent_approvals_pending`) e mostra o pedido mais antigo para a pessoa
 * aprovar ou recusar. Ao chegar um pedido novo, traz a janela para a frente e
 * manda uma notificação do sistema. Esc/fundo NÃO decidem: o pedido continua
 * na fila (e expira sozinho se ninguém responder).
 */
export function AgentApprovals({ pollMs = APPROVAL_POLL_MS }: { pollMs?: number }) {
  const [pending, setPending] = useState<AgentApprovalRequest[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const seen = useRef(new Set<string>());
  // Pedido exibido: se trocar (outro chegou/este sumiu), os botões ficam
  // travados por um instante — o clique nunca cai num pedido que não foi lido.
  const [shownId, setShownId] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const list = await invoke<AgentApprovalRequest[]>("agent_approvals_pending");
      setPending(list);
      const fresh = list.filter((r) => !seen.current.has(r.id));
      for (const r of fresh) seen.current.add(r.id);
      if (fresh.length > 0) {
        void getCurrentWindow().setFocus().catch(() => {});
        void notify(t("approval.notifyTitle"), t("approval.notifyBody", { connection: fresh[0].connection }));
      }
    } catch {
      // fora do Tauri / fila ilegível: sem pedidos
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

  const req = pending[0];
  const reqId = req?.id ?? null;
  // Só a troca do id rearma (depender de `shownId` limparia o próprio timer).
  useEffect(() => {
    setShownId(reqId);
    setArmed(false);
    if (!reqId) return;
    const id = setTimeout(() => setArmed(true), ARM_DELAY_MS);
    return () => clearTimeout(id);
  }, [reqId]);
  if (!req) return null;

  const decide = async (approve: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await invoke("agent_approval_decide", { id: req.id, approve });
      setPending((p) => p.filter((x) => x.id !== req.id));
    } catch (e) {
      setError(String(e));
      void refresh();
    } finally {
      setBusy(false);
    }
  };

  const secs = Math.max(0, Math.round((req.expires_at - now) / 1000));
  const prod = req.environment === "production";
  const ready = armed && shownId === req.id && !busy;
  const stmts = statementCount(req.query);
  const isRead = req.kind === "read";
  return (
    <div className="modal-backdrop">
      <div className="modal approval-modal" ref={modalA11y} role="alertdialog" aria-label={t(isRead ? "approval.titleRead" : "approval.title")}>
        <h2>{t(isRead ? "approval.titleRead" : "approval.title")}</h2>
        <p className="approval-who">
          {t(isRead ? "approval.whoRead" : "approval.who", { client: req.client ?? t("approval.anAgent"), connection: req.connection })}
          {prod && <span className="approval-env">{t("conn.env.production")}</span>}
        </p>
        {stmts > 1 && <p className="approval-warn">{t("approval.multi", { n: stmts })}</p>}
        {req.database && <p className="dim-text">{t("approval.database", { db: req.database })}</p>}
        <pre className="approval-sql" dangerouslySetInnerHTML={{ __html: highlightSql(revealHidden(req.query)) }} />
        {!isRead && <WritePreview req={req} />}
        <p className="dim-text">
          {t("approval.expires", { s: secs })}
          {pending.length > 1 && ` · ${t("approval.more", { n: pending.length - 1 })}`}
        </p>
        {error && <p className="approval-error">{error}</p>}
        <div className="modal-actions">
          <span className="approval-id">#{req.id.slice(0, 8)}</span>
          <button disabled={!ready} onClick={() => void decide(false)}>
            {t("approval.deny")}
          </button>
          <button className={prod ? "danger" : "primary"} disabled={!ready} onClick={() => void decide(true)}>
            {t(isRead ? "approval.approveRead" : "approval.approve")}
          </button>
        </div>
      </div>
    </div>
  );
}
