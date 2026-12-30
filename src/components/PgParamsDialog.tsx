import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { execute } from "../api";
import { recordAction } from "../hastore";
import {
  PG_SETTINGS_SQL,
  needsRestart,
  paramChanges,
  paramError,
  paramsFromConfig,
  paramsPatch,
  type ParamRow,
  type PgSetting,
} from "../pgparams";
import { rowsAsObjects } from "../topology";
import type { ConnectionProfile } from "../types";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";
import { CloseIcon } from "./Icons";

interface Props {
  profile: ConnectionProfile;
  sessionId: string;
  url: string;
  scope: string;
  onClose: () => void;
}

type Phase = { kind: "edit" } | { kind: "applying" } | { kind: "done"; restart: number } | { kind: "failed"; message: string };

/**
 * Parâmetros do PostgreSQL do cluster Patroni: os que estão na configuração dinâmica
 * (`postgresql.parameters`), com o valor em vigor neste nó e se a mudança pede reload
 * ou restart. Grava via `PATCH /config`; o Patroni aplica em todos os nós.
 */
export function PgParamsDialog({ profile, sessionId, url, scope, onClose }: Props) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [before, setBefore] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<ParamRow[]>([]);
  const [settings, setSettings] = useState<Map<string, PgSetting>>(new Map());
  const [typed, setTyped] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "edit" });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const cfg = (await invoke("patroni_config", { url })) as { postgresql?: { parameters?: unknown } } | null;
        const params = paramsFromConfig(cfg?.postgresql?.parameters);
        const rs = (await execute(sessionId, PG_SETTINGS_SQL, 2000).catch(() => null))?.result_sets[0] ?? null;
        if (cancelled) return;
        setSettings(new Map(rowsAsObjects<PgSetting>(rs).map((s) => [s.name.toLowerCase(), s])));
        setBefore(params);
        setRows(
          Object.keys(params)
            .sort()
            .map((name) => ({ name, value: params[name] })),
        );
      } catch (e) {
        if (!cancelled) setLoadError(String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url, sessionId]);

  const changes = useMemo(() => paramChanges(before, rows), [before, rows]);
  // Só valida o que muda: um parâmetro antigo do cluster que este nó não conhece não trava a edição dos outros.
  const errors = useMemo(() => {
    const changed = new Set(changes.filter((c) => c.after != null).map((c) => c.name));
    return rows.map((r) => (r.name.trim() && changed.has(r.name.trim()) ? paramError(r.name, r.value, settings) : null));
  }, [rows, changes, settings]);
  const restartCount = changes.filter((c) => needsRestart(settings.get(c.name.toLowerCase()))).length;
  const editing = phase.kind === "edit";
  const ready = editing && !loading && !loadError && changes.length > 0 && errors.every((e) => !e) && typed.trim() === scope && !profile.readOnly;

  const setRow = (i: number, patch: Partial<ParamRow>) => setRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const apply = async () => {
    setPhase({ kind: "applying" });
    try {
      await invoke<string>("patroni_action", { url, action: "set_params", leader: null, candidate: null, lines: null, params: paramsPatch(changes) });
      recordAction(profile, t("pgp.applied", { scope, n: changes.length }), true);
      setPhase({ kind: "done", restart: restartCount });
    } catch (e) {
      recordAction(profile, `${t("pgp.title", { scope })}: ${String(e)}`, false);
      setPhase({ kind: "failed", message: String(e) });
    }
  };

  const busy = phase.kind === "applying";
  const current = (name: string) => {
    const s = settings.get(name.trim().toLowerCase());
    return s ? `${s.setting ?? ""}${s.unit ? ` ${s.unit}` : ""}` : "—";
  };

  return (
    <div className="modal-backdrop" onMouseDown={busy ? undefined : onClose}>
      <div className="modal ha-action ha-params" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label={t("pgp.title", { scope })}>
        <h2>{t("pgp.title", { scope })}</h2>
        <p className="modal-hint">{t("pgp.summary")}</p>

        {loading && <div className="dim">{t("pgp.loading")}</div>}
        {loadError && <div className="license-error">{loadError}</div>}

        {!loading && !loadError && (
          <>
            <datalist id="pgp-names">
              {[...settings.values()].map((s) => (
                <option key={s.name} value={s.name} />
              ))}
            </datalist>
            <div className="grid-scroll">
              <table className="grid-table ha-params-table">
                <thead>
                  <tr>
                    <th>{t("pgp.col.name")}</th>
                    <th>{t("pgp.col.value")}</th>
                    <th>{t("pgp.col.node")}</th>
                    <th>{t("pgp.col.applies")}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const s = settings.get(r.name.trim().toLowerCase());
                    return (
                      <tr key={i} title={s?.short_desc ?? undefined}>
                        <td>
                          {r.name in before ? (
                            r.name
                          ) : (
                            <input
                              value={r.name}
                              list="pgp-names"
                              onChange={(e) => setRow(i, { name: e.target.value })}
                              spellCheck={false}
                              autoComplete="off"
                              disabled={!editing}
                              aria-label={t("pgp.col.name")}
                              placeholder={t("pgp.namePlaceholder")}
                            />
                          )}
                        </td>
                        <td>
                          <input
                            value={r.value}
                            onChange={(e) => setRow(i, { value: e.target.value })}
                            spellCheck={false}
                            autoComplete="off"
                            disabled={!editing}
                            aria-label={t("pgp.col.value")}
                          />
                          {errors[i] && <div className="license-error">{errors[i]}</div>}
                        </td>
                        <td className="dim">
                          {current(r.name)}
                          {s?.pending_restart === "true" && <span className="pgp-tag warn">{t("pgp.pending")}</span>}
                        </td>
                        <td>{s ? <span className={`pgp-tag${needsRestart(s) ? " warn" : ""}`}>{t(needsRestart(s) ? "pgp.restart" : "pgp.reload")}</span> : null}</td>
                        <td>
                          <button
                            className="nb-mini"
                            aria-label={t("pgp.remove", { name: r.name })}
                            title={t("pgp.remove", { name: r.name })}
                            onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}
                            disabled={!editing}
                          >
                            <CloseIcon />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {rows.length === 0 && <div className="dim">{t("pgp.empty")}</div>}
            <div>
              <button className="license-remove" onClick={() => setRows((prev) => [...prev, { name: "", value: "" }])} disabled={!editing}>
                {t("pgp.add")}
              </button>
            </div>

            <div className="ha-field">
              <span>{t("hba.changes")}</span>
              {changes.length === 0 ? (
                <span className="dim">{t("hba.noChanges")}</span>
              ) : (
                <ul className="ha-params-changes">
                  {changes.map((c) => (
                    <li key={c.name}>
                      <code>{c.name}</code>: {c.before ?? "—"} → {c.after ?? t("pgp.removed")}
                      {needsRestart(settings.get(c.name.toLowerCase())) && <span className="pgp-tag warn">{t("pgp.restart")}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {restartCount > 0 && editing && (
              <ul className="topo-alerts">
                <li>{t("pgp.warnRestart", { n: restartCount })}</li>
              </ul>
            )}
          </>
        )}

        {profile.readOnly && <div className="license-error">{t("ha.act.readOnly")}</div>}
        {phase.kind === "done" && (
          <div className="license-state ok">{t(phase.restart > 0 ? "pgp.doneRestart" : "pgp.done", { n: phase.restart })}</div>
        )}
        {phase.kind === "failed" && <div className="license-error">{phase.message}</div>}

        {editing && !loading && !loadError && (
          <label className="ha-field">
            <span>{t("ha.act.typeToConfirm", { word: scope })}</span>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} autoComplete="off" placeholder={scope} />
          </label>
        )}

        <div className="modal-actions">
          <button onClick={onClose} disabled={busy}>
            {t(editing ? "ha.act.cancel" : "common.close")}
          </button>
          {(editing || busy) && (
            <button className="danger" disabled={!ready} onClick={() => void apply()}>
              {busy ? t("hba.applying") : t("hba.apply")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
