import type { UpdateInfo, UpdateStatus } from "../hooks/useAppUpdate";
import { t } from "../i18n";
import { CloseIcon, UpdateIcon } from "./Icons";

interface Props {
  status: UpdateStatus;
  info: UpdateInfo | null;
  progress: number;
  error: string | null;
  dismissed: boolean;
  /** App que não se atualiza sozinho (Linux .deb/.rpm): o botão leva à página de download. */
  manual?: boolean;
  onInstall: () => void;
  onDismiss: () => void;
}

/** Toast discreto de nova versão: baixar/instalar (relança o app ao fim). */
export function UpdateBanner({ status, info, progress, error, dismissed, manual = false, onInstall, onDismiss }: Props) {
  if (dismissed || status === "idle" || !info) return null;
  const busy = status === "downloading" || status === "installing";
  const pct = Math.round(progress * 100);

  return (
    <div className="update-toast">
      <div className="update-toast-body">
        <span className="update-toast-title"><UpdateIcon /> {t("update.newVersion", { version: info.version })}</span>
        <span className="update-toast-sub">
          {status === "error"
            ? error ?? t("update.failed")
            : status === "downloading"
              ? t("update.downloading", { pct })
              : status === "installing"
                ? t("update.installing")
                : t(manual ? "update.manual" : "update.current", { version: info.currentVersion })}
        </span>
        {status === "downloading" && (
          <div className="update-progress">
            <div className="update-progress-bar" style={{ width: `${pct}%` }} />
          </div>
        )}
      </div>
      <div className="update-toast-actions">
        {status !== "installing" && (
          <button className="primary" disabled={busy} onClick={onInstall}>
            {t(status === "error" ? "update.retry" : busy ? "update.downloadingShort" : manual ? "update.download" : "about.install")}
          </button>
        )}
        {!busy && (
          <button className="update-toast-close" title={t("update.later")} aria-label={t("update.later")} onClick={onDismiss}>
            <CloseIcon />
          </button>
        )}
      </div>
    </div>
  );
}
