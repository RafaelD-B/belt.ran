import { ModalHead } from "./ui/Form";
import { DiffIcon } from "./ui/icons";
import { useMemo, useState } from "react";
import { listColumns, listObjects, pgTableScriptParts } from "../catalog";
import { getDefinition } from "../catalog";
import type { ConnectionProfile } from "../types";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";

interface Side {
  profileId: string;
  namespace: string;
}

interface Props {
  profiles: ConnectionProfile[];
  explorerSessions: Record<string, string>;
  namespacesByProfile: Record<string, string[]>;
  onOpenSql: (profile: ConnectionProfile, sql: string) => void;
  onClose: () => void;
}

interface TableColumns {
  columns: Map<string, string>; // nome -> tipo
}

interface DiffReport {
  onlyInSource: string[];
  onlyInTarget: string[];
  columnDiffs: Array<{ table: string; onlySource: string[]; onlyTarget: string[]; typeChanged: string[] }>;
}

async function snapshot(
  sessionId: string,
  driver: ConnectionProfile["driver"],
  ns: string,
): Promise<Map<string, TableColumns>> {
  const tables = await listObjects(sessionId, driver, ns, "tables");
  const out = new Map<string, TableColumns>();
  for (const t of tables) {
    const cols = await listColumns(sessionId, driver, ns, t.name);
    out.set(t.name, { columns: new Map(cols.map((c) => [c.name, c.dataType])) });
  }
  return out;
}

export function SchemaDiffModal({
  profiles,
  explorerSessions,
  namespacesByProfile,
  onOpenSql,
  onClose,
}: Props) {
  const connected = profiles.filter((p) => explorerSessions[p.id]);
  const [source, setSource] = useState<Side>({
    profileId: connected[0]?.id ?? "",
    namespace: namespacesByProfile[connected[0]?.id ?? ""]?.[0] ?? "public",
  });
  const [target, setTarget] = useState<Side>({
    profileId: connected[0]?.id ?? "",
    namespace: namespacesByProfile[connected[0]?.id ?? ""]?.[1] ?? "public",
  });
  const [report, setReport] = useState<DiffReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const srcProfile = useMemo(
    () => profiles.find((p) => p.id === source.profileId),
    [profiles, source],
  );
  const tgtProfile = useMemo(
    () => profiles.find((p) => p.id === target.profileId),
    [profiles, target],
  );

  const sidePicker = (side: Side, set: (s: Side) => void, label: string) => (
    <div className="diff-side">
      <b>{label}</b>
      <select
        value={side.profileId}
        onChange={(e) =>
          set({
            profileId: e.target.value,
            namespace: namespacesByProfile[e.target.value]?.[0] ?? "public",
          })
        }
      >
        {connected.map((p) => (
          <option key={p.id} value={p.id}>{p.name}</option>
        ))}
      </select>
      <select value={side.namespace} onChange={(e) => set({ ...side, namespace: e.target.value })}>
        {(namespacesByProfile[side.profileId] ?? []).map((n) => (
          <option key={n} value={n}>{n}</option>
        ))}
      </select>
    </div>
  );

  const runDiff = async () => {
    if (!srcProfile || !tgtProfile) return;
    setBusy(true);
    setError(null);
    try {
      const srcSnap = await snapshot(
        explorerSessions[source.profileId],
        srcProfile.driver,
        source.namespace,
      );
      const tgtSnap = await snapshot(
        explorerSessions[target.profileId],
        tgtProfile.driver,
        target.namespace,
      );
      const onlyInSource = [...srcSnap.keys()].filter((t) => !tgtSnap.has(t)).sort();
      const onlyInTarget = [...tgtSnap.keys()].filter((t) => !srcSnap.has(t)).sort();
      const columnDiffs: DiffReport["columnDiffs"] = [];
      for (const [table, src] of srcSnap) {
        const tgt = tgtSnap.get(table);
        if (!tgt) continue;
        const onlySource = [...src.columns.keys()].filter((c) => !tgt.columns.has(c));
        const onlyTarget = [...tgt.columns.keys()].filter((c) => !src.columns.has(c));
        const typeChanged = [...src.columns.entries()]
          .filter(([c, t]) => tgt.columns.has(c) && tgt.columns.get(c) !== t)
          .map(([c, t]) => `${c}: ${tgt.columns.get(c)} → ${t}`);
        if (onlySource.length || onlyTarget.length || typeChanged.length) {
          columnDiffs.push({ table, onlySource, onlyTarget, typeChanged });
        }
      }
      setReport({ onlyInSource, onlyInTarget, columnDiffs });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  // Migração: leva o ALVO ao estado da ORIGEM (cria tabelas/colunas faltantes).
  const generateMigration = async () => {
    if (!report || !srcProfile || !tgtProfile) return;
    const q = tgtProfile.driver === "postgres" ? '"' : "`";
    const qid = (n: string) => `${q}${n}${q}`;
    const stmts: string[] = [
      `-- ${t("sdiff.migrationHeader", { target: `${tgtProfile.name}.${target.namespace}`, source: `${srcProfile.name}.${source.namespace}` })}`,
      "",
    ];
    const srcSession = explorerSessions[source.profileId];

    for (const table of report.onlyInSource) {
      if (srcProfile.driver === "postgres") {
        const parts = await pgTableScriptParts(srcSession, source.namespace, table);
        stmts.push(parts.create.replace(`"${source.namespace}".`, `"${target.namespace}".`));
        stmts.push(...parts.foreignKeys, ...parts.indexes, "");
      } else {
        const ddl = await getDefinition(srcSession, "mysql", source.namespace, "tables", {
          name: table,
          display: table,
          canSelect: true,
          canColumns: true,
          canDefinition: true,
        });
        stmts.push(ddl.replace(/;?\s*$/, ";"), "");
      }
    }
    for (const cd of report.columnDiffs) {
      const cols = await listColumns(srcSession, srcProfile.driver, source.namespace, cd.table);
      const byName = new Map(cols.map((c) => [c.name, c]));
      for (const col of cd.onlySource) {
        const c = byName.get(col);
        if (!c) continue;
        stmts.push(
          `ALTER TABLE ${qid(target.namespace)}.${qid(cd.table)} ADD COLUMN ${qid(col)} ${c.dataType}${c.nullable ? "" : " NOT NULL"};`,
        );
      }
    }
    onOpenSql(tgtProfile, stmts.join("\n") + "\n");
    onClose();
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal designer-modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <ModalHead icon={<DiffIcon />} title={t("sdiff.title")} />
        {connected.length === 0 ? (
          <p className="modal-hint">{t("sdiff.needConnection")}</p>
        ) : (
          <>
            <div className="diff-sides">
              {sidePicker(source, setSource, t("sdiff.source"))}
              <span className="diff-arrow">→</span>
              {sidePicker(target, setTarget, t("sdiff.target"))}
            </div>
            <div className="modal-actions" style={{ margin: "8px 0" }}>
              <button className="primary" disabled={busy} onClick={() => void runDiff()}>
                {t(busy ? "sdiff.comparing" : "sdiff.compare")}
              </button>
            </div>
            {error && <div className="test-fail">{error}</div>}
            {report && (
              <div className="diff-report">
                <div>
                  <b className="diff-add">{t("sdiff.onlySource")}</b>{" "}
                  {report.onlyInSource.join(", ") || "—"}
                </div>
                <div>
                  <b className="diff-del">{t("sdiff.onlyTarget")}</b>{" "}
                  {report.onlyInTarget.join(", ") || "—"}
                </div>
                {report.columnDiffs.map((cd) => (
                  <div key={cd.table} className="diff-table">
                    <b>{cd.table}</b>
                    {cd.onlySource.length > 0 && (
                      <div className="diff-add">{t("sdiff.addColumns", { cols: cd.onlySource.join(", ") })}</div>
                    )}
                    {cd.onlyTarget.length > 0 && (
                      <div className="diff-del">{t("sdiff.extraColumns", { cols: cd.onlyTarget.join(", ") })}</div>
                    )}
                    {cd.typeChanged.length > 0 && (
                      <div className="diff-chg">{t("sdiff.typeChanges", { types: cd.typeChanged.join("; ") })}</div>
                    )}
                  </div>
                ))}
                {report.onlyInSource.length === 0 &&
                  report.onlyInTarget.length === 0 &&
                  report.columnDiffs.length === 0 && (
                    <div className="test-ok">{t("sdiff.identical")}</div>
                  )}
              </div>
            )}
          </>
        )}
        <div className="modal-actions">
          <button onClick={onClose}>{t("common.close")}</button>
          <div style={{ flex: 1 }} />
          {report &&
            (report.onlyInSource.length > 0 ||
              report.columnDiffs.some((c) => c.onlySource.length > 0)) && (
              <button className="primary" onClick={() => void generateMigration()}>
                {t("sdiff.generate")}
              </button>
            )}
        </div>
      </div>
    </div>
  );
}
