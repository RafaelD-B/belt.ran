import { useEffect, useMemo, useState } from "react";
import { execute } from "../api";
import { missingMemberSlots, patroniSlotName, planCreateSlot, slotNameError, type HaPlan } from "../haactions";
import type { Topo } from "../topoload";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";

interface Props {
  sessionId: string;
  topo: Topo;
  /** Slots que já existem neste nó. */
  existing: string[];
  onClose: () => void;
  /** Dados preenchidos: segue para o diálogo de ação (confirmação e execução). */
  onNext: (plan: HaPlan) => void;
}

/**
 * Formulário do «Criar slot»: nome, tipo e plugin. Sugere os membros do Patroni que estão
 * sem slot neste nó (fora o próprio nó). A execução fica com o HaActionDialog.
 */
export function SlotCreateDialog({ sessionId, topo, existing, onClose, onNext }: Props) {
  const [own, setOwn] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [logical, setLogical] = useState(false);
  const [plugin, setPlugin] = useState("pgoutput");

  // O próprio nó não tem slot para si: numa réplica, o nome dele é o primary_slot_name.
  useEffect(() => {
    if (topo.kind !== "patroni") return;
    if (topo.role === "primary") {
      setOwn(topo.patroni?.leader ? patroniSlotName(topo.patroni.leader) : null);
      return;
    }
    let cancelled = false;
    execute(sessionId, "SELECT current_setting('primary_slot_name', true)", 1)
      .then((r) => !cancelled && setOwn(r.result_sets[0]?.rows[0]?.[0] ?? null))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [sessionId, topo]);

  const suggestions = useMemo(() => missingMemberSlots(topo, existing).filter((s) => s !== own), [topo, existing, own]);
  const trimmed = name.trim();
  const error = trimmed === "" ? null : existing.includes(trimmed) ? t("ha.act.slotNew.errExists") : slotNameError(trimmed);
  const pluginError = logical && !/^[A-Za-z0-9_]+$/.test(plugin.trim()) ? t("ha.act.slotNew.errPlugin") : null;
  const plan = trimmed && !error && !pluginError ? planCreateSlot({ name: trimmed, logical, plugin }, topo) : null;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal ha-action" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label={t("ha.act.slotNew.dialog")}>
        <h2>{t("ha.act.slotNew.dialog")}</h2>
        <p className="modal-hint">{t("ha.act.slotNew.hint")}</p>

        {suggestions.length > 0 && (
          <div className="ha-field">
            <span>{t("ha.act.slotNew.suggest")}</span>
            <span className="topo-row-actions">
              {suggestions.map((s) => (
                <button
                  key={s}
                  className="license-remove"
                  onClick={() => {
                    setName(s);
                    setLogical(false);
                  }}
                >
                  {s}
                </button>
              ))}
            </span>
          </div>
        )}

        <label className="ha-field">
          <span>{t("ha.act.slotNew.name")}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} autoComplete="off" autoFocus />
          {error && <span className="license-error">{error}</span>}
        </label>

        <div className="ha-field">
          <span>{t("ha.act.slotNew.type")}</span>
          <span className="rs-tabs" style={{ padding: 0 }}>
            <button className={logical ? "" : "active"} onClick={() => setLogical(false)}>
              {t("ha.act.slotNew.physical")}
            </button>
            <button className={logical ? "active" : ""} onClick={() => setLogical(true)}>
              {t("ha.act.slotNew.logical")}
            </button>
          </span>
        </div>

        {logical && (
          <label className="ha-field">
            <span>{t("ha.act.slotNew.plugin")}</span>
            <input value={plugin} onChange={(e) => setPlugin(e.target.value)} spellCheck={false} autoComplete="off" />
            {pluginError && <span className="license-error">{pluginError}</span>}
          </label>
        )}

        <div className="modal-actions">
          <button onClick={onClose}>{t("ha.act.cancel")}</button>
          <button className="primary" disabled={!plan} onClick={() => plan && onNext(plan)}>
            {t("ha.act.slotNew.next")}
          </button>
        </div>
      </div>
    </div>
  );
}
