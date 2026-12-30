import { useState } from "react";
import {
  addUserSnippet,
  loadUserSnippets,
  removeUserSnippet,
  updateUserSnippet,
} from "../usersnippets";
import type { UserSnippet } from "../usersnippets";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";
import { CloseIcon } from "./Icons";

/** Gerencia os snippets do usuário: prefixo (gatilho no autocomplete) + corpo.
 *  O corpo aceita tabstops estilo Monaco: ${1:algo}, $0, etc. */
export function SnippetsModal({ onClose }: { onClose: () => void }) {
  const [snippets, setSnippets] = useState<UserSnippet[]>(loadUserSnippets);
  const [prefix, setPrefix] = useState("");
  const [body, setBody] = useState("");

  const add = () => {
    if (!prefix.trim() || !body.trim()) return;
    setSnippets(addUserSnippet(prefix, body));
    setPrefix("");
    setBody("");
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal snippets-modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{t("snip.title")}</h2>
        <p className="modal-hint">
          {t("snip.hint")} <code>${"{1:table}"}</code>, <code>$0</code>.
        </p>

        <div className="snippet-new">
          <input
            className="snippet-prefix"
            placeholder={t("snip.prefixPlaceholder")}
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
          />
          <textarea
            className="snippet-body"
            placeholder={"SELECT *\nFROM ${1:table}\nLIMIT 10;"}
            rows={3}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <button className="primary" onClick={add} disabled={!prefix.trim() || !body.trim()}>
            {t("common.add")}
          </button>
        </div>

        <div className="snippet-list">
          {snippets.length === 0 && (
            <div className="explorer-empty">{t("snip.empty")}</div>
          )}
          {snippets.map((s) => (
            <div key={s.id} className="snippet-item">
              <input
                className="snippet-prefix"
                value={s.prefix}
                onChange={(e) => setSnippets(updateUserSnippet(s.id, e.target.value, s.body))}
              />
              <textarea
                className="snippet-body"
                rows={2}
                value={s.body}
                onChange={(e) => setSnippets(updateUserSnippet(s.id, s.prefix, e.target.value))}
              />
              <button
                className="icon-btn"
                title={t("common.remove")} aria-label={t("common.remove")}
                onClick={() => setSnippets(removeUserSnippet(s.id))}
              >
                <CloseIcon />
              </button>
            </div>
          ))}
        </div>

        <div className="modal-actions">
          <button onClick={onClose}>{t("common.close")}</button>
        </div>
      </div>
    </div>
  );
}
