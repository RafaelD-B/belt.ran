import { useEffect, useState } from "react";
import type { UpdateStatus, UpdateInfo } from "../hooks/useAppUpdate";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";

interface Props {
  onClose: () => void;
  updateStatus: UpdateStatus;
  updateInfo: UpdateInfo | null;
  onCheckUpdates: () => void;
  onInstallUpdate: () => void;
  /** App que não se atualiza sozinho (Linux .deb/.rpm): o botão leva à página de download. */
  manual?: boolean;
}

/** Sobre o belt.ran: propriedade/autoria, licença, avisos de terceiros e
 *  verificação de atualizações. As atribuições ficam embutidas (viajam dentro do
 *  app), cumprindo as licenças MIT/OFL que exigem o aviso em todas as cópias. */
export function AboutModal({ onClose, updateStatus, updateInfo, onCheckUpdates, onInstallUpdate, manual = false }: Props) {
  const [version, setVersion] = useState<string>("");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { getVersion } = await import("@tauri-apps/api/app");
        const v = await getVersion();
        if (!cancelled) setVersion(v);
      } catch {
        // fora do Tauri (dev/browser): sem versão nativa
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Componentes de terceiros que exigem (ou merecem) aviso explícito.
  const thirdParty: Array<{ name: string; license: string; note?: string }> = [
    { name: "JetBrains Mono (font)", license: "OFL-1.1", note: "© 2020 The JetBrains Mono Project Authors" },
    { name: "Monaco Editor", license: "MIT", note: "© Microsoft" },
    { name: "Tauri", license: "MIT / Apache-2.0" },
    { name: "React", license: "MIT", note: "© Meta" },
  ];

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal about-modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label={t("about.title")}>
        <div className="about-head">
          <h2>
            belt<span className="about-dot">.</span>ran
          </h2>
          {version && <span className="about-version">v{version}</span>}
        </div>
        <p className="modal-hint">{t("about.tagline")}</p>

        <section className="about-sec">
          <h3>{t("about.updates")}</h3>
          <div className="about-update">
            {updateStatus === "available" ? (
              <>
                <span className="about-upd-new">
                  {t("about.newVersion", { version: updateInfo?.version ? ` (v${updateInfo.version})` : "" })}
                </span>
                <button className="primary" onClick={onInstallUpdate}>
                  {t(manual ? "update.download" : "about.install")}
                </button>
              </>
            ) : updateStatus === "downloading" || updateStatus === "installing" ? (
              <span className="about-muted">
                {t(updateStatus === "downloading" ? "about.downloading" : "about.installing")}
              </span>
            ) : (
              <>
                <span className="about-muted">
                  {updateStatus === "checking"
                    ? t("about.checking")
                    : updateStatus === "uptodate"
                      ? t("about.upToDate")
                      : updateStatus === "error"
                        ? t("about.checkFailed")
                        : t("about.checkPrompt")}
                </span>
                <button onClick={onCheckUpdates} disabled={updateStatus === "checking"}>
                  {t("palette.cmd.checkUpdates")}
                </button>
              </>
            )}
          </div>
        </section>

        <section className="about-sec">
          <h3>{t("about.ownership")}</h3>
          <p>
            Copyright © 2026 <b>Rafael Duarte Beltran</b>. {t("about.rights")}
          </p>
          <p className="about-muted">
            {t("about.license")}
          </p>
        </section>

        <section className="about-sec">
          <h3>{t("about.thirdParty")}</h3>
          <ul className="about-list">
            {thirdParty.map((tp) => (
              <li key={tp.name}>
                <span className="about-tp-name">{tp.name}</span>
                <span className="about-tp-lic">{tp.license}</span>
                {tp.note && <span className="about-tp-note">{tp.note}</span>}
              </li>
            ))}
          </ul>
          <p className="about-muted">
            {t("about.depsNote")} (<code>THIRD-PARTY-NOTICES.md</code>, <code>LICENSES-FULL.md</code>).
          </p>
        </section>

        <div className="about-actions">
          <button className="primary" onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
