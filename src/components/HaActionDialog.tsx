import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { closeSession, execute } from "../api";
import { haOpenSession, haProfiles, nodeAddress, recordAction, setNodeAddress } from "../hastore";
import { addressGuesses, parseAddress, stepPhases, type HaChange, type HaPhase, type HaPlan, type HaStep } from "../haactions";
import { findMemberUrl, firstMemberGuess, isPatroniMember, replicaBack, waitMember } from "../patronimember";
import type { ConnectionProfile } from "../types";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";
import { CheckIcon, CloseIcon } from "./Icons";

/**
 * Roda o SQL do passo e confere o `expect`. Com `retry`, repete (a cada 2 s, até o prazo)
 * enquanto o erro — do servidor ou do `expect` — for o passageiro esperado.
 */
async function runStep(sid: string, step: HaStep, onRetry: (attempt: number, detail: string) => void): Promise<string> {
  const deadline = Date.now() + (step.retry?.ms ?? 0);
  for (let attempt = 1; ; attempt++) {
    try {
      const out = await execute(sid, step.sql!, 10);
      const first = out.result_sets[0]?.rows[0]?.[0] ?? null;
      if (step.expect && String(first ?? "").trim().toLowerCase() !== step.expect.value.toLowerCase()) {
        throw new Error(`${step.expect.error} (${first ?? "—"})`);
      }
      return first ?? "";
    } catch (e) {
      if (!step.retry || !String(e).includes(step.retry.match) || Date.now() >= deadline) throw e;
      onRetry(attempt, String(e));
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

type StepState = { status: "pending" | "running" | "ok" | "error"; message?: string };

interface Props {
  plan: HaPlan;
  profile: ConnectionProfile;
  sessionId: string;
  onClose: () => void;
  /** Depois de executar (com ou sem erro): a Topologia recarrega. */
  onDone: () => void;
}

const where = (s: HaStep) => (s.target === "patroni" ? "Patroni" : s.target === "here" ? t("ha.act.here") : t("ha.act.otherNode"));

/**
 * Ação guiada com confirmação dupla: mostra o plano (cada passo, onde roda, o SQL/HTTP
 * exato), exige digitar o nome do nó/cluster e só então executa, passo a passo, parando
 * no primeiro erro. Toda execução fica no registro de eventos.
 */
/** "none": a busca automática não achou; string: motivo da última conferência falhar. */
type Probe = "checking" | "ok" | "none" | string;

export function HaActionDialog({ plan, profile, sessionId, onClose, onDone }: Props) {
  const [typed, setTyped] = useState("");
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState<null | boolean>(null);
  const [steps, setSteps] = useState<StepState[]>(plan.steps.map(() => ({ status: "pending" })));
  // Outro nó: um endereço (host:porta) com as credenciais desta conexão — ou uma conexão salva que já aponte para ele.
  const node = plan.other?.nodes[0] ?? "";
  const [address, setAddress] = useState(() => (node ? nodeAddress(profile.id, node) ?? `${node}:${profile.port}` : ""));
  const [other, setOther] = useState<ConnectionProfile | null>(null);
  const [probe, setProbe] = useState<Probe | null>(null);
  // Ação na API de um membro do Patroni (reinitialize): acha a URL dele.
  const configuredUrl = profile.options?.patroniUrl ?? "";
  const member = plan.steps.find((s) => s.patroni?.member)?.patroni?.member;
  const [memberUrl, setMemberUrl] = useState(() => (member ? firstMemberGuess(profile.id, configuredUrl, member.name, member.apiUrl) : ""));
  const [memberProbe, setMemberProbe] = useState<"checking" | "ok" | "none" | "wrong" | null>(member ? "checking" : null);
  const readOnly = profile.readOnly || (plan.other && other?.readOnly);
  const otherOk = !plan.other || (!!other && probe === "ok");
  const memberOk = !member || memberProbe === "ok";
  const ready = typed.trim() === plan.confirmWord && otherOk && memberOk && !readOnly && !running && finished === null;

  useEffect(() => {
    if (!member) return;
    let cancelled = false;
    void findMemberUrl(profile.id, configuredUrl, member.name, member.apiUrl, () => cancelled).then((u) => {
      if (cancelled) return;
      if (u) setMemberUrl(u);
      setMemberProbe(u ? "ok" : "none");
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan.id]);

  const checkMember = async () => {
    if (!member) return;
    setMemberProbe("checking");
    const u = memberUrl.trim();
    if (await isPatroniMember(u, member.name)) {
      setNodeAddress(profile.id, `patroni:${member.name}`, u);
      setMemberUrl(u);
      setMemberProbe("ok");
    } else {
      setMemberProbe("wrong");
    }
  };

  /** Perfil derivado desta conexão (mesmo usuário/senha) apontando para outro endereço. */
  const derived = (addr: string): ConnectionProfile => {
    const [host, port] = parseAddress(addr, profile.port);
    // id «real::x»: a senha é buscada pelo perfil real (mesma convenção dos perfis por banco).
    return { ...profile, id: `${profile.id}::ha`, name: `${host}:${port}`, host, port, database: "master" };
  };

  /** Abre a conexão e confere se ela é o nó que o plano precisa. */
  const check = async (p: ConnectionProfile): Promise<Probe> => {
    let sid: string | null = null;
    try {
      sid = await haOpenSession(p);
      const out = await execute(sid, plan.other!.probe.sql, 5);
      const v = out.result_sets[0]?.rows[0]?.[0] ?? null;
      return String(v ?? "").trim().toLowerCase() === plan.other!.probe.value.toLowerCase() ? "ok" : t("ha.act.probeOther", { value: v ?? "—" });
    } catch (e) {
      return String(e);
    } finally {
      if (sid) void closeSession(sid).catch(() => {});
    }
  };

  const accept = (p: ConnectionProfile) => {
    setOther(p);
    setProbe("ok");
    setAddress(`${p.host}:${p.port}`);
    if (node) setNodeAddress(profile.id, node, `${p.host}:${p.port}`);
  };

  /** Confere o endereço digitado. */
  const checkAddress = async () => {
    const p = derived(address);
    setOther(p);
    setProbe("checking");
    const r = await check(p);
    if (r === "ok") accept(p);
    else setProbe(r);
  };

  // Ao abrir: tenta o endereço lembrado/sugerido e as conexões salvas do mesmo engine; fica com a 1ª que bate.
  useEffect(() => {
    if (!plan.other) return;
    let cancelled = false;
    void (async () => {
      setProbe("checking");
      const saved = haProfiles().filter((p) => p.driver === plan.other!.driver && p.id !== profile.id);
      const guesses = addressGuesses(profile.host, profile.port, plan.other!.nodes, (n) => nodeAddress(profile.id, n));
      const candidates = [...guesses.map(derived), ...saved];
      for (const p of candidates) {
        if (cancelled) return;
        if ((await check(p)) === "ok") {
          if (!cancelled) accept(p);
          return;
        }
      }
      if (!cancelled) {
        setOther(derived(address));
        setProbe("none");
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan.id]);

  const mark = (i: number, s: StepState) => setSteps((prev) => prev.map((x, j) => (j === i ? s : x)));

  const run = async () => {
    setRunning(true);
    let otherSid: string | null = null;
    let ok = true;
    let failure = "";
    try {
      if (plan.other && other) otherSid = await haOpenSession(other);
      for (let i = 0; i < plan.steps.length; i++) {
        const step = plan.steps[i];
        mark(i, { status: "running" });
        try {
          let message = "";
          if (step.patroni) {
            const url = step.patroni.member ? memberUrl.trim() : configuredUrl;
            message = await invoke<string>("patroni_action", {
              url,
              action: step.patroni.action,
              leader: step.patroni.leader ?? null,
              candidate: step.patroni.candidate ?? null,
            });
            if (step.patroni.waitMs) {
              mark(i, { status: "running", message });
              await waitMember(url, replicaBack, step.patroni.waitMs, (state) => mark(i, { status: "running", message: t("ha.act.reinit.waiting", { state }) }));
              message = t("ha.act.reinit.back");
            }
          } else if (step.sql) {
            const sid = step.target === "here" ? sessionId : otherSid;
            if (!sid) throw new Error(t("ha.act.noOther"));
            message = await runStep(sid, step, (n) => mark(i, { status: "running", message: `${step.retry!.message} (${n})` }));
          }
          mark(i, { status: "ok", message });
        } catch (e) {
          failure = String(e);
          mark(i, { status: "error", message: failure });
          ok = false;
          break;
        }
      }
    } catch (e) {
      failure = String(e);
      ok = false;
    } finally {
      if (otherSid) void closeSession(otherSid).catch(() => {});
      recordAction(profile, ok ? plan.title : `${plan.title}: ${failure}`, ok);
      setRunning(false);
      setFinished(ok);
      onDone();
    }
  };

  // Fases (conferir → aplicar/virar → confirmar) no lugar da lista de comandos.
  const phaseOf = stepPhases(plan.steps);
  const phases = (["check", "apply", "verify"] as const).filter((ph) => phaseOf.includes(ph));
  const phaseStatus = (ph: HaPhase): StepState["status"] => {
    const mine = steps.filter((_, i) => phaseOf[i] === ph);
    if (mine.some((x) => x.status === "error")) return "error";
    if (mine.some((x) => x.status === "running")) return "running";
    if (mine.every((x) => x.status === "ok")) return "ok";
    return "pending";
  };
  const phaseLabel = (ph: HaPhase) => (ph === "apply" ? plan.applyLabel ?? t("ha.phase.apply") : t(ph === "check" ? "ha.phase.check" : "ha.phase.verify"));
  const flip = phases.includes("apply") ? phaseStatus("apply") : "pending";
  const current = steps.findIndex((x) => x.status === "running");
  const failed = steps.findIndex((x) => x.status === "error");

  return (
    <div className="modal-backdrop" onMouseDown={running ? undefined : onClose}>
      <div className="modal ha-action" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()} role="alertdialog">
        <h2>{plan.title}</h2>
        <p className="modal-hint">{plan.summary}</p>

        {plan.changes && plan.changes.length > 0 && <HaFlip changes={plan.changes} state={flip} />}

        {plan.warnings.length > 0 && (
          <ul className="topo-alerts">
            {plan.warnings.map((w, i) => <li key={i}>{w}</li>)}
          </ul>
        )}

        {plan.other && (
          <div className="ha-field">
            <span>{plan.other.label}</span>
            <div className="ha-addr">
              <input
                value={address}
                onChange={(e) => {
                  setAddress(e.target.value);
                  setProbe(null);
                }}
                onKeyDown={(e) => e.key === "Enter" && void checkAddress()}
                spellCheck={false}
                autoComplete="off"
                placeholder={t("ha.act.addressPlaceholder")}
                disabled={running || finished !== null}
                aria-label={plan.other.label}
              />
              <button onClick={() => void checkAddress()} disabled={running || finished !== null || !address.trim() || probe === "checking"}>
                {t("ha.act.probeButton")}
              </button>
            </div>
            {probe === "checking" && <span className="dim">{t("ha.act.probing")}</span>}
            {probe === "ok" && other && (
              <span className="license-state ok">
                {t("ha.act.probeOk", { addr: `${other.host}:${other.port}`, user: other.user })}
              </span>
            )}
            {probe === "none" && <span className="license-error">{t("ha.act.probeNone", { node })}</span>}
            {probe && probe !== "ok" && probe !== "checking" && probe !== "none" && (
              <span className="license-error">{t("ha.act.probeWrong", { reason: probe })}</span>
            )}
            {probe === null && <span className="dim">{t("ha.act.addressHint")}</span>}
          </div>
        )}

        {member && (
          <div className="ha-field">
            <span>{t("pgr.api", { node: member.name })}</span>
            <div className="ha-addr">
              <input
                value={memberUrl}
                onChange={(e) => {
                  setMemberUrl(e.target.value);
                  setMemberProbe(null);
                }}
                onKeyDown={(e) => e.key === "Enter" && void checkMember()}
                spellCheck={false}
                autoComplete="off"
                disabled={running || finished !== null}
                aria-label={t("pgr.api", { node: member.name })}
              />
              <button onClick={() => void checkMember()} disabled={running || finished !== null || !memberUrl.trim() || memberProbe === "checking"}>
                {t("ha.act.probeButton")}
              </button>
            </div>
            {memberProbe === "checking" && <span className="dim">{t("ha.act.probing")}</span>}
            {memberProbe === "ok" && <span className="license-state ok">{t("pgr.found", { node: member.name })}</span>}
            {memberProbe === "none" && <span className="license-error">{t("pgr.notFound", { node: member.name })}</span>}
            {memberProbe === "wrong" && <span className="license-error">{t("pgr.wrong", { node: member.name })}</span>}
          </div>
        )}

        <ol className="ha-phases" aria-label={plan.title}>
          {phases.map((ph) => {
            const st = phaseStatus(ph);
            return (
              <li key={ph} className={`ha-phase ${st}`}>
                <span className="ha-phase-icon" aria-hidden>
                  {st === "ok" ? <CheckIcon /> : st === "error" ? <CloseIcon size={11} /> : ""}
                </span>
                <span className="ha-phase-label">{phaseLabel(ph)}</span>
              </li>
            );
          })}
        </ol>
        {current >= 0 && (
          <div className="ha-now" aria-live="polite">
            <span className="ha-now-dot" aria-hidden />
            {steps[current].message ?? plan.steps[current].label}
          </div>
        )}
        {failed >= 0 && (
          <div className="license-error ha-failure">
            <b>{t("ha.dlg.failedAt", { step: plan.steps[failed].label })}</b>
            <div>{steps[failed].message}</div>
          </div>
        )}

        <details className="ha-cmds">
          <summary>{t("ha.dlg.commands", { n: plan.steps.length })}</summary>
          <ol className="ha-steps">
            {plan.steps.map((s, i) => (
              <li key={i} className={`ha-step ${steps[i].status}`}>
                <div className="ha-step-head">
                  <span className="ha-step-icon">
                    {steps[i].status === "ok" ? <CheckIcon /> : steps[i].status === "error" ? <CloseIcon size={11} /> : steps[i].status === "running" ? "…" : "○"}
                  </span>
                  <span>{s.label}</span>
                  <span className="col-type">{where(s)}</span>
                </div>
                {s.sql && <pre className="ha-sql">{s.sql.replace(/\n\s+/g, "\n  ")}</pre>}
                {s.patroni && (
                  <pre className="ha-sql">
                    {s.patroni.action === "reinitialize"
                      ? `POST /reinitialize {"force": true}`
                      : s.patroni.action === "switchover"
                      ? `POST /switchover {"leader": "${s.patroni.leader}", "candidate": "${s.patroni.candidate}"}`
                      : s.patroni.action === "sync_on" || s.patroni.action === "sync_off"
                        ? `PATCH /config {"synchronous_mode": ${s.patroni.action === "sync_on"}}`
                        : `PATCH /config {"pause": ${s.patroni.action === "pause"}}`}
                  </pre>
                )}
                {steps[i].message && <div className={steps[i].status === "error" ? "license-error" : "dim"}>{steps[i].message}</div>}
              </li>
            ))}
          </ol>
        </details>

        {readOnly && <div className="license-error">{t("ha.act.readOnly")}</div>}

        {finished === null ? (
          <label className="ha-field">
            <span>{t("ha.act.typeToConfirm", { word: plan.confirmWord })}</span>
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              disabled={running}
              placeholder={plan.confirmWord}
            />
          </label>
        ) : (
          <>
            <div className={finished ? "license-state ok" : "license-error"}>{t(finished ? "ha.act.done" : "ha.act.failed")}</div>
            {!finished && plan.recovery && <div className="dim field-hint">{plan.recovery}</div>}
          </>
        )}

        <div className="modal-actions">
          <button onClick={onClose} disabled={running}>
            {t(finished === null ? "ha.act.cancel" : "common.close")}
          </button>
          {finished === null && (
            <button className="danger" disabled={!ready} onClick={() => void run()}>
              {running ? t("ha.act.running") : t("ha.act.run")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * A virada desenhada: cada nó com o estado de agora → o de depois. Enquanto a fase que muda
 * roda, a seta anda; quando termina, o «depois» acende e o «agora» apaga.
 */
function HaFlip({ changes, state }: { changes: HaChange[]; state: StepState["status"] }) {
  return (
    <div className={`ha-flip ${state}`}>
      <span className="ha-flip-h" />
      <span className="ha-flip-h">{t("ha.dlg.before")}</span>
      <span className="ha-flip-h" />
      <span className="ha-flip-h">{t("ha.dlg.after")}</span>
      {changes.map((c) => (
        <div key={c.node} className="ha-flip-row">
          <span className="ha-flip-node">{c.node}</span>
          <span className={`ha-flip-badge from ${c.fromTone ?? "plain"}`}>{c.from}</span>
          <span className="ha-flip-arrow" aria-hidden>
            <span />
          </span>
          <span className={`ha-flip-badge to ${c.toTone ?? "plain"}`}>{c.to}</span>
        </div>
      ))}
    </div>
  );
}
