import { useState } from "react";
import { activateLicense, licenseExpiry, removeLicense } from "../license";
import { useLicense } from "../hooks/useLicense";
import { t } from "../i18n";

/** Licença nas Configurações: estado atual + colar/ativar/remover a chave. */
export function LicenseSection() {
  const status = useLicense();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activate = async () => {
    setBusy(true);
    setError(null);
    try {
      await activateLicense(key);
      setKey("");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const lic = status.license;
  const expiry = lic ? licenseExpiry(lic) : null;

  return (
    <div className="license-box">
      {status.state === "valid" && lic ? (
        <>
          <div className="license-state ok">{t("license.active")}</div>
          <div className="field-hint">
            {lic.sub} · {lic.features.join(", ")} · {expiry ? t("license.until", { date: expiry }) : t("license.perpetual")}
          </div>
          <button type="button" className="license-remove" disabled={busy} onClick={() => void removeLicense()}>
            {t("license.remove")}
          </button>
        </>
      ) : (
        <>
          <div className={`license-state ${status.state === "none" ? "" : "warn"}`}>
            {t(status.state === "expired" ? "license.expired" : status.state === "invalid" ? "license.invalid" : "license.none")}
          </div>
          <textarea
            className="license-input"
            rows={2}
            spellCheck={false}
            placeholder="BELT1-…"
            aria-label={t("license.keyLabel")}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          {error && <div className="license-error">{error}</div>}
          <button type="button" className="primary" disabled={busy || !key.trim()} onClick={() => void activate()}>
            {busy ? t("license.activating") : t("license.activate")}
          </button>
        </>
      )}
    </div>
  );
}
