import { useEffect, useRef, useState } from "react";
import { clearAiKey, getAiKey, setAiKey, streamChat } from "../ai";
import type { AiMessage, StreamHandle } from "../ai";
import type { ConnectionProfile } from "../types";
import { t } from "../i18n";
import { CloseIcon, CopilotIcon, KeyLineIcon } from "./Icons";

interface Props {
  profile: ConnectionProfile | null;
  /** Sessão do explorador — habilita a ferramenta run_query (somente leitura). */
  querySessionId?: string;
  getEditorSql: () => string;
  onInsertSql: (sql: string) => void;
  onClose: () => void;
}

/** Divide a resposta em texto corrido e blocos ```sql``` acionáveis. */
function splitSegments(content: string): Array<{ kind: "text" | "sql"; body: string }> {
  const segments: Array<{ kind: "text" | "sql"; body: string }> = [];
  const re = /```(?:sql)?\n?([\s\S]*?)(?:```|$)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    if (m.index > last) segments.push({ kind: "text", body: content.slice(last, m.index) });
    segments.push({ kind: "sql", body: m[1].trim() });
    last = m.index + m[0].length;
  }
  if (last < content.length) segments.push({ kind: "text", body: content.slice(last) });
  return segments.filter((s) => s.body.trim().length > 0);
}

export function AiPanel({ profile, querySessionId, getEditorSql, onInsertSql, onClose }: Props) {
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [keyErr, setKeyErr] = useState<string | null>(null);
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const streamRef = useRef<StreamHandle | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Valida no clique (botão sempre ativo, sem cara de "desabilitado").
  const saveKey = () => {
    const k = keyInput.trim();
    if (!k.startsWith("sk-ant-")) {
      setKeyErr(t("ai.keyFormat"));
      return;
    }
    void setAiKey(k).then(() => {
      setHasKey(true);
      setKeyInput("");
      setKeyErr(null);
    });
  };

  useEffect(() => {
    void getAiKey().then((k) => setHasKey(Boolean(k)));
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages]);

  const send = async (text: string) => {
    if (!profile || !text.trim() || streaming) return;
    setError(null);
    const history: AiMessage[] = [...messages, { role: "user", content: text.trim() }];
    setMessages([...history, { role: "assistant", content: "" }]);
    setInput("");
    setStreaming(true);
    try {
      const appendToLast = (delta: string) =>
        setMessages((prev) => {
          const next = [...prev];
          const lastMsg = next[next.length - 1];
          next[next.length - 1] = { ...lastMsg, content: lastMsg.content + delta };
          return next;
        });
      await streamChat(
        profile,
        history,
        appendToLast,
        (h) => (streamRef.current = h),
        querySessionId,
        (sql) => appendToLast(`\n⏵ ${t("ai.queried")}: ${sql.replace(/\s+/g, " ").slice(0, 140)}\n`),
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (!/abort/i.test(message)) setError(message);
      // remove a resposta vazia se nada chegou
      setMessages((prev) =>
        prev[prev.length - 1]?.content === "" ? prev.slice(0, -1) : prev,
      );
    } finally {
      setStreaming(false);
      streamRef.current = null;
    }
  };

  const quick = (template: string) => {
    const sql = getEditorSql().trim();
    if (!sql) return;
    void send(`${template}\n\`\`\`sql\n${sql}\n\`\`\``);
  };

  if (hasKey === null) {
    return (
      <div className="ai-panel-body">
        <div className="ai-header">
          <span>{t("ai.title")}</span>
          <button className="icon-btn" aria-label={t("common.close")} onClick={onClose}><CloseIcon /></button>
        </div>
        <div className="grid-message dim">{t("common.loading")}</div>
      </div>
    );
  }

  if (!hasKey) {
    return (
      <div className="ai-panel-body">
        <div className="ai-header">
          <span>{t("ai.title")}</span>
          <button className="icon-btn" aria-label={t("common.close")} onClick={onClose}><CloseIcon /></button>
        </div>
        <div className="ai-setup">
          <p className="modal-hint">
            {t("ai.setupHint")}
          </p>
          <input
            type="password"
            placeholder="sk-ant-…"
            value={keyInput}
            onChange={(e) => {
              setKeyInput(e.target.value);
              if (keyErr) setKeyErr(null);
            }}
            onKeyDown={(e) => e.key === "Enter" && saveKey()}
          />
          {keyErr && <p className="ai-key-err">{keyErr}</p>}
          <button className="primary" onClick={saveKey}>
            {t("ai.saveKey")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="ai-panel-body">
      <div className="ai-header">
        <span>
          <CopilotIcon /> {t("ai.title")}
          {profile && (
            <span className="col-type"> {profile.name}</span>
          )}
        </span>
        <span>
          <button
            className="icon-btn"
            title={t("ai.removeKey")}
            aria-label={t("ai.removeKey")}
            onClick={() => void clearAiKey().then(() => setHasKey(false))}
          >
            <KeyLineIcon size={14} />
          </button>
          <button className="icon-btn" aria-label={t("common.close")} onClick={onClose}><CloseIcon /></button>
        </span>
      </div>

      <div className="ai-messages" ref={scrollRef}>
        {messages.length === 0 && (
          <div className="ai-empty">
            {t("ai.empty")}
            <br />
            <i>{t("ai.example")}</i>
          </div>
        )}
        {messages.map((msg, i) => (
          <div key={i} className={`ai-msg ai-${msg.role}`}>
            {msg.role === "user" ? (
              <div className="ai-bubble">{msg.content}</div>
            ) : (
              <div className="ai-bubble">
                {splitSegments(msg.content).map((seg, si) =>
                  seg.kind === "text" ? (
                    <p key={si}>{seg.body}</p>
                  ) : (
                    <div key={si} className="ai-sql">
                      <pre>{seg.body}</pre>
                      <div className="ai-sql-actions">
                        <button onClick={() => onInsertSql(seg.body)}>
                          {t("ai.insert")}
                        </button>
                        <button
                          onClick={() => void navigator.clipboard.writeText(seg.body)}
                        >
                          {t("viewer.copy")}
                        </button>
                      </div>
                    </div>
                  ),
                )}
                {streaming && i === messages.length - 1 && (
                  <span className="spinner" />
                )}
              </div>
            )}
          </div>
        ))}
        {error && <div className="tree-error">{error}</div>}
      </div>

      <div className="ai-quick">
        <button disabled={streaming || !profile} onClick={() => quick(t("ai.quickExplainPrompt"))}>
          {t("ai.quickExplain")}
        </button>
        <button
          disabled={streaming || !profile}
          onClick={() => quick(t("ai.quickOptimizePrompt"))}
        >
          {t("ai.quickOptimize")}
        </button>
        {streaming && (
          <button onClick={() => streamRef.current?.abort()}>{t("ai.stop")}</button>
        )}
      </div>

      <div className="ai-input">
        <textarea
          placeholder={
            profile
              ? t("ai.inputPlaceholder")
              : t("ai.inputNoTab")
          }
          value={input}
          disabled={!profile || streaming}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send(input);
            }
          }}
        />
      </div>
    </div>
  );
}
