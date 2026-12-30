import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { execute } from "../api";
import { recordAction } from "../hastore";
import { hbaDiff, hbaErrors, hbaFromFile, hbaLines, hbaRuleKey, hbaWarnings } from "../pghba";
import type { ConnectionProfile } from "../types";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";

interface Props {
  profile: ConnectionProfile;
  sessionId: string;
  /** Endereço da API do Patroni e nome do cluster. */
  url: string;
  scope: string;
  onClose: () => void;
}

type Source = { kind: "patroni" | "file" } | { kind: "none"; reason: string };
type Phase =
  | { kind: "edit" }
  | { kind: "applying" }
  | { kind: "verifying" }
  | { kind: "done"; errors: string[] }
  | { kind: "notApplied" | "unverified" }
  | { kind: "failed"; message: string };

const READ_FILE = "SELECT pg_read_file(current_setting('hba_file'))";
const FILE_ERRORS = "SELECT line_number, error FROM pg_hba_file_rules WHERE error IS NOT NULL ORDER BY line_number";

/**
 * Editor do pg_hba de um cluster Patroni: lê as linhas atuais (da configuração do Patroni
 * ou, se ele ainda não gerencia, do arquivo deste nó), valida e mostra a diferença, exige
 * digitar o nome do cluster e grava via `PATCH /config`. Depois confere no arquivo deste nó.
 */
export function PgHbaDialog({ profile, sessionId, url, scope, onClose }: Props) {
  const [loading, setLoading] = useState(true);
  const [source, setSource] = useState<Source>({ kind: "patroni" });
  const [before, setBefore] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [fileErrors, setFileErrors] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "edit" });

  const firstValue = async (sql: string) => (await execute(sessionId, sql, 5)).result_sets[0]?.rows[0]?.[0] ?? null;
  const readErrors = async () => {
    const rs = (await execute(sessionId, FILE_ERRORS, 100)).result_sets[0];
    return (rs?.rows ?? []).map((r) => t("hba.line", { n: r[0] ?? "?", text: r[1] ?? "" }));
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let lines: string[] | null = null;
      let src: Source = { kind: "patroni" };
      try {
        const cfg = (await invoke("patroni_config", { url })) as { postgresql?: { pg_hba?: unknown } } | null;
        const hba = cfg?.postgresql?.pg_hba;
        if (Array.isArray(hba) && hba.length > 0) lines = hba.map(String);
      } catch {
        // sem /config: tenta o arquivo
      }
      if (!lines) {
        try {
          lines = hbaFromFile((await firstValue(READ_FILE)) ?? "");
          src = { kind: "file" };
        } catch (e) {
          lines = [];
          src = { kind: "none", reason: String(e) };
        }
      }
      const errs = await readErrors().catch(() => []);
      if (cancelled) return;
      setBefore(lines);
      setText(lines.join("\n"));
      setSource(src);
      setFileErrors(errs);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, sessionId]);

  const after = useMemo(() => hbaLines(text), [text]);
  const errors = useMemo(() => hbaErrors(text), [text]);
  const warnings = useMemo(() => hbaWarnings(after, profile.user ?? ""), [after, profile.user]);
  const diff = useMemo(() => hbaDiff(before, after), [before, after]);
  const changed = diff.some((d) => d.op !== "=") || (source.kind === "file" && after.length > 0);
  const editing = phase.kind === "edit";
  const ready = editing && !loading && changed && errors.length === 0 && after.length > 0 && typed.trim() === scope && !profile.readOnly;

  const apply = async () => {
    setPhase({ kind: "applying" });
    try {
      await invoke<string>("patroni_action", { url, action: "set_hba", leader: null, candidate: null, lines: after });
    } catch (e) {
      recordAction(profile, `${t("hba.title", { scope })}: ${String(e)}`, false);
      setPhase({ kind: "failed", message: String(e) });
      return;
    }
    recordAction(profile, t("hba.title", { scope }), true);
    setPhase({ kind: "verifying" });
    // O Patroni aplica no próximo ciclo (loop_wait, 10 s por padrão): confere o arquivo deste nó.
    const want = hbaRuleKey(after).join("\n");
    const deadline = Date.now() + 30_000;
    for (;;) {
      let content: string | null;
      try {
        content = await firstValue(READ_FILE);
      } catch {
        setPhase({ kind: "unverified" });
        return;
      }
      if (hbaRuleKey(hbaLines(content ?? "")).join("\n") === want) {
        setPhase({ kind: "done", errors: await readErrors().catch(() => []) });
        return;
      }
      if (Date.now() >= deadline) {
        setPhase({ kind: "notApplied" });
        return;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  };

  const busy = phase.kind === "applying" || phase.kind === "verifying";

  return (
    <div className="modal-backdrop" onMouseDown={busy ? undefined : onClose}>
      <div className="modal ha-action ha-hba" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label={t("hba.title", { scope })}>
        <h2>{t("hba.title", { scope })}</h2>
        <p className="modal-hint">{t("hba.summary")}</p>

        {loading ? (
          <div className="dim">{t("hba.loading")}</div>
        ) : (
          <>
            <div className="dim field-hint">
              {source.kind === "none" ? t("hba.sourceNone", { reason: source.reason }) : t(source.kind === "file" ? "hba.sourceFile" : "hba.sourcePatroni")}
            </div>
            {fileErrors.length > 0 && (
              <ul className="topo-alerts">
                <li>{t("hba.fileErrors")}</li>
                {fileErrors.map((e, i) => <li key={i}>{e}</li>)}
              </ul>
            )}
            <textarea
              className="ha-hba-editor"
              value={text}
              onChange={(e) => setText(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              disabled={!editing}
              rows={Math.min(18, Math.max(8, text.split("\n").length + 1))}
              aria-label={t("hba.title", { scope })}
            />
            {errors.length > 0 && (
              <ul className="ha-hba-errors">
                {errors.map((e) => <li key={e.line} className="license-error">{t("hba.line", { n: e.line, text: e.text })}</li>)}
              </ul>
            )}
            {warnings.length > 0 && (
              <ul className="topo-alerts">
                {warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            )}
            <div className="ha-field">
              <span>{t("hba.changes")}</span>
              {changed ? (
                <pre className="ha-sql ha-hba-diff">
                  {diff.map((d, i) => (
                    <div key={i} className={d.op === "+" ? "add" : d.op === "-" ? "del" : "same"}>
                      {d.op === "=" ? "  " : `${d.op} `}
                      {d.text}
                    </div>
                  ))}
                </pre>
              ) : (
                <span className="dim">{t("hba.noChanges")}</span>
              )}
            </div>
          </>
        )}

        {profile.readOnly && <div className="license-error">{t("ha.act.readOnly")}</div>}
        {phase.kind === "verifying" && <div className="dim">{t("hba.verifying")}</div>}
        {phase.kind === "done" && phase.errors.length === 0 && <div className="license-state ok">{t("hba.done")}</div>}
        {phase.kind === "done" && phase.errors.length > 0 && (
          <ul className="topo-alerts">
            <li>{t("hba.doneErrors")}</li>
            {phase.errors.map((e, i) => <li key={i}>{e}</li>)}
          </ul>
        )}
        {phase.kind === "notApplied" && <div className="license-error">{t("hba.notApplied")}</div>}
        {phase.kind === "unverified" && <div className="dim">{t("hba.unverified")}</div>}
        {phase.kind === "failed" && <div className="license-error">{phase.message}</div>}

        {editing && !loading && (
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
