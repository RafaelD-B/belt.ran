import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { recordAction, setNodeAddress } from "../hastore";
import { restartOrder, type PendingMember } from "../pgparams";
import { findMemberUrl, firstMemberGuess, isPatroniMember, memberKey, waitMember } from "../patronimember";
import type { ConnectionProfile } from "../types";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";
import { CheckIcon, CloseIcon } from "./Icons";

interface Props {
  profile: ConnectionProfile;
  /** API do Patroni configurada na conexão. */
  url: string;
  scope: string;
  pending: PendingMember[];
  onClose: () => void;
  onDone: () => void;
}

type MemberState = {
  url: string;
  probe: "checking" | "ok" | "none" | "wrong";
  status: "pending" | "running" | "ok" | "error";
  message?: string;
};

const RESTART_TIMEOUT_MS = 180_000;

/**
 * Restart nó a nó dos membros com parâmetro pendente: réplicas primeiro e o líder por
 * último (ou o contrário, quando um parâmetro que a réplica precisa ter ≥ desceu). Cada
 * nó é reiniciado pela API do próprio Patroni, que só reinicia se o restart ainda está
 * pendente; o próximo só começa quando o anterior volta a rodar sem pendência.
 */
export function PatroniRestartDialog({ profile, url, scope, pending, onClose, onDone }: Props) {
  const [order] = useState(() => restartOrder(pending));
  const [members, setMembers] = useState<Record<string, MemberState>>(() =>
    Object.fromEntries(order.map((m) => [m.name, { url: firstMemberGuess(profile.id, url, m.name, m.apiUrl), probe: "checking", status: "pending" }])),
  );
  const [typed, setTyped] = useState("");
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState<null | boolean>(null);

  const patch = (name: string, p: Partial<MemberState>) => setMembers((prev) => ({ ...prev, [name]: { ...prev[name], ...p } }));

  // Ao abrir: acha a API de cada nó (lembrada, anunciada, a da conexão ou portas vizinhas).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      for (const m of order) {
        const found = await findMemberUrl(profile.id, url, m.name, m.apiUrl, () => cancelled);
        if (cancelled) return;
        if (found) {
          patch(m.name, { url: found, probe: "ok" });
        } else {
          patch(m.name, { probe: "none" });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const checkOne = async (name: string) => {
    const u = members[name].url.trim();
    patch(name, { probe: "checking" });
    if (await isPatroniMember(u, name)) {
      setNodeAddress(profile.id, memberKey(name), u);
      patch(name, { url: u, probe: "ok" });
    } else {
      patch(name, { probe: "wrong" });
    }
  };

  const allFound = order.every((m) => members[m.name].probe === "ok");
  const ready = allFound && typed.trim() === scope && !profile.readOnly && !running && finished === null;

  const waitBack = (u: string) => waitMember(u, (info) => info?.state === "running" && info.pending_restart !== true, RESTART_TIMEOUT_MS);

  const run = async () => {
    setRunning(true);
    let ok = true;
    let failure = "";
    for (const m of order) {
      const st = members[m.name];
      patch(m.name, { status: "running", message: t("pgr.restarting") });
      try {
        await invoke<string>("patroni_action", { url: st.url, action: "restart", leader: null, candidate: null, lines: null, params: null });
        patch(m.name, { message: t("pgr.waiting") });
        await waitBack(st.url);
        patch(m.name, { status: "ok", message: undefined });
      } catch (e) {
        failure = `${m.name}: ${String(e)}`;
        patch(m.name, { status: "error", message: String(e) });
        ok = false;
        break;
      }
    }
    recordAction(profile, ok ? t("pgr.title", { scope }) : `${t("pgr.title", { scope })}: ${failure}`, ok);
    setRunning(false);
    setFinished(ok);
    onDone();
  };

  const hasLeader = order.some((m) => m.leader);

  return (
    <div className="modal-backdrop" onMouseDown={running ? undefined : onClose}>
      <div className="modal ha-action" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()} role="alertdialog" aria-label={t("pgr.title", { scope })}>
        <h2>{t("pgr.title", { scope })}</h2>
        <p className="modal-hint">{t("pgr.summary")}</p>
        {hasLeader && (
          <ul className="topo-alerts">
            <li>{t("pgr.warnLeader")}</li>
          </ul>
        )}

        <ol className="ha-seq">
          {order.map((m, idx) => {
            const st = members[m.name];
            const found = st.probe === "ok";
            return (
              <li key={m.name} className={`ha-seq-item ${st.status}`}>
                <span className="ha-seq-n" aria-hidden>
                  {st.status === "ok" ? <CheckIcon /> : st.status === "error" ? <CloseIcon size={11} /> : idx + 1}
                </span>
                <div className="ha-seq-body">
                  <div className="ha-seq-head">
                    <span className="ha-flip-node">{m.name}</span>
                    <span className={`tm-tag${m.leader ? " accent" : ""}`}>{m.leader ? t("topo.patroni.leader") : t("topo.patroni.replica")}</span>
                    <span className="ha-seq-state">
                      {st.status === "running" ? (st.message ?? t("pgr.restarting")) : st.status === "ok" ? t("ha.dlg.doneShort") : st.status === "error" ? "" : t("topo.map.pendingTag")}
                    </span>
                  </div>
                  <div className="ha-seq-params">
                    {m.params.map((p) => (
                      <span key={p.name}>
                        {p.name} <span className="dim">{p.old ?? "?"} →</span> <b>{p.new ?? "?"}</b>
                      </span>
                    ))}
                  </div>
                  {!found && (
                    <div className="ha-addr ha-step-addr">
                      <input
                        value={st.url}
                        onChange={(e) => patch(m.name, { url: e.target.value, probe: "none" })}
                        onKeyDown={(e) => e.key === "Enter" && void checkOne(m.name)}
                        spellCheck={false}
                        autoComplete="off"
                        disabled={running || finished !== null}
                        aria-label={t("pgr.api", { node: m.name })}
                      />
                      <button className="tm-btn" onClick={() => void checkOne(m.name)} disabled={running || finished !== null || st.probe === "checking"}>
                        {t("ha.act.probeButton")}
                      </button>
                    </div>
                  )}
                  {st.probe === "checking" && <div className="dim">{t("ha.act.probing")}</div>}
                  {st.probe === "none" && <div className="license-error">{t("pgr.notFound", { node: m.name })}</div>}
                  {st.probe === "wrong" && <div className="license-error">{t("pgr.wrong", { node: m.name })}</div>}
                  {st.status === "error" && st.message && <div className="license-error">{st.message}</div>}
                </div>
              </li>
            );
          })}
        </ol>

        {profile.readOnly && <div className="license-error">{t("ha.act.readOnly")}</div>}

        {finished === null ? (
          <label className="ha-field">
            <span>{t("ha.act.typeToConfirm", { word: scope })}</span>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} autoComplete="off" disabled={running} placeholder={scope} />
          </label>
        ) : (
          <div className={finished ? "license-state ok" : "license-error"}>{t(finished ? "pgr.done" : "ha.act.failed")}</div>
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
