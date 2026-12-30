import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { useEffect } from "react";
import { render, cleanup, fireEvent } from "@testing-library/react";
import { useDialogs } from "./useDialogs";
import { setLang } from "../i18n";

// Frases conferidas em pt-BR.
beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));

beforeAll(() => {
  // happy-dom pode não ter clipboard — stub para observar o Copiar.
  if (!navigator.clipboard) {
    Object.defineProperty(navigator, "clipboard", { value: {}, configurable: true });
  }
  navigator.clipboard.writeText = navigator.clipboard.writeText ?? (async () => {});
});
afterEach(cleanup);

function Harness({ info }: { info: { title: string; hint?: string; raw: string } }) {
  const { showError, dialogs } = useDialogs();
  useEffect(() => {
    showError(info);
  }, [showError, info]);
  return dialogs;
}

describe("useDialogs — box de erro mostra título, dica e cru", () => {
  const info = {
    title: "O servidor recusou a conexão do seu host (regra de acesso).",
    hint: "Seu IP não está autorizado.",
    raw: 'no pg_hba.conf entry for host "1.2.3.4"',
  };

  it("renderiza título, dica e o texto cru do servidor", () => {
    const { container } = render(<Harness info={info} />);
    const modal = container.querySelector(".error-modal")!;
    expect(modal).toBeTruthy();
    expect(modal.textContent).toContain(info.title);
    expect(modal.textContent).toContain(info.hint);
    expect(modal.querySelector("pre.qerr-raw")?.textContent).toBe(info.raw);
  });

  it("botão Copiar escreve o cru no clipboard", () => {
    const spy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const { getByText } = render(<Harness info={info} />);
    fireEvent.click(getByText("Copiar"));
    expect(spy).toHaveBeenCalledWith(info.raw);
    spy.mockRestore();
  });
});
