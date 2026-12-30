import { useCallback, useState } from "react";
import { AgentClients, type ClientStatus } from "./AgentClients";
import type { AgentAuditEntry } from "../agentaudit";
import { DEMO_NAME } from "../demoseed";
import { t } from "../i18n";

interface Props {
  /** Log de auditoria dos agentes (decide quais passos já foram feitos). */
  entries: AgentAuditEntry[];
  /** Nome da conexão citada nos prompts de exemplo. */
  connection?: string;
}

/**
 * Guia de 3 passos para o 1º agente (o agente é a primeira tela do belt.ran): conectar o cliente,
 * pedir uma consulta e tentar uma escrita para ver a aprovação. Cada passo se marca sozinho a
 * partir do que já aconteceu — cliente conectado, qualquer chamada no log, alguma escrita que
 * passou pela aprovação — e o primeiro pendente fica em destaque.
 */
export function AgentQuickstart({ entries, connection = DEMO_NAME }: Props) {
  const [clients, setClients] = useState<ClientStatus[] | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const onStatus = useCallback((c: ClientStatus[]) => setClients(c), []);

  const done = [
    clients?.some((c) => c.state === "connected") ?? false,
    entries.length > 0,
    entries.some((e) => e.approval !== undefined),
  ];
  const current = done.findIndex((d) => !d); // -1 = tudo feito

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 1600);
    } catch {
      /* sem permissão de área de transferência: o usuário seleciona e copia */
    }
  };

  const prompt = (id: string, key: "agents.qs.s2.prompt" | "agents.qs.s3.prompt") => {
    const text = t(key, { conn: connection });
    return (
      <div className="qs-prompt">
        <code>{text}</code>
        <button onClick={() => void copy(id, text)}>{t(copied === id ? "agents.qs.copied" : "agents.qs.copy")}</button>
      </div>
    );
  };

  const step = (i: number, title: string, body: React.ReactNode) => (
    <li key={i} className={`qs-step ${done[i] ? "done" : ""} ${current === i ? "current" : ""}`}>
      <span className="qs-num" aria-hidden="true">
        {done[i] ? "✓" : i + 1}
      </span>
      <div className="qs-body">
        <h4>
          {title}
          {done[i] && <span className="qs-done">{t("agents.qs.done")}</span>}
        </h4>
        {body}
      </div>
    </li>
  );

  return (
    <section className="qs" aria-label={t("agents.qs.title")}>
      <h3>{t("agents.qs.title")}</h3>
      <p className="qs-intro">{t("agents.qs.intro", { conn: connection })}</p>
      <ol>
        {step(
          0,
          t("agents.qs.s1"),
          <>
            <p>{t("agents.qs.s1.body")}</p>
            <AgentClients onStatus={onStatus} />
          </>,
        )}
        {step(1, t("agents.qs.s2"), <><p>{t("agents.qs.s2.body")}</p>{prompt("p2", "agents.qs.s2.prompt")}</>)}
        {step(2, t("agents.qs.s3"), <><p>{t("agents.qs.s3.body")}</p>{prompt("p3", "agents.qs.s3.prompt")}</>)}
      </ol>
      <p className="qs-foot">{t("agents.qs.footer")}</p>
    </section>
  );
}
