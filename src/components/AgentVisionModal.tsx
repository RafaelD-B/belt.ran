import { useCallback, useEffect, useRef, useState } from "react";
import { closeSession, createSession, keychainGet } from "../api";
import { isMasked, maskRulesOf } from "../agentmask";
import { listColumns, listNamespaces, listObjects } from "../catalog";
import type { ColumnDetail } from "../catalog";
import { explainConnError } from "../dberror";
import { engineCaps } from "../enginecaps";
import { effectiveGateAccess, gateAsProfile, gateSecretKey, type Gate } from "../gates";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";

/**
 * «O que o agente enxerga»: abre uma sessão com a CREDENCIAL DO GATE (não a do dev) e mostra o que ela
 * alcança — bancos permitidos, schemas, tabelas e colunas — marcando as que o agente recebe mascaradas.
 * O resultado vale para o que o banco permite a esse usuário; a máscara é a do Gate (espelho do Rust).
 */
export function AgentVisionModal({ gate, onClose }: { gate: Gate; onClose: () => void }) {
  const databases = [...new Set([gate.database?.trim() ?? "", ...(gate.databases ?? [])].filter(Boolean))];
  const [db, setDb] = useState(databases[0] ?? "");
  const [namespaces, setNamespaces] = useState<string[] | null>(null);
  const [tables, setTables] = useState<Record<string, string[] | "loading">>({});
  const [columns, setColumns] = useState<Record<string, ColumnDetail[] | "loading">>({});
  const [error, setError] = useState<string | null>(null);
  const sid = useRef<string | null>(null);
  const rules = maskRulesOf(gate);
  const access = effectiveGateAccess(gate);
  const sql = engineCaps(gate.driver).isSql;

  const open = useCallback(async () => {
    setError(null);
    setNamespaces(null);
    setTables({});
    setColumns({});
    try {
      if (sid.current) void closeSession(sid.current).catch(() => {});
      sid.current = null;
      const pw = await keychainGet(gateSecretKey(gate.id));
      const s = await createSession({ ...gateAsProfile(gate, pw), database: db || gate.database });
      sid.current = s;
      setNamespaces(await listNamespaces(s, gate.driver));
    } catch (e) {
      setError(explainConnError(String(e)).title);
    }
  }, [gate, db]);

  useEffect(() => {
    if (sql) void open();
    return () => {
      if (sid.current) void closeSession(sid.current).catch(() => {});
      sid.current = null;
    };
  }, [open, sql]);

  const loadTables = async (ns: string) => {
    if (!sid.current || tables[ns]) return;
    setTables((m) => ({ ...m, [ns]: "loading" }));
    try {
      const objs = await listObjects(sid.current, gate.driver, ns, "tables");
      setTables((m) => ({ ...m, [ns]: objs.map((o) => o.name) }));
    } catch (e) {
      setTables((m) => ({ ...m, [ns]: [] }));
      setError(explainConnError(String(e)).title);
    }
  };
  const loadColumns = async (ns: string, table: string) => {
    const key = `${ns}\u0001${table}`;
    if (!sid.current || columns[key]) return;
    setColumns((m) => ({ ...m, [key]: "loading" }));
    try {
      const cols = await listColumns(sid.current, gate.driver, ns, table);
      setColumns((m) => ({ ...m, [key]: cols }));
    } catch {
      setColumns((m) => ({ ...m, [key]: [] }));
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal conn-modal agent-vision" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{t("gates.vision.title", { name: gate.name })}</h2>
        <p className="modal-hint">{t("gates.vision.intro")}</p>
        <div className="agent-vision-facts">
          <span className="agent-badge">{access.enabled ? t(`gates.access.${access.writes}`) : t("gates.off")}</span>
          {gate.runbookOnly && <span className="agent-badge approval-pending">{t("gates.vision.runbookOnly")}</span>}
          <span className="agent-badge">{rules.auto ? t("gates.vision.maskAuto") : t("gates.vision.maskOff")}</span>
          {rules.columns.length > 0 && <span className="agent-badge">{t("gates.vision.maskExtra", { list: rules.columns.join(", ") })}</span>}
        </div>

        {!sql ? (
          <p className="dim-text">{t("gates.vision.notSql")}</p>
        ) : (
          <>
            {databases.length > 1 && (
              <label>
                {t("gates.vision.database")}
                <select value={db} onChange={(e) => setDb(e.target.value)}>
                  {databases.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {error && <div className="test-fail">{error}</div>}
            {namespaces === null && !error && <p className="dim-text">{t("common.loading")}</p>}
            <div className="agent-vision-tree">
              {namespaces?.map((ns) => (
                <details key={ns} onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && void loadTables(ns)}>
                  <summary>{ns}</summary>
                  {tables[ns] === "loading" && <p className="dim-text">{t("common.loading")}</p>}
                  {Array.isArray(tables[ns]) && tables[ns].length === 0 && <p className="dim-text">{t("gates.vision.noTables")}</p>}
                  {Array.isArray(tables[ns]) &&
                    tables[ns].map((tb) => {
                      const key = `${ns}\u0001${tb}`;
                      const cols = columns[key];
                      return (
                        <details key={tb} className="agent-vision-table" onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && void loadColumns(ns, tb)}>
                          <summary>{tb}</summary>
                          {cols === "loading" && <p className="dim-text">{t("common.loading")}</p>}
                          {Array.isArray(cols) && (
                            <ul className="agent-vision-cols">
                              {cols.map((c) => (
                                <li key={c.name} className={isMasked(rules, c.name) ? "masked" : ""}>
                                  <code>{c.name}</code> <span className="dim-text">{c.dataType}</span>
                                  {isMasked(rules, c.name) && <span className="agent-badge approval-pending">{t("gates.vision.masked")}</span>}
                                </li>
                              ))}
                            </ul>
                          )}
                        </details>
                      );
                    })}
                </details>
              ))}
            </div>
          </>
        )}
        <div className="modal-actions">
          <div style={{ flex: 1 }} />
          <button className="primary" onClick={onClose}>{t("common.close")}</button>
        </div>
      </div>
    </div>
  );
}
