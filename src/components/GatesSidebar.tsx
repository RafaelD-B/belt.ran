import { useEffect, useMemo, useState } from "react";
import { agentAudit, agentLive } from "../api";
import { gateAlerts } from "../gatealerts";
import { activityByConnection, isAgentInUse, type AgentAuditEntry } from "../agentaudit";
import { blankGate, effectiveGateAccess, effectiveWrites, gateWritesOptions, HOUR_MS, isExpired, type Gate } from "../gates";
import { useGates } from "../hooks/useGates";
import { fmtDate, t } from "../i18n";
import type { MenuItem } from "./ContextMenu";
import { GateForm, whenText } from "./GatesPanel";
import { AgentVisionModal } from "./AgentVisionModal";
import { GateWizard } from "./GateWizard";
import { DeleteGateModal, RevokeAllModal, RotateModal } from "./GateDialogs";
import { exportGateActivity } from "../gateexport";
import { enabledGates } from "../killswitch";
import { GATE_WIZARD_EVENT } from "../gaterole";
import type { ConnectionProfile } from "../types";
import { AgentIcon, Chevron, EngineIcon, PlusIcon, PowerIcon } from "./Icons";

interface Props {
  profiles: ConnectionProfile[];
  /** Abre a atividade dos agentes, já filtrada pelo Gate (vazio = todos). */
  onOpenActivity: (gateId?: string) => void;
  showMenu: (e: React.MouseEvent, items: MenuItem[]) => void;
}

const POLL_MS = 5000;
const warnGate = (e: unknown) => console.warn("beltran: updating gate failed —", e);

/**
 * «Agentes» no explorador: cada Gate é um item próprio (como uma conexão), com o resumo da
 * atividade dele. ＋ cria um Gate novo; o menu de contexto edita, duplica e exclui.
 */
export function GatesSidebar({ profiles, onOpenActivity, showMenu }: Props) {
  const { gates, loaded, save, remove, setEnabled, grant, replaceAll } = useGates();
  // Relógio para a contagem regressiva do prazo (e para o Gate «expirar» na tela).
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => setNow(Date.now()), [gates]); // lista nova: o relógio acompanha (sem «1 h 1 min» para 1 h)
  // Gates com uma query rodando AGORA (o `beltran mcp` publica em `live/` enquanto executa).
  const [running, setRunning] = useState<Set<string>>(new Set());
  useEffect(() => {
    let alive = true;
    const tick = () =>
      void agentLive()
        .then((l) => alive && setRunning(new Set(l.map((r) => r.connection_id).filter((x): x is string => !!x))))
        .catch(() => {});
    tick();
    const id = setInterval(tick, 2_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  const [open, setOpen] = useState(true);
  const [entries, setEntries] = useState<AgentAuditEntry[]>([]);
  const [form, setForm] = useState<{ gate: Gate; isNew: boolean } | null>(null);
  const [revoke, setRevoke] = useState(false);
  const [deleting, setDeleting] = useState<Gate | null>(null);
  const [rotating, setRotating] = useState<Gate | null>(null);
  const [vision, setVision] = useState<Gate | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wizard, setWizard] = useState<{ profileId?: string } | null>(null);

  useEffect(() => {
    const on = (e: Event) => setWizard({ profileId: (e as CustomEvent<string | undefined>).detail });
    window.addEventListener(GATE_WIZARD_EVENT, on);
    return () => window.removeEventListener(GATE_WIZARD_EVENT, on);
  }, []);

  // A auditoria é gravada pelo `beltran mcp` (outro processo): relê enquanto a seção está aberta.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const tick = () =>
      void agentAudit(2000)
        .then((e) => alive && setEntries(e))
        .catch(() => {});
    tick();
    const id = setInterval(tick, POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [open]);

  const activity = useMemo(() => activityByConnection(entries), [entries]);
  const alerts = useMemo(() => gateAlerts(entries, gates, now), [entries, gates, now]);
  const sorted = useMemo(() => [...gates].sort((a, b) => a.name.localeCompare(b.name)), [gates]);

  const create = () => setForm({ gate: blankGate(), isNew: true });
  const duplicate = (g: Gate) =>
    setForm({
      isNew: true,
      // Variante nova do mesmo destino: id próprio e SEM a política do time nem a senha herdada —
      // a senha é digitada de novo (cada Gate tem a sua).
      gate: { ...g, id: crypto.randomUUID(), name: `${g.name} ${t("gates.copySuffix")}`, teamGateId: undefined, teamPolicy: undefined, inheritedCredential: undefined },
    });

  const exportActivity = async (g: Gate) => {
    try {
      const r = await exportGateActivity(g);
      if (r === "empty") setNotice(t("gates.export.empty"));
      else if (r) setNotice(t("gates.export.done", { path: r }));
    } catch (e) {
      setNotice(t("gates.saveFailed", { err: String(e) }));
    }
  };

  const menu = (g: Gate): MenuItem[] => [
    { label: t("gates.menu.activity"), onClick: () => onOpenActivity(g.id) },
    { label: t("gates.menu.vision"), onClick: () => setVision(g) },
    { label: t("gates.edit"), onClick: () => setForm({ gate: g, isNew: false }) },
    {
      label: t("gates.menu.writes"),
      submenu: (["block", "approve", "allow"] as const).map((w) => ({
        label: `${effectiveWrites(g) === w ? "✓ " : "   "}${t(`gates.access.${w}`)}`,
        disabled: !gateWritesOptions(g.environment).includes(w),
        onClick: () => void save({ ...g, writes: w }, "").catch(warnGate),
      })),
    },
    { label: t("gates.menu.duplicate"), onClick: () => duplicate(g) },
    { label: t("gates.menu.export"), onClick: () => void exportActivity(g) },
    ...(g.managed ? [{ label: t("gates.menu.rotate"), onClick: () => setRotating(g) }] : []),
    { separator: true },
    { label: t("gates.menu.grant1h"), onClick: () => void grant(g.id, HOUR_MS).catch(warnGate) },
    { label: t("gates.menu.grant24h"), onClick: () => void grant(g.id, 24 * HOUR_MS).catch(warnGate) },
    {
      label: t(g.enabled === false ? "gates.menu.enable" : "gates.menu.disable"),
      onClick: () => void setEnabled(g.id, g.enabled === false).catch((e) => console.warn("beltran: toggling gate failed —", e)),
    },
    {
      label: t("gates.delete"),
      danger: true,
      // Gate com usuário criado pelo belt.ran: pergunta se remove o usuário do banco também.
      onClick: () => (g.managed ? setDeleting(g) : void remove(g.id).catch((e) => console.warn("beltran: removing gate failed —", e))),
    },
  ];

  return (
    <>
      <div
        className="explorer-header history-header"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
      >
        <span>
          <Chevron open={open} /> <AgentIcon size={15} /> {t("side.agents", { n: gates.length })}
        </span>
        <span className="node-actions" style={{ display: "flex" }}>
          {enabledGates(gates).length > 0 && (
            <button
              className="icon-btn gate-kill"
              aria-label={t("gates.revoke.button")}
              title={t("gates.revoke.button")}
              onClick={(e) => {
                e.stopPropagation();
                setRevoke(true);
              }}
            >
              <PowerIcon />
            </button>
          )}
          <button
            className="icon-btn"
            aria-label={t("side.newGate")}
            title={t("side.newGate")}
            disabled={!loaded}
            onClick={(e) => {
              e.stopPropagation();
              // «Novo gate» à mão, ou o caminho curto: usuário só-leitura criado a partir de uma conexão.
              showMenu(e, [
                { label: t("gates.menu.fromConnection"), onClick: () => setWizard({}) },
                { label: t("side.newGate"), onClick: create },
              ]);
            }}
          >
            <PlusIcon />
          </button>
        </span>
      </div>
      {open && (
        <div className="history-list">
          {notice && (
            <div className="explorer-empty" role="status" onClick={() => setNotice(null)} title={t("common.close")}>
              {notice}
            </div>
          )}
          {loaded && gates.length === 0 && <div className="explorer-empty">{t("side.noAgents")}</div>}
          {sorted.map((g) => {
            const a = activity.get(g.id);
            const access = effectiveGateAccess(g, now);
            const inUse = access.enabled && (running.has(g.id) || isAgentInUse(a, now));
            return (
              <div
                key={g.id}
                className="history-item saved-item gate-item"
                onClick={() => onOpenActivity(g.id)}
                onDoubleClick={() => setForm({ gate: g, isNew: false })}
                onContextMenu={(e) => showMenu(e, menu(g))}
                title={[
                  g.description,
                  a
                    ? `${t("side.gateActivity", { n: a.count, when: fmtDate(a.last, { dateStyle: "short", timeStyle: "short" }) })}${a.blocked ? ` · ${t("side.gateBlocked", { n: a.blocked })}` : ""}`
                    : t("side.gateNoActivity"),
                ]
                  .filter(Boolean)
                  .join("\n")}
              >
                <div className="history-sql">
                  {inUse && <span className="gate-live" title={t("side.gateInUse")} aria-label={t("side.gateInUse")} />}
                  <EngineIcon driver={g.driver} /> <span className="gate-name">{g.name}</span>
                  {!!a?.blocked && (
                    <span className="gate-blocked" title={t("side.gateBlocked", { n: a.blocked })}>
                      {a.blocked}
                    </span>
                  )}
                  <span className="dim-text gate-mode">
                    {access.enabled
                      ? t(`gates.access.${access.writes}`)
                      : t(isExpired(g, now) ? "gates.expired" : g.enabled === false ? "gates.off" : "teams.gates.off")}
                    {access.enabled && g.expiresAt !== undefined && ` · ${t("gates.expiresIn", { when: whenText(g.expiresAt - now) })}`}
                  </span>
                </div>
                {alerts
                  .filter((a) => a.gateId === g.id)
                  .map((a) => (
                    <div key={a.kind} className="gate-alert" role="alert" onClick={(e) => e.stopPropagation()}>
                      <span>⚠ {t(`gates.alert.${a.kind}`, { n: a.n })}</span>
                      {access.enabled && (
                        <button
                          className="gate-alert-off"
                          onClick={() => void setEnabled(g.id, false).catch((err) => console.warn("beltran: toggling gate failed —", err))}
                        >
                          {t("gates.alert.turnOff")}
                        </button>
                      )}
                    </div>
                  ))}
              </div>
            );
          })}
        </div>
      )}
      {revoke && <RevokeAllModal gates={gates} profiles={profiles} replaceAll={replaceAll} onClose={() => setRevoke(false)} />}
      {vision && <AgentVisionModal gate={vision} onClose={() => setVision(null)} />}
      {rotating && <RotateModal gate={rotating} profiles={profiles} save={save} onClose={() => setRotating(null)} />}
      {deleting && <DeleteGateModal gate={deleting} profiles={profiles} remove={remove} onClose={() => setDeleting(null)} />}
      {wizard && (
        <GateWizard
          profiles={profiles}
          initialProfileId={wizard.profileId}
          save={save}
          onClose={() => setWizard(null)}
        />
      )}
      {form && (
        <GateForm
          initial={form.gate}
          isNew={form.isNew}
          others={gates}
          onClose={() => setForm(null)}
          onSave={async (g, pw) => {
            await save(g, pw);
            setForm(null);
          }}
        />
      )}
    </>
  );
}
