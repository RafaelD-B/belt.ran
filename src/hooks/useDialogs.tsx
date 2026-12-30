import { useCallback, useEffect, useState } from "react";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";
import { WarnIcon } from "../components/Icons";
import { formatRawError } from "../dberror";

interface PromptState {
  title: string;
  value: string;
  placeholder?: string;
  confirmLabel: string;
  allowEmpty?: boolean;
  onConfirm: (value: string) => void;
  onCancel?: () => void;
}

interface ConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  /** Segunda ação (escolha entre duas): rótulo do botão secundário. */
  altLabel?: string;
  /** "ok" = botão principal · "alt" = secundário · "cancel" = Esc/fundo/Cancelar. */
  resolve: (choice: "ok" | "alt" | "cancel") => void;
}

interface PickState {
  title: string;
  message: string;
  options: string[];
  resolve: (index: number | null) => void;
}

interface ErrorState {
  title: string;
  hint?: string;
  /** Texto cru do servidor — sempre mostrado, para o usuário ver a causa real. */
  raw: string;
}

/**
 * Diálogos in-app (texto e confirmação) no estilo do app — substituem
 * window.prompt/confirm, que não funcionam de forma confiável no webview do
 * Tauri. Retorna as funções de abertura e o elemento a renderizar.
 */
export function useDialogs() {
  const [promptState, setPromptState] = useState<PromptState | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [errorState, setErrorState] = useState<ErrorState | null>(null);
  const [pickState, setPickState] = useState<PickState | null>(null);

  /** Box modal de erro (ex.: falha de conexão): título + dica + o cru do servidor. */
  const showError = useCallback((info: ErrorState) => setErrorState(info), []);

  // Fecha o box de erro no Esc (backdrop já fecha no clique).
  useEffect(() => {
    if (!errorState) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setErrorState(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [errorState]);

  /** Confirmação sim/não (Promise) — usada no fluxo de execução. */
  const askConfirm = useCallback(
    (title: string, message: string, opts?: { confirmLabel?: string; danger?: boolean }) =>
      new Promise<boolean>((resolve) =>
        setConfirmState({
          title,
          message,
          confirmLabel: opts?.confirmLabel ?? t("toolbar.run"),
          danger: opts?.danger,
          resolve: (c) => resolve(c === "ok"),
        }),
      ),
    [],
  );

  /** Escolha entre duas ações. Esc, fundo e Cancelar resolvem `null` (não
   *  escolhe nenhuma): nunca uma ação destrutiva por acidente. */
  const askChoice = useCallback(
    (title: string, message: string, labels: { primary: string; secondary: string }) =>
      new Promise<"primary" | "secondary" | null>((resolve) =>
        setConfirmState({
          title,
          message,
          confirmLabel: labels.primary,
          altLabel: labels.secondary,
          resolve: (c) => resolve(c === "ok" ? "primary" : c === "alt" ? "secondary" : null),
        }),
      ),
    [],
  );

  /** Escolha de UMA opção numa lista (ex.: a tabela-alvo da edição num JOIN). Esc, fundo e
   *  Cancelar resolvem `null`: nada é escolhido por acidente. */
  const askPick = useCallback(
    (title: string, message: string, options: string[]) =>
      new Promise<number | null>((resolve) => setPickState({ title, message, options, resolve })),
    [],
  );

  /** Entrada de texto (Promise) — resolve com o texto ou null se cancelado. */
  const askTextAsync = useCallback(
    (title: string, placeholder?: string) =>
      new Promise<string | null>((resolve) =>
        setPromptState({
          title,
          value: "",
          placeholder,
          confirmLabel: t("common.ok"),
          allowEmpty: true,
          onConfirm: (v) => resolve(v),
          onCancel: () => resolve(null),
        }),
      ),
    [],
  );

  /** Entrada de texto por callback (não exige valor não-vazio via allowEmpty). */
  const askText = useCallback(
    (
      title: string,
      initial: string,
      onConfirm: (value: string) => void,
      opts?: { placeholder?: string; confirmLabel?: string },
    ) =>
      setPromptState({
        title,
        value: initial,
        placeholder: opts?.placeholder,
        confirmLabel: opts?.confirmLabel ?? t("common.save"),
        onConfirm,
      }),
    [],
  );

  const dialogs = (
    <>
      {promptState && (
        <div
          className="modal-backdrop"
          onMouseDown={() => {
            promptState.onCancel?.();
            setPromptState(null);
          }}
        >
          <div className="modal prompt-modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
            <h2>{promptState.title}</h2>
            <input
              autoFocus
              value={promptState.value}
              placeholder={promptState.placeholder}
              onChange={(e) =>
                setPromptState((s) => (s ? { ...s, value: e.target.value } : s))
              }
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const v = promptState.value.trim();
                  if (v || promptState.allowEmpty) promptState.onConfirm(v);
                  else return;
                  setPromptState(null);
                }
                if (e.key === "Escape") {
                  promptState.onCancel?.();
                  setPromptState(null);
                }
              }}
            />
            <div className="modal-actions">
              <button
                onClick={() => {
                  promptState.onCancel?.();
                  setPromptState(null);
                }}
              >
                {t("toolbar.cancel")}
              </button>
              <button
                className="primary"
                onClick={() => {
                  const v = promptState.value.trim();
                  if (!v && !promptState.allowEmpty) return;
                  promptState.onConfirm(v);
                  setPromptState(null);
                }}
              >
                {promptState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
      {confirmState && (
        <div
          className="modal-backdrop"
          onMouseDown={() => {
            confirmState.resolve("cancel");
            setConfirmState(null);
          }}
        >
          <div className="modal prompt-modal" ref={modalA11y} role="alertdialog" onMouseDown={(e) => e.stopPropagation()}>
            <h2>{confirmState.title}</h2>
            <p className="confirm-message">{confirmState.message}</p>
            <div className="modal-actions">
              <button
                onClick={() => {
                  confirmState.resolve("cancel");
                  setConfirmState(null);
                }}
              >
                {t("toolbar.cancel")}
              </button>
              {confirmState.altLabel && (
                <button
                  onClick={() => {
                    confirmState.resolve("alt");
                    setConfirmState(null);
                  }}
                >
                  {confirmState.altLabel}
                </button>
              )}
              <button
                className={confirmState.danger ? "danger" : "primary"}
                autoFocus
                onClick={() => {
                  confirmState.resolve("ok");
                  setConfirmState(null);
                }}
              >
                {confirmState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
      {pickState && (
        <div
          className="modal-backdrop"
          onMouseDown={() => {
            pickState.resolve(null);
            setPickState(null);
          }}
        >
          <div className="modal prompt-modal" ref={modalA11y} role="dialog" onMouseDown={(e) => e.stopPropagation()}>
            <h2>{pickState.title}</h2>
            <p className="confirm-message">{pickState.message}</p>
            <div className="pick-options">
              {pickState.options.map((o, i) => (
                <button
                  key={o}
                  className={i === 0 ? "primary" : undefined}
                  autoFocus={i === 0}
                  onClick={() => {
                    pickState.resolve(i);
                    setPickState(null);
                  }}
                >
                  {o}
                </button>
              ))}
            </div>
            <div className="modal-actions">
              <button
                onClick={() => {
                  pickState.resolve(null);
                  setPickState(null);
                }}
              >
                {t("toolbar.cancel")}
              </button>
            </div>
          </div>
        </div>
      )}
      {errorState && (
        <div className="modal-backdrop" onMouseDown={() => setErrorState(null)}>
          <div
            className="modal error-modal"
            ref={modalA11y}
            onMouseDown={(e) => e.stopPropagation()}
            role="alertdialog"
            aria-label={t("connerr.fallback")}
          >
            <h2><WarnIcon size={16} /> {errorState.title}</h2>
            {errorState.hint && <p className="confirm-message">{errorState.hint}</p>}
            <pre className="qerr-raw">{formatRawError(errorState.raw)}</pre>
            <div className="modal-actions">
              <button
                onClick={() => void navigator.clipboard?.writeText(errorState.raw)}
              >
                {t("conn.modal.copy")}
              </button>
              <button className="primary" autoFocus onClick={() => setErrorState(null)}>
                {t("common.close")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );

  return { askText, askTextAsync, askConfirm, askChoice, askPick, showError, dialogs };
}
