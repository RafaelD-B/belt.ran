import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { testConnection, type TestResult } from "../api";
import { explainConnError } from "../dberror";
import { buildConnString, parseConnString, type ConnParts } from "../connstring";
import { EngineIcon } from "./Icons";
import { EnginePicker, Field, ModalHead, Section, Segmented } from "./ui/Form";
import type { ConnectionProfile, DriverKind, TlsMode } from "../types";
import { ENGINES, ISO_PADRAO, fieldSpecFor } from "../engines";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";

// Cores de identificação da conexão (mesma paleta do explorer).
const COLORS: Array<string | null> = [null, "#e05c5c", "#e0a05c", "#d6b820", "#57c9a5", "#4d9fff", "#c792ea"];

const specFor = fieldSpecFor;

interface Props {
  /** Perfil existente para editar; ausente = nova conexão. */
  initial?: ConnectionProfile;
  onSave: (profile: ConnectionProfile) => void;
  onClose: () => void;
}

export function ConnectionModal({ initial, onSave, onClose }: Props) {
  const [driver, setDriver] = useState<DriverKind>(initial?.driver ?? "postgres");
  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "localhost");
  const [port, setPort] = useState<number>(initial?.port ?? ENGINES.postgres.defaultPort);
  const [user, setUser] = useState(initial?.user ?? "");
  const [password, setPassword] = useState(initial?.password ?? "");
  const [database, setDatabase] = useState(initial?.database ?? "");
  const [folder, setFolder] = useState(initial?.folder ?? "");
  const [environment, setEnvironment] = useState<NonNullable<ConnectionProfile["environment"]>>(
    initial?.environment ?? "dev",
  );
  const [readOnly, setReadOnly] = useState(Boolean(initial?.readOnly));
  const [color, setColor] = useState<string | null>(initial?.color ?? null);
  const [options, setOptions] = useState<Record<string, string>>(initial?.options ?? {});
  const [tls, setTls] = useState<TlsMode>(initial?.tls ?? "disable");
  const [sshEnabled, setSshEnabled] = useState(Boolean(initial?.ssh));
  const [sshHost, setSshHost] = useState(initial?.ssh?.host ?? "");
  const [sshPort, setSshPort] = useState(initial?.ssh?.port ?? 22);
  const [sshUser, setSshUser] = useState(initial?.ssh?.user ?? "");
  const [testing, setTesting] = useState(false);
  const [testInfo, setTestInfo] = useState<TestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [testRaw, setTestRaw] = useState<string | null>(null);
  const [urlText, setUrlText] = useState("");
  const [urlFocused, setUrlFocused] = useState(false);
  const [copied, setCopied] = useState(false);

  const parts: ConnParts = { driver, host, port, user, password, database, tls, options };
  const derivedUrl = buildConnString(parts);
  const spec = specFor(driver);
  const setExtra = (key: string, value: string) => {
    setOptions((o) => {
      // ISO_PADRAO ("padrão do servidor") = não definir: remove a chave em vez de gravar lixo.
      if (key === "isolation" && value === ISO_PADRAO) {
        const { isolation: _drop, ...rest } = o;
        return rest;
      }
      return { ...o, [key]: value };
    });
    resetTest();
  };

  const applyParts = (p: ConnParts) => {
    if (p.driver) setDriver(p.driver);
    if (p.host !== undefined) setHost(p.host);
    if (p.port !== undefined) setPort(p.port);
    if (p.user !== undefined) setUser(p.user);
    if (p.password !== undefined) setPassword(p.password);
    if (p.database !== undefined) setDatabase(p.database);
    if (p.tls !== undefined) setTls(p.tls);
    if (p.options) setOptions((o) => ({ ...o, ...p.options }));
  };

  const pickDriver = (d: DriverKind) => {
    setDriver(d);
    setPort(ENGINES[d].defaultPort || port);
    resetTest();
  };
  const resetTest = () => {
    setTestInfo(null);
    setTestError(null);
    setTestRaw(null);
  };

  const buildProfile = (): ConnectionProfile => ({
    id: initial?.id ?? crypto.randomUUID(),
    name: name.trim() || `${user}@${host}`,
    driver,
    host: host.trim(),
    port,
    user,
    password,
    database: database.trim() || undefined,
    folder: folder.trim() || undefined,
    environment,
    readOnly,
    color,
    tls,
    ssh:
      sshEnabled && sshHost.trim() && sshUser.trim()
        ? { host: sshHost.trim(), port: sshPort, user: sshUser.trim() }
        : null,
    options: Object.keys(options).length ? options : undefined,
  });

  const handleTest = async () => {
    setTesting(true);
    resetTest();
    try {
      setTestInfo(await testConnection(buildProfile()));
    } catch (e) {
      setTestError(explainConnError(String(e)).title);
      setTestRaw(String(e));
    } finally {
      setTesting(false);
    }
  };

  const copyUrl = () => {
    void navigator.clipboard.writeText(derivedUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  // Engines sem host/usuário/banco (ex.: MCP) não têm a seção «Conexão» padrão:
  // os campos próprios do engine assumem esse título, sem um cabeçalho vazio.
  const hasStdFields = spec.showHost || spec.showUserPass || spec.showDatabase;

  const canSubmit =
    driver === "sqlite"
      ? database.trim().length > 0
      : driver === "mcp"
        ? // MCP não tem host/usuário: stdio exige comando, http exige URL.
          (options.mode ?? "stdio") === "http"
          ? (options.url ?? "").trim().length > 0
          : (options.command ?? "").trim().length > 0
        : driver === "kafka"
          ? host.trim().length > 0 // Kafka: SASL é opcional (plaintext)
          : Boolean(host && user);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal conn-modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <ModalHead icon={<EngineIcon driver={driver} />} title={t(initial ? "conn.modal.edit" : "conn.modal.new")} subtitle={t("conn.modal.sub")} />

        {/* -------- Servidor -------- */}
        <Section>{t("conn.modal.server")}</Section>
        <EnginePicker value={driver} onPick={pickDriver} />
        {/* Presets de wire-compatíveis: só fazem sentido para Postgres/MySQL. */}
        {(driver === "postgres" || driver === "mysql") && (
          <div className="preset-row">
            {t("conn.modal.compatible")}
            {(
              [
                { label: "MariaDB", driver: "mysql", port: 3306 },
                { label: "CockroachDB", driver: "postgres", port: 26257 },
                { label: "Redshift", driver: "postgres", port: 5439 },
                { label: "TimescaleDB", driver: "postgres", port: 5432 },
              ] as const
            ).map((p) => (
              <button
                key={p.label}
                type="button"
                className="preset-btn"
                onClick={() => {
                  setDriver(p.driver);
                  setPort(p.port);
                  resetTest();
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}

        {/* -------- URL (cola-e-preenche) -------- */}
        {/* MCP não é URL host:porta (é comando/args ou endpoint http), então esconde. */}
        {driver !== "sqlite" && driver !== "mcp" && (
          <label className="conn-url-label">
            {t("conn.modal.url")}
            <div className="conn-url-row">
              <input
                className="conn-url"
                value={urlFocused ? urlText : derivedUrl}
                placeholder={t("conn.modal.urlPlaceholder")}
                spellCheck={false}
                onFocus={() => {
                  setUrlFocused(true);
                  setUrlText(derivedUrl);
                }}
                onBlur={() => setUrlFocused(false)}
                onChange={(e) => {
                  setUrlText(e.target.value);
                  const p = parseConnString(e.target.value);
                  if (p) {
                    applyParts(p);
                    resetTest();
                  }
                }}
              />
              <button type="button" onClick={copyUrl} disabled={!derivedUrl} title={t("conn.modal.copyUrl")}>
                {t(copied ? "conn.modal.copied" : "conn.modal.copy")}
              </button>
            </div>
          </label>
        )}

        {/* -------- Identificação -------- */}
        <Section>{t("conn.modal.identity")}</Section>
        <div className="field-row">
          <label style={{ flex: 2 }}>
            {t("conn.modal.name")}
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("conn.modal.namePlaceholder")} />
          </label>
          <label style={{ flex: 1 }}>
            {t("conn.modal.folder")}
            <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={t("conn.modal.folderPlaceholder")} />
          </label>
        </div>
        <div className="field-row">
          <div style={{ flex: 1 }}>
            <Field label={t("conn.modal.environment")}>
              <Segmented
                label={t("conn.modal.environment")}
                value={environment}
                onChange={setEnvironment}
                options={[
                  { value: "dev", label: t("conn.env.dev"), tone: "ok" },
                  { value: "staging", label: t("conn.env.staging"), tone: "warn" },
                  { value: "production", label: t("conn.env.production"), tone: "danger" },
                ]}
              />
            </Field>
          </div>
          <label style={{ flex: 1 }}>
            {t("conn.modal.color")}
            <div className="color-swatches">
              {COLORS.map((c, i) => (
                <button
                  key={i}
                  type="button"
                  className={`swatch ${color === c ? "active" : ""} ${c === null ? "none" : ""}`}
                  style={c ? { background: c } : undefined}
                  title={c ?? t("conn.modal.noColor")}
                  onClick={() => setColor(c)}
                >
                  {c === null ? "∅" : ""}
                </button>
              ))}
            </div>
          </label>
        </div>
        <label className="inline-check">
          <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
          {t("conn.modal.readOnly")}
        </label>
        {environment === "production" && (
          <p className="modal-hint prod-warn">
            {t("conn.modal.prodWarn")}
          </p>
        )}

        {/* -------- Conexão / Autenticação -------- */}
        {driver === "sqlite" ? (
          <>
            <Section>{t("conn.modal.file")}</Section>
            <label>
              {t("conn.modal.dbFile")}
              <div className="field-row">
                <input
                  value={database}
                  onChange={(e) => setDatabase(e.target.value)}
                  placeholder="/path/to/database.db"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const p = await open({
                      multiple: false,
                      filters: [{ name: "SQLite", extensions: ["db", "sqlite", "sqlite3", "db3"] }],
                    });
                    if (typeof p === "string") setDatabase(p);
                  }}
                >
                  {t("conn.modal.browse")}
                </button>
              </div>
            </label>
          </>
        ) : (
          <>
            {hasStdFields && <Section>{t("conn.modal.connection")}</Section>}
            {spec.showHost && (
              <div className="field-row">
                <label style={{ flex: 3 }}>
                  {t(spec.hostLabel)}
                  <input
                    value={host}
                    placeholder={spec.hostPlaceholder}
                    onChange={(e) => { setHost(e.target.value); resetTest(); }}
                  />
                </label>
                <label style={{ flex: 1 }}>
                  {t("conn.modal.port")}
                  <input type="number" value={port} onChange={(e) => { setPort(Number(e.target.value)); resetTest(); }} />
                </label>
              </div>
            )}
            {spec.showUserPass && (
              <div className="field-row">
                <label style={{ flex: 1 }}>
                  {t(spec.userLabel)}
                  <input value={user} onChange={(e) => { setUser(e.target.value); resetTest(); }} />
                </label>
                <label style={{ flex: 1 }}>
                  {t(spec.passwordLabel)}
                  <input
                    type="password"
                    value={password}
                    placeholder={initial ? t("conn.modal.passwordUnchanged") : ""}
                    onChange={(e) => { setPassword(e.target.value); resetTest(); }}
                  />
                </label>
              </div>
            )}
            {spec.showDatabase && (
              <label>
                {t(spec.databaseLabel)}
                <input
                  value={database}
                  onChange={(e) => setDatabase(e.target.value)}
                  placeholder={driver === "postgres" ? "postgres" : spec.databasePlaceholder}
                />
              </label>
            )}

            {/* -------- Campos específicos do engine -------- */}
            {spec.extras.length > 0 && (
              <>
                <div className="conn-section-title">
                  {hasStdFields ? ENGINES[driver].label : t("conn.modal.connection")}
                </div>
                {spec.extras
                  .filter((f) => !f.when || f.when(options))
                  .map((f) =>
                  f.kind === "checkbox" ? (
                    <div key={f.key}>
                      <label className="inline-check">
                        <input
                          type="checkbox"
                          checked={options[f.key] === "true"}
                          onChange={(e) => setExtra(f.key, e.target.checked ? "true" : "")}
                        />
                        {t(f.label)}
                      </label>
                      {f.hint && <span className="field-hint">{t(f.hint)}</span>}
                    </div>
                  ) : (
                  <label key={f.key}>
                    {t(f.label)}
                    {f.kind === "select" ? (
                      <select value={options[f.key] ?? f.options?.[0] ?? ""} onChange={(e) => setExtra(f.key, e.target.value)}>
                        {f.options!.map((o) => (
                          <option key={o} value={o}>{o === ISO_PADRAO ? t("conn.isolation.serverDefault") : o}</option>
                        ))}
                      </select>
                    ) : f.kind === "textarea" ? (
                      <textarea
                        rows={3}
                        value={options[f.key] ?? ""}
                        placeholder={f.placeholder}
                        spellCheck={false}
                        onChange={(e) => setExtra(f.key, e.target.value)}
                      />
                    ) : (
                      <input
                        type={f.kind === "password" ? "password" : "text"}
                        value={options[f.key] ?? ""}
                        placeholder={f.placeholder}
                        onChange={(e) => setExtra(f.key, e.target.value)}
                      />
                    )}
                    {f.hint && <span className="field-hint">{t(f.hint)}</span>}
                  </label>
                  ),
                )}
              </>
            )}

            {/* -------- Avançado -------- */}
            {(spec.showTls || spec.showSsh) && <Section>{t("conn.modal.advanced")}</Section>}
            {spec.showTls && (
              <label>
                TLS
                <select value={tls} onChange={(e) => { setTls(e.target.value as TlsMode); resetTest(); }}>
                  <option value="disable">{t("conn.tls.disable")}</option>
                  <option value="require">{t("conn.tls.require")}</option>
                  <option value="verifyfull">{t("conn.tls.verifyFull")}</option>
                </select>
              </label>
            )}
            {spec.showSsh && (
              <label className="check-row">
                <input type="checkbox" checked={sshEnabled} onChange={(e) => setSshEnabled(e.target.checked)} />
                {t("conn.modal.sshTunnel")}
              </label>
            )}
            {spec.showSsh && sshEnabled && (
              <>
                <div className="field-row">
                  <label style={{ flex: 3 }}>
                    {t("conn.modal.sshHost")}
                    <input value={sshHost} onChange={(e) => setSshHost(e.target.value)} placeholder="bastion.example.com" />
                  </label>
                  <label style={{ flex: 1 }}>
                    {t("conn.modal.port")}
                    <input type="number" value={sshPort} onChange={(e) => setSshPort(Number(e.target.value))} />
                  </label>
                  <label style={{ flex: 2 }}>
                    {t("conn.modal.sshUser")}
                    <input value={sshUser} onChange={(e) => setSshUser(e.target.value)} />
                  </label>
                </div>
                <p className="modal-hint">
                  {t("conn.modal.sshHint")}
                </p>
              </>
            )}
          </>
        )}

        {/* -------- Resultado do teste -------- */}
        {testInfo && (
          <div className="test-ok">
            {t("conn.modal.testOk", { ms: testInfo.elapsed_ms })}
            {testInfo.server_version && <span className="test-detail">{testInfo.server_version.trim()}</span>}
          </div>
        )}
        {testError && (
          <div className="test-fail" title={testRaw ?? undefined}>
            {testError}
            {testRaw && testRaw !== testError && <span className="test-detail">{testRaw}</span>}
          </div>
        )}

        <div className="modal-actions">
          <button onClick={handleTest} disabled={testing || !canSubmit}>
            {t(testing ? "conn.modal.testing" : "conn.modal.test")}
          </button>
          <div style={{ flex: 1 }} />
          <button onClick={onClose}>{t("toolbar.cancel")}</button>
          <button className="primary" disabled={!canSubmit} onClick={() => onSave(buildProfile())}>
            {t("common.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
