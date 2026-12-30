import { useEffect, useState } from "react";
import { agentApprovalDecide, agentApprovalsPending, agentLive, agentLiveCancel, keychainDelete } from "../api";
import { explainConnError } from "../dberror";
import { dropManagedRole, rotateManagedRole, type Rotated } from "../gaterole";
import { gateSecretKey, type Gate } from "../gates";
import { enabledGates, revokeAllAgents, type KillResult } from "../killswitch";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";
import { realRoleIO } from "../roleio";
import type { ConnectionProfile } from "../types";

interface RevokeProps {
  gates: Gate[];
  profiles: ConnectionProfile[];
  replaceAll: (next: Gate[]) => Promise<void>;
  onClose: () => void;
}

/**
 * Botão vermelho: revoga o acesso dos agentes agora. Desligar é reversível (religue cada Gate);
 * remover do banco os usuários que o belt.ran criou é opt-in e irreversível.
 */
export function RevokeAllModal({ gates, profiles, replaceAll, onClose }: RevokeProps) {
  const [running, setRunning] = useState<number | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  const [dropUsers, setDropUsers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<KillResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const managed = gates.filter((g) => g.managed);

  useEffect(() => {
    void agentLive().then((l) => setRunning(l.length), () => setRunning(0));
    void agentApprovalsPending().then((l) => setPending(l.length), () => setPending(0));
  }, []);

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      setResult(
        await revokeAllAgents(gates, profiles, { dropDbUsers: dropUsers }, {
          saveAll: replaceAll,
          forget: (id) => keychainDelete(gateSecretKey(id)),
          live: agentLive,
          cancel: agentLiveCancel,
          pending: agentApprovalsPending,
          deny: (id) => agentApprovalDecide(id, false),
          role: realRoleIO(async () => {}),
        }),
      );
    } catch (e) {
      setError(t("gates.saveFailed", { err: String(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal conn-modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{t("gates.revoke.title")}</h2>
        {result ? (
          <>
            <div className="test-ok">{t("gates.revoke.done", { n: result.disabled, run: result.cancelled, ap: result.denied })}</div>
            {result.dropped.length > 0 && <div className="test-ok">{t("gates.revoke.dropped", { n: result.dropped.length })}</div>}
            {result.dropFailed.map((f) => (
              <div key={f.role} className="test-fail">
                {t("gates.revoke.dropFailed", { role: f.role, err: explainConnError(f.error).title })}
              </div>
            ))}
            <p className="field-hint">{t("gates.revoke.reenable")}</p>
          </>
        ) : (
          <>
            <p>{t("gates.revoke.intro", { n: enabledGates(gates).length, run: running ?? 0, ap: pending ?? 0 })}</p>
            {managed.length > 0 && (
              <label className="inline-check">
                <input type="checkbox" checked={dropUsers} onChange={(e) => setDropUsers(e.target.checked)} />
                {t("gates.revoke.dropUsers", { n: managed.length })}
              </label>
            )}
            {dropUsers && <p className="modal-hint prod-warn">{t("gates.revoke.dropWarn")}</p>}
          </>
        )}
        {error && <div className="test-fail">{error}</div>}
        <div className="modal-actions">
          <div style={{ flex: 1 }} />
          {result ? (
            <button className="primary" onClick={onClose}>{t("common.close")}</button>
          ) : (
            <>
              <button onClick={onClose} disabled={busy}>{t("gates.cancel")}</button>
              <button className="danger" disabled={busy} onClick={() => void go()}>
                {t(busy ? "gates.revoke.running" : "gates.revoke.go")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

interface DeleteProps {
  gate: Gate;
  profiles: ConnectionProfile[];
  remove: (id: string) => Promise<void>;
  onClose: () => void;
}

/** Exclusão de um Gate criado pelo belt.ran: oferece remover também o usuário do banco. */
export function DeleteGateModal({ gate, profiles, remove, onClose }: DeleteProps) {
  const admin = profiles.find((p) => p.id === gate.managed?.adminProfileId);
  const [dropUser, setDropUser] = useState(Boolean(admin));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async (withDrop: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (withDrop && admin) await dropManagedRole(gate, admin, realRoleIO(async () => {}));
      await remove(gate.id);
      onClose();
    } catch (e) {
      setError(t("gates.delete.dropFailed", { err: explainConnError(String(e)).title }));
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal conn-modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{t("gates.delete.title", { name: gate.name })}</h2>
        <p>{t("gates.deleteConfirm", { name: gate.name })}</p>
        <label className="inline-check">
          <input type="checkbox" checked={dropUser} disabled={!admin} onChange={(e) => setDropUser(e.target.checked)} />
          {t("gates.delete.dropUser", { role: gate.managed?.role ?? "" })}
        </label>
        {!admin && <p className="field-hint">{t("gates.delete.noAdmin")}</p>}
        {error && <div className="test-fail">{error}</div>}
        <div className="modal-actions">
          <div style={{ flex: 1 }} />
          <button onClick={onClose} disabled={busy}>{t("gates.cancel")}</button>
          {error && <button disabled={busy} onClick={() => void go(false)}>{t("gates.delete.onlyGate")}</button>}
          <button className="danger" disabled={busy} onClick={() => void go(dropUser)}>{t("gates.delete")}</button>
        </div>
      </div>
    </div>
  );
}

interface RotateProps {
  gate: Gate;
  profiles: ConnectionProfile[];
  save: (g: Gate, password: string) => Promise<void>;
  onClose: () => void;
}

/** Troca a senha do usuário de banco que o belt.ran criou (banco + Keychain), sem tocar no resto do Gate. */
export function RotateModal({ gate, profiles, save, onClose }: RotateProps) {
  const admin = profiles.find((p) => p.id === gate.managed?.adminProfileId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Rotated | null>(null);

  const go = async () => {
    if (!admin) return;
    setBusy(true);
    setError(null);
    try {
      setDone(await rotateManagedRole(gate, admin, realRoleIO(save)));
    } catch (e) {
      setError(t("gates.rotate.failed", { err: explainConnError(String(e)).title }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal conn-modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{t("gates.rotate.title", { name: gate.name })}</h2>
        {done ? (
          <>
            <div className="test-ok">{t("gates.rotate.done", { role: gate.managed?.role ?? "" })}</div>
            {done.verifyError === null ? (
              <div className="test-ok">{t("gates.wizard.verified", { role: gate.managed?.role ?? "", ms: done.verifyMs ?? 0 })}</div>
            ) : (
              <div className="test-fail">{t("gates.wizard.verifyFailed", { err: explainConnError(done.verifyError).title })}</div>
            )}
          </>
        ) : (
          <>
            <p>{t("gates.rotate.intro", { role: gate.managed?.role ?? "" })}</p>
            {!admin && <p className="test-fail">{t("gates.delete.noAdmin")}</p>}
          </>
        )}
        {error && <div className="test-fail">{error}</div>}
        <div className="modal-actions">
          <div style={{ flex: 1 }} />
          {done ? (
            <button className="primary" onClick={onClose}>{t("common.close")}</button>
          ) : (
            <>
              <button onClick={onClose} disabled={busy}>{t("gates.cancel")}</button>
              <button className="primary" disabled={busy || !admin} onClick={() => void go()}>
                {t(busy ? "gates.rotate.running" : "gates.rotate.go")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
