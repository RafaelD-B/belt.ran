import { ModalHead } from "./ui/Form";
import { ENGINES } from "../engines";
import { SlidersIcon } from "./ui/icons";
import { useEffect, useState } from "react";
import { execute } from "../api";
import { diffApply, sessionSpec, type Knob } from "../sessionopts";
import type { ConnectionProfile } from "../types";
import { t, tn, tx } from "../i18n";
import { modalA11y } from "../modala11y";

interface Props {
  profile: ConnectionProfile;
  sessionId: string;
  onClose: () => void;
}

/** Knob de texto livre: enum sem opções pré-definidas (search_path, timezone…). */
function isFreeText(k: Knob): boolean {
  return k.kind === "enum" && (!k.options || k.options.length === 0);
}

/**
 * Painel "Sessão" ao vivo: lê os valores atuais da sessão da aba (isolamento,
 * timeouts, flags de SET) e aplica mudanças na hora via SET/PRAGMA. Efêmero —
 * vale enquanto a conexão viver. Cobertura v1: PostgreSQL e SQL Server.
 */
export function SessionModal({ profile, sessionId, onClose }: Props) {
  const spec = sessionSpec(profile.driver);
  const [current, setCurrent] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<number | null>(null);

  const load = async () => {
    if (!spec) return;
    setBusy(true);
    setError(null);
    try {
      const out = await execute(sessionId, spec.readQuery, 1000);
      const rs = out.result_sets[0];
      const cur = spec.parse(rs?.rows ?? [], rs?.columns.map((c) => c.name) ?? []);
      setCurrent(cur);
      setDraft(cur);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, profile.driver]);

  if (!spec) {
    return (
      <div className="modal-backdrop" onMouseDown={onClose}>
        <div className="modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
          <h2>{t("session.title")}</h2>
          <p className="modal-hint">
            {t("session.unsupported")}
          </p>
          <div className="modal-actions">
            <button onClick={onClose}>{t("common.close")}</button>
          </div>
        </div>
      </div>
    );
  }

  const stmts = diffApply(spec, current, draft);
  const dirty = stmts.length > 0;
  // Agrupa: parâmetros (isolamento/timeouts/texto) e flags (toggles ON/OFF).
  const params = spec.knobs.filter((k) => k.kind !== "bool");
  const flags = spec.knobs.filter((k) => k.kind === "bool");

  const apply = async () => {
    if (!dirty) return;
    setBusy(true);
    setError(null);
    setApplied(null);
    try {
      for (const sql of stmts) {
        await execute(sessionId, sql, 1);
      }
      setApplied(stmts.length);
      await load(); // relê os valores efetivos (o servidor pode normalizar)
    } catch (e) {
      setError(String(e));
      await load();
    } finally {
      setBusy(false);
    }
  };

  const set = (key: string, value: string) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setApplied(null);
  };

  return (
    <div className="modal-backdrop" onMouseDown={busy ? undefined : onClose}>
      <div className="modal session-modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <ModalHead
          icon={<SlidersIcon />}
          title={
            <>
              {t("session.title")}
              <span className="driver-badge">{ENGINES[profile.driver].badge}</span>
            </>
          }
          subtitle={profile.name}
        />
        <p className="modal-hint">
          {t("session.hint")}
        </p>

        <div className="session-body">
          {params.length > 0 && (
            <div className="session-section">
              <div className="session-section-title">{t("nb.params")}</div>
              <div className="session-params">
                {params.map((k) => {
                  const val = draft[k.key] ?? "";
                  const changed = val !== (current[k.key] ?? "");
                  return (
                    <label key={k.key} className={`sk-row ${changed ? "changed" : ""}`}>
                      <span className="sk-label">
                        {tx(k.label)}
                        {k.unit && <span className="sk-unit"> ({k.unit})</span>}
                      </span>
                      <span className="sk-control">
                        {k.kind === "enum" && !isFreeText(k) ? (
                          <select
                            disabled={busy}
                            value={val}
                            onChange={(e) => set(k.key, e.target.value)}
                          >
                            {k.options!.map((o) => (
                              <option key={o} value={o}>
                                {o}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type={k.kind === "int" ? "number" : "text"}
                            disabled={busy}
                            value={val}
                            onChange={(e) => set(k.key, e.target.value)}
                          />
                        )}
                      </span>
                      {k.help && <span className="sk-help">{t(k.help)}</span>}
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {flags.length > 0 && (
            <div className="session-section">
              <div className="session-section-title">Flags</div>
              <div className="session-flags">
                {flags.map((k) => {
                  const val = draft[k.key] ?? "";
                  const changed = val !== (current[k.key] ?? "");
                  const on = val === "on";
                  return (
                    <button
                      key={k.key}
                      type="button"
                      role="switch"
                      aria-checked={on}
                      title={k.help && t(k.help)}
                      className={`sk-flag ${on ? "on" : ""} ${changed ? "changed" : ""}`}
                      disabled={busy}
                      onClick={() => set(k.key, on ? "off" : "on")}
                    >
                      <span className="switch-track">
                        <span className="switch-knob" />
                      </span>
                      <span className="sk-flag-label">{tx(k.label)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {error && <div className="test-fail">{error}</div>}
        {applied !== null && !dirty && (
          <div className="test-ok">✓ {tn("session.applied", applied)}</div>
        )}

        <div className="modal-actions">
          <button onClick={onClose} disabled={busy}>
            {t("common.close")}
          </button>
          <button onClick={() => void load()} disabled={busy} title={t("session.reloadHint")}>
            {t("session.reload")}
          </button>
          <button className="primary" disabled={busy || !dirty} onClick={() => void apply()}>
            {t("grid.apply")}{dirty ? ` (${stmts.length})` : ""}
          </button>
        </div>
      </div>
    </div>
  );
}
