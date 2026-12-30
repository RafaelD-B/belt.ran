import { ModalHead } from "./ui/Form";
import { ENGINES } from "../engines";
import { ArchiveIcon } from "./ui/icons";
import { useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { generateBackup } from "../backup";
import type { BackupResult } from "../backup";
import type { ConnectionProfile } from "../types";
import { fmtNumber, t } from "../i18n";
import { modalA11y } from "../modala11y";

interface Props {
  profile: ConnectionProfile;
  namespace: string;
  sessionId: string;
  onOpenTab: (sql: string) => void;
  onClose: () => void;
}

export function BackupModal({ profile, namespace, sessionId, onOpenTab, onClose }: Props) {
  const [includeData, setIncludeData] = useState(true);
  const [maxRows, setMaxRows] = useState(100_000);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BackupResult | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [noteIsError, setNoteIsError] = useState(false);

  const generate = async (): Promise<BackupResult | null> => {
    if (result) return result;
    setBusy(true);
    setNote(null);
    try {
      const r = await generateBackup(sessionId, profile.driver, namespace, {
        includeData,
        maxRowsPerTable: maxRows,
      });
      setResult(r);
      return r;
    } catch (e) {
      setNote(t("bkm.failed", { error: String(e) }));
      setNoteIsError(true);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const saveToFile = async () => {
    const r = await generate();
    if (!r) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const path = await save({
      defaultPath: `${namespace}-${stamp}.sql`,
      filters: [{ name: "SQL", extensions: ["sql"] }],
    });
    if (!path) return;
    await invoke("save_text_file", { path, content: r.script });
    setNote(t("bkm.savedTo", { path }));
    setNoteIsError(false);
  };

  const openInTab = async () => {
    const r = await generate();
    if (!r) return;
    onOpenTab(r.script);
    onClose();
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <ModalHead
          icon={<ArchiveIcon />}
          title={
            <>
              {t("bkm.title")}
              <span className="driver-badge">{ENGINES[profile.driver].badge}</span>
            </>
          }
          subtitle={namespace}
        />
        <p className="modal-hint">
          {t("bkm.hint", {
            objects: t(profile.driver === "postgres" ? "bkm.objectsPg" : "bkm.objectsMy"),
            data: includeData ? t("bkm.withData") : "",
          })}
        </p>

        <label className="check-row">
          <input
            type="checkbox"
            checked={includeData}
            onChange={(e) => {
              setIncludeData(e.target.checked);
              setResult(null);
            }}
          />
          {t("bkm.includeData")}
        </label>

        {includeData && (
          <label>
            {t("bkm.rowLimit")}
            <select
              value={maxRows}
              onChange={(e) => {
                setMaxRows(Number(e.target.value));
                setResult(null);
              }}
            >
              <option value={10_000}>{fmtNumber(10_000)}</option>
              <option value={100_000}>{fmtNumber(100_000)}</option>
              <option value={1_000_000}>{fmtNumber(1_000_000)}</option>
            </select>
          </label>
        )}

        {result && (
          <div className="test-ok">
            {t("bkm.generated", { kb: fmtNumber(Math.round(result.script.length / 1024)) })}
            {result.warnings.length > 0 && (
              <ul className="backup-warnings">
                {result.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {note && <div className={noteIsError ? "test-fail" : "test-ok"}>{note}</div>}

        <div className="modal-actions">
          <button onClick={onClose}>{t("common.close")}</button>
          <div style={{ flex: 1 }} />
          <button disabled={busy} onClick={() => void openInTab()}>
            {t(busy ? "bkm.generating" : "bkm.openInTab")}
          </button>
          <button className="primary" disabled={busy} onClick={() => void saveToFile()}>
            {t(busy ? "bkm.generating" : "bkm.saveFile")}
          </button>
        </div>
      </div>
    </div>
  );
}
