// Peças de formulário compartilhadas: o visual do cadastro de conexões/Gates (cabeçalho com ícone,
// seções, engines em cartões, botões segmentados e cartões de escolha). As classes `driver-*`,
// `conn-section-title` e `env-seg` são as mesmas de antes: telas e testes que dependem delas seguem iguais.

import { Fragment } from "react";
import type { ReactNode } from "react";
import { ENGINES, driversByTier } from "../../engines";
import { t } from "../../i18n";
import type { DriverKind } from "../../types";
import { EngineIcon } from "../Icons";

export type Tone = "ok" | "warn" | "danger";

/** Cabeçalho do modal: selo com ícone + título + uma linha de contexto. */
export function ModalHead({ icon, title, subtitle }: { icon: ReactNode; title: ReactNode; subtitle?: ReactNode }) {
  return (
    <div className="form-head">
      <span className="form-head-ic">{icon}</span>
      <div>
        <h2>{title}</h2>
        {subtitle && <p className="dim-text">{subtitle}</p>}
      </div>
    </div>
  );
}

/** Título de seção (a linha com o texto em caixa-alta). */
export function Section({ children }: { children: ReactNode }) {
  return <div className="conn-section-title">{children}</div>;
}

/** Campo com rótulo que não é um `<label>` (para grupos de botões). */
export function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="ui-field">
      <span className="ui-field-label">{label}</span>
      {children}
    </div>
  );
}

export function Hint({ children, warn }: { children: ReactNode; warn?: boolean }) {
  return <p className={`ui-hint ${warn ? "warn" : ""}`}>{children}</p>;
}

/** Engines em cartões com ícone: os de vitrine primeiro, os demais sob «Mais engines». */
export function EnginePicker({
  value,
  onPick,
  locked = false,
  lockedHint,
}: {
  value: DriverKind;
  onPick: (d: DriverKind) => void;
  /** Só o engine atual fica habilitado (edição: o engine não muda depois de criado). */
  locked?: boolean;
  lockedHint?: string;
}) {
  const tiers = driversByTier();
  return (
    <>
      {(["flagship", "supported"] as const).map((tier) => {
        const list = tiers[tier].filter((d) => !ENGINES[d].hidden || d === value);
        if (list.length === 0) return null;
        return (
          <Fragment key={tier}>
            {tier === "supported" && (
              <div className="driver-tier-label" title={t("conn.modal.enginesMoreHint")}>
                {t("conn.modal.enginesMore")}
              </div>
            )}
            <div className="driver-grid">
              {list.map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`driver-card ${value === d ? "active" : ""}`}
                  disabled={locked && value !== d}
                  title={locked ? lockedHint : undefined}
                  onClick={() => onPick(d)}
                >
                  <EngineIcon driver={d} />
                  <span>{ENGINES[d].label}</span>
                </button>
              ))}
            </div>
          </Fragment>
        );
      })}
    </>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  tone?: Tone;
}

/** Botões lado a lado, um selecionado (ex.: ambiente, idioma). `tone` pinta a bolinha e o realce. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  compact = false,
}: {
  value: T;
  onChange: (v: T) => void;
  options: SegmentedOption<T>[];
  label: string;
  /** Versão baixa, para linhas dentro de listas. */
  compact?: boolean;
}) {
  return (
    <div className={`env-seg ${compact ? "compact" : ""}`} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={`env-seg-btn ${o.tone ? `tone-${o.tone}` : ""} ${value === o.value ? "active" : ""}`}
          onClick={() => onChange(o.value)}
        >
          {o.tone && <span className="env-dot" />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export interface CardOption<T extends string> {
  value: T;
  label: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  tone?: Tone;
  disabled?: boolean;
  title?: string;
}

/** Cartões de escolha com título e explicação (política de escrita, conexão a usar…). */
export function CardPicker<T extends string>({
  value,
  onChange,
  options,
  label,
  columns = 3,
}: {
  value: T | null;
  onChange: (v: T) => void;
  options: CardOption<T>[];
  label: string;
  columns?: 1 | 2 | 3;
}) {
  return (
    <div className={`card-picker cols-${columns}`} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          disabled={o.disabled}
          title={o.title}
          className={`pick-card ${o.tone ? `tone-${o.tone}` : ""} ${o.icon ? "has-icon" : ""} ${value === o.value ? "active" : ""}`}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          <span className="pick-text">
            <span className="pick-title">
              {o.tone && <span className="pick-dot" />}
              <span className="pick-name">{o.label}</span>
            </span>
            {o.hint && <span className="pick-hint">{o.hint}</span>}
          </span>
        </button>
      ))}
    </div>
  );
}

/** Botão ligável (PK, NULL, AUTO…): o estado fica à vista sem precisar de checkbox. */
export function ToggleChip({
  on,
  onClick,
  children,
  title,
  disabled,
  tone,
}: {
  on: boolean;
  onClick: () => void;
  children: ReactNode;
  title?: string;
  disabled?: boolean;
  tone?: Tone;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      title={title}
      disabled={disabled}
      className={`chip-toggle ${tone ? `tone-${tone}` : ""} ${on ? "on" : ""}`}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
