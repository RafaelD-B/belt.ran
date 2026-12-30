import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { ConnectingNotice, SLOW_CONNECT_S } from "./ConnectingNotice";
import { setLang } from "../i18n";

beforeEach(() => {
  setLang("pt");
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ConnectingNotice", () => {
  it("mostra a conexão e o tempo correndo", () => {
    const { container } = render(<ConnectingNotice name="erp-prod" since={Date.now()} onCancel={() => {}} />);
    expect(container.textContent).toContain("«erp-prod»");
    expect(container.textContent).toContain("0 s");
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(container.textContent).toContain("3 s");
  });

  it("só depois de um tempo sugere conferir rede/VPN", () => {
    const { container } = render(<ConnectingNotice name="x" since={Date.now()} onCancel={() => {}} />);
    expect(container.textContent).not.toMatch(/VPN/);
    act(() => {
      vi.advanceTimersByTime((SLOW_CONNECT_S + 1) * 1000);
    });
    expect(container.textContent).toMatch(/VPN/);
  });

  it("Cancelar chama o callback", () => {
    const onCancel = vi.fn();
    const { getByText } = render(<ConnectingNotice name="x" since={Date.now()} onCancel={onCancel} />);
    fireEvent.click(getByText("Cancelar"));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
