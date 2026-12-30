import { useEffect, useState } from "react";
import { fmtDate, t } from "../i18n";
import { modalA11y } from "../modala11y";
import { ModalHead, Segmented } from "./ui/Form";
import { useTeam } from "../hooks/useTeam";
import { fromSharedGate, fromSharedProfile, inviteLink, type SharedGate, type SharedProfile } from "../teams";
import { effectiveGateAccess, gateWritesOptions, type Gate } from "../gates";
import type { ConnectionProfile } from "../types";

interface Props {
  /** Conexões locais (para compartilhar e para saber o que já foi adicionado). */
  profiles: ConnectionProfile[];
  /** Adiciona uma conexão local (a senha vai para o Keychain; nunca para o time). */
  onAddProfile: (p: ConnectionProfile) => void;
  /** Gates locais (o que o agente enxerga): para compartilhar e para sincronizar a política do time. */
  gates: Gate[];
  /** Adiciona um Gate local (a senha vai para o Keychain `gate:<id>`; nunca para o time). */
  onAddGate: (g: Gate, password: string) => Promise<void>;
  /** Atualiza um Gate local já existente (política do time mudou). */
  onUpdateGate: (g: Gate) => Promise<void>;
  onClose: () => void;
}

/** Ícone do Time: duas pessoas. */
function TeamIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3 19c.6-3.2 3-5 6-5s5.4 1.8 6 5" />
      <circle cx="17" cy="9" r="2.4" />
      <path d="M16 14.2c2.6-.3 4.5 1.2 5 4" />
    </svg>
  );
}

const mesmoServidor = (a: ConnectionProfile, s: SharedProfile) =>
  a.driver === s.driver && a.host === s.host && a.port === s.port && (a.database ?? "") === (s.database ?? "");

/** Time (protótipo): criar/entrar por código ou link, convidar, ver conexões
 *  compartilhadas (sem segredo) e adicionar com a SUA credencial. */
export function TeamModal({ profiles, onAddProfile, gates, onAddGate, onUpdateGate, onClose }: Props) {
  const team = useTeam();
  const { state, error } = team;
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [pick, setPick] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const [cred, setCred] = useState({ user: "", password: "" });
  const [addingGate, setAddingGate] = useState<string | null>(null);
  const [gatePick, setGatePick] = useState("");
  const isAdmin = state.role === "owner" || state.role === "admin";

  // A política do time é um TETO aplicado localmente: Gate vindo do time acompanha a política atual.
  useEffect(() => {
    for (const sg of state.sharedGates) {
      const local = gates.find((g) => g.teamGateId === sg.id);
      if (local && JSON.stringify(local.teamPolicy) !== JSON.stringify(sg.policy)) {
        void onUpdateGate({ ...local, teamPolicy: sg.policy });
      }
    }
  }, [state.sharedGates, gates, onUpdateGate]);

  const addSharedGate = async (s: SharedGate) => {
    if (!cred.user.trim()) return;
    await onAddGate(fromSharedGate(s, cred.user.trim(), crypto.randomUUID()), cred.password);
    setAddingGate(null);
    setCred({ user: "", password: "" });
  };

  const copy = async (c: string) => {
    try {
      await navigator.clipboard.writeText(inviteLink(c));
      setCopied(c);
    } catch {
      // sem permissão de área de transferência: o link continua visível para copiar à mão
    }
  };

  const addShared = (s: SharedProfile) => {
    if (!cred.user.trim()) return;
    onAddProfile(fromSharedProfile(s, { user: cred.user.trim(), password: cred.password }, crypto.randomUUID()));
    setAdding(null);
    setCred({ user: "", password: "" });
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal conn-modal team-modal"
        ref={modalA11y}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={t("teams.title")}
      >
        <ModalHead
          icon={<TeamIcon />}
          title={
            <>
              {state.team ? state.team.name : t("teams.title")}
              {state.role && <span className="team-role">{t(`teams.role.${state.role}` as const)}</span>}
            </>
          }
          subtitle={t("teams.secrets")}
        />

        {error && (
          <div className="team-error" role="alert">
            {t(error)}
          </div>
        )}

        {!state.team ? (
          <>
            <section className="team-sec">
              <h3>{t("teams.create.title")}</h3>
              <form
                className="team-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (name.trim()) team.createTeam(name);
                }}
              >
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("teams.create.name")}
                  aria-label={t("teams.create.name")}
                />
                <button type="submit" className="primary" disabled={!name.trim()}>
                  {t("teams.create.btn")}
                </button>
              </form>
            </section>
            <section className="team-sec">
              <h3>{t("teams.join.title")}</h3>
              <form
                className="team-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (code.trim()) team.join(code);
                }}
              >
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder={t("teams.join.placeholder")}
                  aria-label={t("teams.join.placeholder")}
                  spellCheck={false}
                />
                <button type="submit" disabled={!code.trim()}>
                  {t("teams.join.btn")}
                </button>
              </form>
            </section>
          </>
        ) : (
          <>
            <section className="team-sec">
              <h3>{t("teams.members")}</h3>
              <ul className="team-list">
                {state.members.map((m) => (
                  <li key={m.id}>
                    <span className="team-avatar" aria-hidden="true">
                      {m.name.trim().slice(0, 1).toUpperCase() || "?"}
                    </span>
                    <span className="team-member">{m.name}</span>
                    <span className={`team-badge role-${m.role}`}>{t(`teams.role.${m.role}` as const)}</span>
                  </li>
                ))}
              </ul>
            </section>

            {isAdmin && (
              <section className="team-sec">
                <div className="team-sec-head">
                  <h3>{t("teams.invite.title")}</h3>
                  <button onClick={() => team.newInvite()}>{t("teams.invite.new")}</button>
                </div>
                {state.invites.length === 0 ? (
                  <p className="team-dim">{t("teams.invite.none")}</p>
                ) : (
                  <ul className="team-list">
                    {state.invites.map((i) => (
                      <li key={i.code} className={i.revoked ? "team-off" : undefined}>
                        <div className="team-invite">
                          <code className="team-code">{i.code}</code>
                          <span className="team-dim">
                            {i.revoked
                              ? t("teams.invite.revoked")
                              : t("teams.invite.meta", {
                                  uses: i.uses,
                                  max: i.maxUses,
                                  date: fmtDate(i.expiresAt, { dateStyle: "short" }),
                                })}
                          </span>
                        </div>
                        {!i.revoked && (
                          <span className="team-actions">
                            <button onClick={() => void copy(i.code)}>
                              {copied === i.code ? t("teams.invite.copied") : t("teams.invite.copy")}
                            </button>
                            <button onClick={() => team.revokeInvite(i.code)}>{t("teams.invite.revoke")}</button>
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            <section className="team-sec">
              <h3>{t("teams.shared.title")}</h3>
              {state.shared.length === 0 ? (
                <p className="team-dim">{t("teams.shared.none")}</p>
              ) : (
                <ul className="team-list">
                  {state.shared.map((s) => {
                    const have = profiles.some((p) => mesmoServidor(p, s));
                    return (
                      <li key={s.id} className="team-shared">
                        <div className="team-shared-row">
                          <span>
                            {s.name}
                            <span className="team-dim">
                              {s.host ? ` · ${s.host}${s.port ? `:${s.port}` : ""}` : ""}
                              {s.environment ? ` · ${s.environment}` : ""}
                            </span>
                          </span>
                          {have ? (
                            <span className="team-dim">{t("teams.shared.added")}</span>
                          ) : (
                            <button onClick={() => setAdding(adding === s.id ? null : s.id)}>
                              {t("teams.shared.add")}
                            </button>
                          )}
                        </div>
                        {adding === s.id && (
                          <form
                            className="team-row"
                            onSubmit={(e) => {
                              e.preventDefault();
                              addShared(s);
                            }}
                          >
                            <input
                              value={cred.user}
                              onChange={(e) => setCred({ ...cred, user: e.target.value })}
                              placeholder={t("teams.shared.user")}
                              aria-label={t("teams.shared.user")}
                              autoComplete="off"
                            />
                            <input
                              type="password"
                              value={cred.password}
                              onChange={(e) => setCred({ ...cred, password: e.target.value })}
                              placeholder={t("teams.shared.password")}
                              aria-label={t("teams.shared.password")}
                              autoComplete="off"
                            />
                            <button type="submit" className="primary" disabled={!cred.user.trim()}>
                              {t("common.add")}
                            </button>
                          </form>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {isAdmin && (
                <select
                  value={pick}
                  aria-label={t("teams.shared.share")}
                  onChange={(e) => {
                    const p = profiles.find((x) => x.id === e.target.value);
                    if (p) team.shareProfile(p);
                    setPick("");
                  }}
                >
                  <option value="">{t("teams.shared.share")}</option>
                  {profiles
                    .filter((p) => !state.shared.some((s) => s.id === p.id))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              )}
            </section>

            <section className="team-sec">
              <h3>{t("teams.gates.title")}</h3>
              <p className="team-dim">{t("teams.gates.hint")}</p>
              {state.sharedGates.length === 0 ? (
                <p className="team-dim">{t("teams.gates.none")}</p>
              ) : (
                <ul className="team-list">
                  {state.sharedGates.map((s) => {
                    const have = gates.some((g) => g.teamGateId === s.id || g.id === s.id);
                    return (
                      <li key={s.id} className="team-shared">
                        <div className="team-shared-row">
                          <span>
                            {s.name}
                            <span className="team-dim">
                              {s.host ? ` · ${s.host}${s.port ? `:${s.port}` : ""}` : ""}
                              {s.environment ? ` · ${s.environment}` : ""}
                            </span>
                          </span>
                          {have ? (
                            <span className="team-dim">{t("teams.gates.added")}</span>
                          ) : (
                            <button onClick={() => setAddingGate(addingGate === s.id ? null : s.id)}>{t("teams.gates.add")}</button>
                          )}
                        </div>
                        {isAdmin && (
                          <div className="team-policy">
                            <label className="team-check">
                              <input
                                type="checkbox"
                                checked={s.policy.agentAccess}
                                onChange={(e) => team.setGatePolicy(s.id, { ...s.policy, agentAccess: e.target.checked })}
                              />
                              {t("teams.gates.allowed")}
                            </label>
                            <Segmented
                              compact
                              label={t("conn.modal.agentWrites")}
                              value={s.policy.writes}
                              onChange={(w) => team.setGatePolicy(s.id, { ...s.policy, writes: w })}
                              options={gateWritesOptions(s.environment).map((w) => ({
                                value: w,
                                label: t(`conn.modal.agentWrites.${w}`),
                                tone: w === "block" ? ("ok" as const) : w === "approve" ? ("warn" as const) : ("danger" as const),
                              }))}
                            />
                          </div>
                        )}
                        {addingGate === s.id && (
                          <form
                            className="team-row"
                            onSubmit={(e) => {
                              e.preventDefault();
                              void addSharedGate(s);
                            }}
                          >
                            <input
                              value={cred.user}
                              onChange={(e) => setCred({ ...cred, user: e.target.value })}
                              placeholder={t("teams.shared.user")}
                              aria-label={t("teams.shared.user")}
                              autoComplete="off"
                            />
                            <input
                              type="password"
                              value={cred.password}
                              onChange={(e) => setCred({ ...cred, password: e.target.value })}
                              placeholder={t("teams.shared.password")}
                              aria-label={t("teams.shared.password")}
                              autoComplete="off"
                            />
                            <button type="submit" className="primary" disabled={!cred.user.trim()}>
                              {t("common.add")}
                            </button>
                          </form>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {isAdmin && (
                <select
                  value={gatePick}
                  aria-label={t("teams.gates.share")}
                  onChange={(e) => {
                    const g = gates.find((x) => x.id === e.target.value);
                    if (g) team.shareGate(g);
                    setGatePick("");
                  }}
                >
                  <option value="">{t("teams.gates.share")}</option>
                  {gates
                    .filter((g) => !g.teamGateId && !state.sharedGates.some((s) => s.id === g.id))
                    .map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                </select>
              )}
              {gates.some((g) => g.teamGateId) && (
                <ul className="team-list">
                  {gates
                    .filter((g) => g.teamGateId)
                    .map((g) => (
                      <li key={g.id}>
                        <span>{g.name}</span>
                        <span className="team-dim">
                          {effectiveGateAccess(g).enabled ? t(`gates.access.${effectiveGateAccess(g).writes}`) : t("teams.gates.off")}
                        </span>
                      </li>
                    ))}
                </ul>
              )}
            </section>
          </>
        )}

        {import.meta.env.DEV && (
          <section className="team-sec team-dev">
            <p className="team-dim">{t("teams.proto")}</p>
            <div className="team-row">
              <select
                value={state.me.id}
                aria-label={t("teams.dev.actAs")}
                onChange={(e) => team.switchUser(e.target.value)}
              >
                {state.users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {t("teams.dev.actAs")}: {u.name}
                  </option>
                ))}
              </select>
              <button onClick={() => team.newUser(t("teams.dev.person", { n: state.users.length + 1 }))}>
                {t("teams.dev.newPerson")}
              </button>
            </div>
          </section>
        )}

        <div className="modal-actions">
          {state.team && <button onClick={() => team.leave()}>{t("teams.leave")}</button>}
          <button onClick={onClose} style={{ marginLeft: "auto" }}>
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
