import { saveDbaMode } from "../dbamode";
import { LANGS, t, tx, type Lang } from "../i18n";
import { THEMES, type ThemeName } from "../theme";
import { useBlueLight } from "./BlueLight";
import { SettingsIcon } from "./Icons";
import { LicenseSection } from "./LicenseSection";
import { DBA_ENABLED, LICENSING_ENABLED } from "../features";
import { CardPicker, Section, Segmented } from "./ui/Form";

/** Amostra do tema no cartão: fundo + cor de destaque. */
const SWATCH: Record<ThemeName, { bg: string; fg: string; accent: string }> = {
  beltran: { bg: "#0d1322", fg: "#c9d4ee", accent: "#4d9fff" },
  dim: { bg: "#2c2f34", fg: "#e3e6ea", accent: "#6aa9ff" },
  light: { bg: "#ffffff", fg: "#27324a", accent: "#2563eb" },
  contrast: { bg: "#000000", fg: "#ffffff", accent: "#ffd84d" },
  system: { bg: "linear-gradient(135deg, #0d1322 50%, #ffffff 50%)", fg: "#8b96a6", accent: "#4d9fff" },
};

interface Props {
  theme: ThemeName;
  setTheme: (t: ThemeName) => void;
  lang: Lang;
  setLang: (l: Lang) => void;
  dbaMode: boolean;
  setDbaMode: (v: boolean) => void;
  onAbout: () => void;
  onClose: () => void;
}

/** Menu de Configurações (tema, idioma, modo DBA, licença e «Sobre»), no mesmo visual dos cadastros. */
export function SettingsMenu({ theme, setTheme, lang, setLang, dbaMode, setDbaMode, onAbout, onClose }: Props) {
  const [blue, setBlue] = useBlueLight();
  return (
    <>
      <div className="settings-backdrop" onClick={onClose} />
      <div className="settings-menu" role="dialog" aria-label={t("settings.title")}>
        <div className="settings-head">
          <SettingsIcon />
          <b>{t("settings.title")}</b>
        </div>

        <Section>{t("settings.theme")}</Section>
        <CardPicker
          columns={2}
          label={t("settings.theme")}
          value={theme}
          onChange={setTheme}
          options={THEMES.map((th) => ({
            value: th.id,
            label: tx(th.label),
            icon: (
              <span className="theme-swatch" style={{ background: SWATCH[th.id].bg, color: SWATCH[th.id].fg }}>
                <i style={{ background: SWATCH[th.id].accent }} />
                Aa
              </span>
            ),
          }))}
        />

        <Section>{t("settings.language")}</Section>
        <Segmented
          label={t("settings.language")}
          value={lang}
          onChange={setLang}
          options={LANGS.map((l) => ({ value: l.id, label: l.id.toUpperCase() }))}
        />

        <Section>{t("settings.blueLight")}</Section>
        <Segmented
          label={t("settings.blueLight")}
          value={blue.mode}
          onChange={(mode) => setBlue({ ...blue, mode })}
          options={[
            { value: "off", label: t("settings.blueLight.off") },
            { value: "night", label: t("settings.blueLight.night") },
            { value: "on", label: t("settings.blueLight.on") },
          ]}
        />
        {blue.mode !== "off" && (
          <Segmented
            label={t("settings.blueLight.level")}
            value={String(blue.level) as "1" | "2" | "3"}
            onChange={(l) => setBlue({ ...blue, level: Number(l) as 1 | 2 | 3 })}
            options={[
              { value: "1", label: t("settings.blueLight.l1") },
              { value: "2", label: t("settings.blueLight.l2") },
              { value: "3", label: t("settings.blueLight.l3") },
            ]}
          />
        )}
        {blue.mode === "night" && <p className="field-hint">{t("settings.blueLight.nightHint")}</p>}

        {DBA_ENABLED && (
          <>
        <Section>{t("settings.advanced")}</Section>
        <button
          type="button"
          role="switch"
          aria-checked={dbaMode}
          className={`settings-switch ${dbaMode ? "on" : ""}`}
          onClick={() => {
            setDbaMode(!dbaMode);
            saveDbaMode(!dbaMode);
          }}
        >
          <span className="switch-track">
            <span className="switch-knob" />
          </span>
          <span className="switch-text">
            <b>{t("settings.dbaMode")}</b>
            <small>{t("settings.dbaModeHint")}</small>
          </span>
        </button>
          </>
        )}

        {LICENSING_ENABLED && (
          <>
            <Section>{t("license.title")}</Section>
            <LicenseSection />
          </>
        )}

        <div className="settings-sep" />
        <button className="settings-about" onClick={onAbout}>
          {t("about.title")}
        </button>
      </div>
    </>
  );
}
