import { useEffect, useRef, useState } from "react";
import { explainConnError } from "../dberror";
import { ENGINES } from "../engines";
import {
  applyRoleGate,
  discardRoleGate,
  maskPlan,
  planFor,
  prepareRoleGate,
  supportsRoleGate,
  withMainDatabase,
  RoleGateError,
  type Created,
  type Prepared,
  type RoleIO,
} from "../gaterole";
import { GATE_TEMPLATES, templatePatch, templateWrites, type GateTemplateId } from "../gatetemplates";
import { gateWritesOptions, type Gate, type GateWrites } from "../gates";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";
import { realRoleIO } from "../roleio";
import { EngineIcon } from "./Icons";
import { CardPicker, Field } from "./ui/Form";
import type { ConnectionProfile } from "../types";

interface Props {
  profiles: ConnectionProfile[];
  /** Conexão pré-selecionada (vinda do menu da conexão). */
  initialProfileId?: string;
  save: (g: Gate, password: string) => Promise<void>;
  onClose: () => void;
}

/** Mensagem legível de um erro do assistente. */
function describe(e: unknown): string {
  if (e instanceof RoleGateError) {
    switch (e.code) {
      case "readOnlyConn": return t("gates.wizard.err.readOnly");
      case "noDatabase": return t("gates.wizard.err.noDatabase");
      case "keychain": return t("gates.wizard.err.keychain");
      case "step": return t("gates.wizard.err.step", { detail: e.message }) + (e.cleanedUp ? ` ${t("gates.wizard.cleaned")}` : "");
    }
  }
  return explainConnError(String(e)).title;
}

/**
 * «Gate só-leitura a partir de uma conexão»: o belt.ran cria um usuário de banco com SELECT apenas
 * (a barreira real) e um Gate que o usa; a senha é gerada e vai direto ao Keychain. Mostra o SQL
 * antes de rodar e desfaz se algum passo falhar.
 */
export function GateWizard({ profiles, initialProfileId, save, onClose }: Props) {
  const eligible = profiles.filter((p) => supportsRoleGate(p.driver));
  const [profileId, setProfileId] = useState(
    eligible.find((p) => p.id === initialProfileId)?.id ?? eligible[0]?.id ?? "",
  );
  const profile = eligible.find((p) => p.id === profileId);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [stage, setStage] = useState<"form" | "review" | "done">("form");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prep, setPrep] = useState<Prepared | null>(null);
  const [writes, setWrites] = useState<GateWrites>("block");
  const [tpl, setTpl] = useState<GateTemplateId>("analyst");
  const [extras, setExtras] = useState<string[]>([]);
  const [done, setDone] = useState<Created | null>(null);
  const prepRef = useRef<Prepared | null>(null);
  prepRef.current = prep;

  const io: RoleIO = realRoleIO(save);

  // Fechar sem concluir (ou desmontar) libera a sessão aberta no passo de revisão.
  useEffect(
    () => () => {
      if (prepRef.current) void discardRoleGate(prepRef.current, io);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const gateName = name.trim() || (profile ? `${profile.name}-${t("gates.wizard.suffix")}` : "");

  const review = async () => {
    if (!profile) return;
    setBusy(true);
    setError(null);
    try {
      setPrep(await prepareRoleGate(profile, gateName, io));
      setExtras([]);
      setWrites(templateWrites(tpl, profile.environment));
      setStage("review");
    } catch (e) {
      setError(describe(e));
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    if (!prep) return;
    setBusy(true);
    setError(null);
    try {
      setDone(await applyRoleGate(prep, gateName, description, io, { extraDatabases: extras, writes, patch: templatePatch(tpl) }));
      setPrep(null); // a sessão já foi fechada pelo applyRoleGate
      setStage("done");
    } catch (e) {
      setPrep(null);
      setError(describe(e));
      setStage("form");
    } finally {
      setBusy(false);
    }
  };

  const back = async () => {
    if (prep) await discardRoleGate(prep, io);
    setPrep(null);
    setStage("form");
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal conn-modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{t("gates.wizard.title")}</h2>
        <p className="modal-hint">{t("gates.wizard.intro")}</p>

        {eligible.length === 0 ? (
          <p className="dim-text">{t("gates.wizard.noEngines")}</p>
        ) : stage === "form" ? (
          <>
            <Field label={t("gates.wizard.connection")}>
              <CardPicker
                columns={2}
                label={t("gates.wizard.pickConn")}
                value={profileId}
                onChange={setProfileId}
                options={eligible.map((p) => ({
                  value: p.id,
                  label: p.name,
                  icon: <EngineIcon driver={p.driver} />,
                  hint: `${p.host ? `${p.host}${p.port ? `:${p.port}` : ""}` : (p.database ?? ENGINES[p.driver].label)}${
                    p.environment && p.environment !== "dev" ? ` · ${t(`conn.env.${p.environment}`)}` : ""
                  }`,
                }))}
              />
            </Field>
            <Field label={t("gates.tpl.title")}>
              <CardPicker
                columns={2}
                label={t("gates.tpl.title")}
                value={tpl}
                onChange={setTpl}
                options={GATE_TEMPLATES.map((m) => ({ value: m.id, label: t(m.label), hint: t(m.hint), tone: m.tone }))}
              />
            </Field>
            <label>
              {t("gates.name")}
              <input
                value={name}
                placeholder={profile ? `${profile.name}-${t("gates.wizard.suffix")}` : ""}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              {t("conn.modal.agentDescription")}
              <textarea rows={2} value={description} placeholder={t("conn.modal.agentDescriptionPlaceholder")} onChange={(e) => setDescription(e.target.value)} />
            </label>
            {profile?.environment === "production" && <p className="modal-hint prod-warn">{t("gates.wizard.prodWarn")}</p>}
          </>
        ) : stage === "review" && prep ? (
          <>
            <Field label={t("conn.modal.agentWrites")}>
              <CardPicker
                label={t("conn.modal.agentWrites")}
                value={writes}
                onChange={setWrites}
                options={(["block", "approve", "allow"] as const).map((w) => ({
                  value: w,
                  label: t(`gates.access.${w}`),
                  hint: t(`gates.policy.${w}`),
                  tone: w === "block" ? ("ok" as const) : w === "approve" ? ("warn" as const) : ("danger" as const),
                  disabled: !gateWritesOptions(profile?.environment).includes(w),
                  title: !gateWritesOptions(profile?.environment).includes(w) ? t("gates.policy.prodNoAllow") : undefined,
                }))}
              />
            </Field>
            {writes !== "block" && <p className="modal-hint prod-warn">{t("gates.wizard.writableWarn")}</p>}
            {prep.databaseChoices && (
              <label>
                {t("gates.wizard.mainDatabase")}
                <select
                  value={prep.database}
                  onChange={(e) => {
                    setPrep(withMainDatabase(prep, e.target.value));
                    setExtras(extras.filter((x) => x !== e.target.value));
                  }}
                >
                  {prep.databaseChoices.map((d) => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
                <span className="field-hint">{t("gates.wizard.mainDatabaseHint")}</span>
              </label>
            )}
            {prep.available.length > 0 && (
              <Field label={t("gates.wizard.moreDatabases")}>
                <div className="chip-row">
                  {prep.available.map((d) => (
                    <label key={d} className="inline-check">
                      <input
                        type="checkbox"
                        checked={extras.includes(d)}
                        onChange={(e) => setExtras(e.target.checked ? [...extras, d] : extras.filter((x) => x !== d))}
                      />
                      {d}
                    </label>
                  ))}
                </div>
                <p className="field-hint">{t("gates.wizard.moreDatabasesHint")}</p>
              </Field>
            )}
            <p>{t("gates.wizard.sqlTitle", { name: profile?.name ?? "" })}</p>
            <pre className="gate-sql">{maskPlan(planFor(prep, { extraDatabases: extras, writable: writes !== "block" }), prep.password).join(";\n") + ";"}</pre>
            <p className="field-hint">{t("gates.wizard.passwordHint", { role: prep.role })}</p>
            {profile?.environment === "production" && <p className="modal-hint prod-warn">{t("gates.wizard.prodWarn")}</p>}
          </>
        ) : done ? (
          <>
            <div className="test-ok">{t("gates.wizard.done", { name: done.gate.name, role: done.gate.user })}</div>
            {done.verifyError === null ? (
              <div className="test-ok">{t("gates.wizard.verified", { role: done.gate.user, ms: done.verifyMs ?? 0 })}</div>
            ) : (
              <div className="test-fail">{t("gates.wizard.verifyFailed", { err: explainConnError(done.verifyError).title })}</div>
            )}
          </>
        ) : null}

        {error && <div className="test-fail">{error}</div>}

        <div className="modal-actions">
          <div style={{ flex: 1 }} />
          {stage === "done" ? (
            <button className="primary" onClick={onClose}>{t("common.close")}</button>
          ) : (
            <>
              <button onClick={stage === "review" ? () => void back() : onClose} disabled={busy}>
                {t(stage === "review" ? "gates.wizard.back" : "gates.cancel")}
              </button>
              {stage === "form" ? (
                <button className="primary" disabled={busy || !profile || !gateName} onClick={() => void review()}>
                  {t(busy ? "gates.wizard.preparing" : "gates.wizard.review")}
                </button>
              ) : (
                <button className="primary" disabled={busy} onClick={() => void create()}>
                  {t(busy ? "gates.wizard.running" : "gates.wizard.create")}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
