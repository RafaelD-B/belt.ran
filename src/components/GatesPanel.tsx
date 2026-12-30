import { useState } from "react";
import { keychainGet, testConnection, type TestResult } from "../api";
import { explainConnError } from "../dberror";
import { ENGINES, ISO_PADRAO, fieldSpecFor } from "../engines";
import {
  blankGate,
  effectiveGateAccess,
  effectiveWrites,
  gateAsProfile,
  gateSecretKey,
  GRANT_PRESETS,
  gateWritesOptions,
  isExpired,
  parseClients,
  parseNameList,
  parseCellCap,
  OBJECT_LIST_ENGINES,
  parseLimit,
  remainingParts,
  validateGate,
  type Gate,
  DB_CHOICE_ENGINES,
  parseDatabases,
} from "../gates";
import { useGates } from "../hooks/useGates";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";
import { AGENT_TIMEOUT_DEFAULT, AGENT_TIMEOUT_MAX, normalizeAgentTimeout, parseMaskColumns } from "../agentaudit";
import { AgentIcon, EngineIcon } from "./Icons";
import { CardPicker, EnginePicker, Field, Hint, ModalHead, Section, Segmented } from "./ui/Form";
import type { DriverKind, TlsMode } from "../types";

/** «42 min», «3 h 10 min», «2 d». */
export function whenText(ms: number): string {
  const r = remainingParts(ms);
  return t(r.key, { n: r.n, m: r.m });
}

/**
 * Seção «Agentes → Gates»: o que o agente enxerga, separado das conexões do dev.
 * Cada Gate tem credencial própria (Keychain) e a política do agente.
 */
export function GatesPanel() {
  const { gates, loaded, error, tampered, trust, save, remove } = useGates();
  const [editing, setEditing] = useState<Gate | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [opError, setOpError] = useState<string | null>(null);

  const doRemove = async (g: Gate) => {
    setConfirmDel(null);
    try {
      await remove(g.id);
      setOpError(null);
    } catch (e) {
      setOpError(t("gates.saveFailed", { err: String(e) }));
    }
  };

  return (
    <div className="gates-panel">
      <div className="gates-head">
        <p className="agent-hint dim-text">{t("gates.intro")}</p>
        <button
          className="primary"
          disabled={!loaded}
          onClick={() => {
            setEditing(blankGate());
            setIsNew(true);
          }}
        >
          {t("gates.new")}
        </button>
      </div>
      {error && <div className="test-fail">{t("gates.loadFailed", { err: error })}</div>}
      {tampered && (
        <div className="test-fail" role="alert">
          <p>{t("gates.tampered")}</p>
          <button onClick={() => void trust().catch((e) => setOpError(String(e)))}>{t("gates.trustFile")}</button>
        </div>
      )}
      {opError && <div className="test-fail">{opError}</div>}
      {loaded && gates.length === 0 && <p className="dim-text">{t("gates.empty")}</p>}
      <ul className="gates-list">
        {gates.map((g) => (
          <li key={g.id} className="gate-row">
            <EngineIcon driver={g.driver} />
            <div className="gate-main">
              <strong>{g.name}</strong>
              <span className="dim-text">
                {g.environment && g.environment !== "dev" ? ` · ${t(`conn.env.${g.environment}`)}` : ""} · {effectiveGateAccess(g).enabled ? t(`gates.access.${effectiveGateAccess(g).writes}`) : t(g.enabled === false ? "gates.off" : "teams.gates.off")}
              </span>
              {g.databases?.length ? <div className="dim-text">{t("gates.databasesChip", { list: g.databases.join(", ") })}</div> : null}
              {g.description && <div className="dim-text">{g.description}</div>}
              {g.inheritedCredential && <div className="dim-text">{t("gates.inherited")}</div>}
            </div>
            <button
              onClick={() => {
                setEditing(g);
                setIsNew(false);
              }}
            >
              {t("gates.edit")}
            </button>
            {confirmDel === g.id ? (
              <>
                <span className="dim-text">{t("gates.deleteConfirm", { name: g.name })}</span>
                <button className="danger" onClick={() => void doRemove(g)}>
                  {t("gates.delete")}
                </button>
                <button onClick={() => setConfirmDel(null)}>{t("gates.cancel")}</button>
              </>
            ) : (
              <button onClick={() => setConfirmDel(g.id)}>{t("gates.delete")}</button>
            )}
          </li>
        ))}
      </ul>
      {editing && (
        <GateForm
          initial={editing}
          isNew={isNew}
          others={gates}
          onClose={() => setEditing(null)}
          onSave={async (g, pw) => {
            await save(g, pw);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

export interface FormProps {
  initial: Gate;
  isNew: boolean;
  others: Gate[];
  onClose: () => void;
  onSave: (g: Gate, password: string) => Promise<void>;
}

export function GateForm({ initial, isNew, others, onClose, onSave }: FormProps) {
  const [g, setG] = useState<Gate>(initial);
  const [password, setPassword] = useState("");
  const [maskCols, setMaskCols] = useState((initial.maskColumns ?? []).join(", "));
  const [dbText, setDbText] = useState((initial.databases ?? []).join(", "));
  const [timeout, setTimeoutText] = useState(initial.timeoutSecs !== undefined ? String(initial.timeoutSecs) : "");
  const [expiry, setExpiry] = useState<string>(initial.expiresAt !== undefined ? "keep" : "none");
  const [maxCalls, setMaxCalls] = useState(initial.maxQueriesPerHour !== undefined ? String(initial.maxQueriesPerHour) : "");
  const [clientsText, setClientsText] = useState((initial.clients ?? []).join(", "));
  const [maxRows, setMaxRows] = useState(initial.maxRowsPerHour !== undefined ? String(initial.maxRowsPerHour) : "");
  const [allowText, setAllowText] = useState((initial.allowObjects ?? []).join(", "));
  const [decoyText, setDecoyText] = useState((initial.decoys ?? []).join(", "));
  const [cellCap, setCellCap] = useState(initial.maxCellChars !== undefined ? String(initial.maxCellChars) : "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [testInfo, setTestInfo] = useState<TestResult | null>(null);
  const [testErr, setTestErr] = useState<string | null>(null);

  const spec = fieldSpecFor(g.driver);
  const patch = (p: Partial<Gate>) => {
    setG((cur) => ({ ...cur, ...p }));
    setTestInfo(null);
    setTestErr(null);
  };
  const setExtra = (key: string, value: string) => {
    const opts = { ...(g.options ?? {}) };
    if (key === "isolation" && value === ISO_PADRAO) delete opts[key];
    else opts[key] = value;
    patch({ options: opts });
  };
  const pickDriver = (d: DriverKind) => patch({ driver: d, port: ENGINES[d].defaultPort || g.port, options: {} });
  const writesOpts = gateWritesOptions(g.environment);
  const finalGate = (): Gate => ({
    ...g,
    writes: effectiveWrites(g),
    databases: DB_CHOICE_ENGINES.includes(g.driver) ? parseDatabases(dbText) : undefined,
    maskColumns: parseMaskColumns(maskCols),
    timeoutSecs: normalizeAgentTimeout(timeout),
    expiresAt:
      expiry === "keep" ? g.expiresAt : expiry === "none" ? undefined : Date.now() + (GRANT_PRESETS.find((p) => p.id === expiry)?.ms ?? 0),
    maxQueriesPerHour: parseLimit(maxCalls),
    maxRowsPerHour: parseLimit(maxRows),
    clients: parseClients(clientsText),
    allowObjects: OBJECT_LIST_ENGINES.includes(g.driver) ? parseNameList(allowText) : undefined,
    decoys: OBJECT_LIST_ENGINES.includes(g.driver) ? parseNameList(decoyText) : undefined,
    maxCellChars: parseCellCap(cellCap),
    maskAuto: g.maskAuto === false ? false : undefined,
    // Gravou uma senha própria: deixa de ser a herdada do perfil do dev.
    inheritedCredential: password ? undefined : g.inheritedCredential,
  });
  const invalid = validateGate(g, others);

  const test = async () => {
    setBusy(true);
    setTestInfo(null);
    setTestErr(null);
    try {
      // Sem senha digitada, testa com a que o Gate já guarda no Keychain.
      let pw = password;
      if (!pw && !isNew) pw = await keychainGet(gateSecretKey(g.id)).catch(() => "");
      setTestInfo(await testConnection(gateAsProfile(g, pw)));
    } catch (e) {
      setTestErr(explainConnError(String(e)).title);
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await onSave(finalGate(), password);
    } catch (e) {
      setErr(t("gates.saveFailed", { err: String(e) }));
      setBusy(false);
    }
  };

  const effWrites = effectiveWrites(g);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal conn-modal gate-form" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <ModalHead icon={<AgentIcon size={26} />} title={t(isNew ? "gates.new" : "gates.edit")} subtitle={t("gates.form.sub")} />

        {/* -------- Identificação -------- */}
        <Section>{t("conn.modal.identity")}</Section>
        <label>
          {t("gates.name")}
          <input value={g.name} placeholder={t("gates.namePlaceholder")} autoFocus={isNew} onChange={(e) => patch({ name: e.target.value })} />
        </label>
        <label>
          {t("conn.modal.agentDescription")}
          <textarea rows={2} value={g.description ?? ""} placeholder={t("conn.modal.agentDescriptionPlaceholder")} onChange={(e) => patch({ description: e.target.value })} />
        </label>
        <Field label={t("conn.modal.environment")}>
          <Segmented
            label={t("conn.modal.environment")}
            value={g.environment ?? "dev"}
            onChange={(env) => patch({ environment: env, writes: effectiveWrites({ writes: g.writes, environment: env }) })}
            options={[
              { value: "dev", label: t("conn.env.dev"), tone: "ok" },
              { value: "staging", label: t("conn.env.staging"), tone: "warn" },
              { value: "production", label: t("conn.env.production"), tone: "danger" },
            ]}
          />
        </Field>

        {/* -------- O que o agente pode fazer -------- */}
        <Section>{t("gates.form.can")}</Section>
        <CardPicker
          label={t("conn.modal.agentWrites")}
          value={effWrites}
          onChange={(w) => patch({ writes: w })}
          options={(["block", "approve", "allow"] as const).map((w) => ({
            value: w,
            label: t(`gates.access.${w}`),
            hint: t(`gates.policy.${w}`),
            tone: w === "block" ? ("ok" as const) : w === "approve" ? ("warn" as const) : ("danger" as const),
            disabled: !writesOpts.includes(w),
            title: !writesOpts.includes(w) ? t("gates.policy.prodNoAllow") : undefined,
          }))}
        />

        {/* -------- Servidor (engine) -------- */}
        <Section>{t("conn.modal.server")}</Section>
        <EnginePicker value={g.driver} onPick={pickDriver} locked={!isNew} lockedHint={t("gates.engineLocked")} />

        {/* -------- Conexão -------- */}
        <Section>{t("conn.modal.connection")}</Section>
        {g.driver === "sqlite" ? (
          <label>
            {t(spec.databaseLabel)}
            <input value={g.database ?? ""} onChange={(e) => patch({ database: e.target.value })} />
          </label>
        ) : (
          <>
            {spec.showHost && (
              <div className="field-row">
                <label style={{ flex: 3 }}>
                  {t(spec.hostLabel)}
                  <input value={g.host} placeholder={spec.hostPlaceholder} onChange={(e) => patch({ host: e.target.value })} />
                </label>
                <label style={{ flex: 1 }}>
                  {t("conn.modal.port")}
                  <input type="number" value={g.port} onChange={(e) => patch({ port: Number(e.target.value) })} />
                </label>
              </div>
            )}
            {spec.showUserPass && (
              <>
                <div className="field-row">
                  <label style={{ flex: 1 }}>
                    {t(spec.userLabel)}
                    <input value={g.user} onChange={(e) => patch({ user: e.target.value })} />
                  </label>
                  <label style={{ flex: 1 }}>
                    {t("gates.password")}
                    <input
                      type="password"
                      value={password}
                      placeholder={isNew ? "" : t("gates.passwordUnchanged")}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setTestInfo(null);
                        setTestErr(null);
                      }}
                    />
                  </label>
                </div>
                <Hint>{t("gates.userHint")}</Hint>
              </>
            )}
            {spec.showDatabase && (
              <label>
                {t(spec.databaseLabel)}
                <input value={g.database ?? ""} placeholder={spec.databasePlaceholder} onChange={(e) => patch({ database: e.target.value })} />
              </label>
            )}
            {spec.showDatabase && DB_CHOICE_ENGINES.includes(g.driver) && (
              <label>
                {t("gates.form.databases")}
                <input
                  value={dbText}
                  placeholder={t("gates.form.databasesPlaceholder")}
                  spellCheck={false}
                  onChange={(e) => setDbText(e.target.value)}
                />
                <span className="field-hint">{t("gates.form.databasesHint")}</span>
              </label>
            )}
            {spec.showTls && (
              <label>
                TLS
                <select value={g.tls} onChange={(e) => patch({ tls: e.target.value as TlsMode })}>
                  <option value="disable">disable</option>
                  <option value="require">require</option>
                  <option value="verifyfull">verify-full</option>
                </select>
              </label>
            )}
            {spec.extras
              .filter((f) => !f.when || f.when(g.options ?? {}))
              .map((f) => (
                <label key={f.key}>
                  {t(f.label)}
                  {f.kind === "select" ? (
                    <select value={g.options?.[f.key] ?? f.options?.[0] ?? ""} onChange={(e) => setExtra(f.key, e.target.value)}>
                      {f.options!.map((o) => (
                        <option key={o} value={o}>
                          {o === ISO_PADRAO ? t("conn.isolation.serverDefault") : o}
                        </option>
                      ))}
                    </select>
                  ) : f.kind === "textarea" ? (
                    <textarea rows={3} spellCheck={false} value={g.options?.[f.key] ?? ""} placeholder={f.placeholder} onChange={(e) => setExtra(f.key, e.target.value)} />
                  ) : (
                    <input
                      type={f.kind === "password" ? "password" : "text"}
                      value={g.options?.[f.key] ?? ""}
                      placeholder={f.placeholder}
                      onChange={(e) => setExtra(f.key, e.target.value)}
                    />
                  )}
                </label>
              ))}
          </>
        )}

        {/* -------- O que mais o agente pode -------- */}
        <Section>{t("gates.form.more")}</Section>
        <div className="field-row">
          <label className="agent-timeout" style={{ flex: 1 }}>
            {t("conn.modal.agentTimeout")}
            <input type="number" min={1} max={AGENT_TIMEOUT_MAX} value={timeout} placeholder={String(AGENT_TIMEOUT_DEFAULT)} onChange={(e) => setTimeoutText(e.target.value)} />
          </label>
        </div>
        <label className="inline-check">
          <input type="checkbox" checked={g.runbookOnly === true} onChange={(e) => patch({ runbookOnly: e.target.checked })} />
          {t("conn.modal.agentRunbookOnly")}
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={g.maskAuto !== false} onChange={(e) => patch({ maskAuto: e.target.checked })} />
          {t("conn.modal.agentMaskAuto")}
        </label>
        <label>
          {t("conn.modal.agentMaskColumns")}
          <input value={maskCols} placeholder={t("conn.modal.agentMaskColumnsPlaceholder")} spellCheck={false} onChange={(e) => setMaskCols(e.target.value)} />
        </label>

        {/* -------- Proteção contra instruções injetadas nos dados -------- */}
        <Section>{t("gates.shield.title")}</Section>
        <Hint>{t("gates.shield.intro")}</Hint>
        <label>
          {t("gates.shield.injection")}
          <select value={g.injection ?? "flag"} onChange={(e) => patch({ injection: e.target.value as Gate["injection"] })}>
            <option value="flag">{t("gates.shield.injection.flag")}</option>
            <option value="redact">{t("gates.shield.injection.redact")}</option>
            <option value="off">{t("gates.shield.injection.off")}</option>
          </select>
        </label>
        <label>
          {t("gates.shield.cellCap")}
          <input type="number" min={0} value={cellCap} placeholder="2000" onChange={(e) => setCellCap(e.target.value)} />
          <span className="ui-hint">{t("gates.shield.cellCap.hint")}</span>
        </label>
        <label>
          {t("gates.shield.reads")}
          <select value={g.reads ?? "free"} onChange={(e) => patch({ reads: e.target.value === "approve" ? "approve" : undefined })}>
            <option value="free">{t("gates.shield.reads.free")}</option>
            <option value="approve">{t("gates.shield.reads.approve")}</option>
          </select>
          <span className="ui-hint">{t("gates.shield.reads.hint")}</span>
        </label>
        {OBJECT_LIST_ENGINES.includes(g.driver) && (
          <>
            <label>
              {t("gates.shield.allow")}
              <input value={allowText} placeholder={t("gates.shield.allow.placeholder")} spellCheck={false} onChange={(e) => setAllowText(e.target.value)} />
              <span className="ui-hint">{t("gates.shield.allow.hint")}</span>
            </label>
            <label>
              {t("gates.shield.decoys")}
              <input value={decoyText} placeholder={t("gates.shield.decoys.placeholder")} spellCheck={false} onChange={(e) => setDecoyText(e.target.value)} />
              <span className="ui-hint">{t("gates.shield.decoys.hint")}</span>
            </label>
          </>
        )}

        {/* -------- Prazo, limites e quem usa -------- */}
        <Section>{t("gates.limits.title")}</Section>
        <label>
          {t("gates.expiry")}
          <select value={expiry} onChange={(e) => setExpiry(e.target.value)}>
            {initial.expiresAt !== undefined && (
              <option value="keep">
                {isExpired(initial, Date.now())
                  ? t("gates.expired")
                  : t("gates.expiry.keep", { when: whenText(initial.expiresAt - Date.now()) })}
              </option>
            )}
            <option value="none">{t("gates.expiry.none")}</option>
            {GRANT_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {t(`gates.expiry.${p.id}` as const)}
              </option>
            ))}
          </select>
        </label>
        <div className="field-row">
          <label style={{ flex: 1 }}>
            {t("gates.limits.calls")}
            <input type="number" min={1} value={maxCalls} placeholder={t("gates.limits.none")} onChange={(e) => setMaxCalls(e.target.value)} />
          </label>
          <label style={{ flex: 1 }}>
            {t("gates.limits.rows")}
            <input type="number" min={1} value={maxRows} placeholder={t("gates.limits.none")} onChange={(e) => setMaxRows(e.target.value)} />
          </label>
        </div>
        <Hint>{t("gates.limits.hint")}</Hint>
        <label>
          {t("gates.clients")}
          <input value={clientsText} placeholder={t("gates.clients.placeholder")} spellCheck={false} onChange={(e) => setClientsText(e.target.value)} />
          <span className="ui-hint">{t("gates.clients.hint")}</span>
        </label>

        {testInfo && <div className="test-ok">{t("conn.modal.testOk", { ms: testInfo.elapsed_ms })}</div>}
        {testErr && <div className="test-fail">{testErr}</div>}
        {invalid && <Hint warn>{t(invalid)}</Hint>}
        {err && <div className="test-fail">{err}</div>}

        <div className="modal-actions">
          <button onClick={() => void test()} disabled={busy || invalid !== null}>
            {t(busy ? "conn.modal.testing" : "conn.modal.test")}
          </button>
          <div style={{ flex: 1 }} />
          <button onClick={onClose}>{t("gates.cancel")}</button>
          <button className="primary" disabled={busy || invalid !== null} onClick={() => void submit()}>
            {t(busy ? "gates.saving" : "gates.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
