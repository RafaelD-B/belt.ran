import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { BlueLightOverlay } from "./BlueLight";
import { saveBlueLight } from "../bluelight";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const veil = (c: HTMLElement) => c.querySelector(".bluelight-veil") as HTMLElement | null;

describe("BlueLightOverlay", () => {
  it("desligado: não existe", () => expect(veil(render(<BlueLightOverlay />).container)).toBeNull());
  it("ligado: aparece com a cor da intensidade e sem capturar cliques", () => {
    saveBlueLight({ mode: "on", level: 3 });
    const v = veil(render(<BlueLightOverlay />).container)!;
    expect(v).not.toBeNull();
    expect(v.style.background).toContain("255, 212, 150");
    expect(v.getAttribute("aria-hidden")).toBe("true");
  });
  it("reage à mudança vinda de outro lugar (menu/outra janela)", () => {
    const { container } = render(<BlueLightOverlay />);
    expect(veil(container)).toBeNull();
    act(() => saveBlueLight({ mode: "on", level: 1 }));
    expect(veil(container)).not.toBeNull();
    act(() => saveBlueLight({ mode: "off", level: 1 }));
    expect(veil(container)).toBeNull();
  });
  it("noite: liga ao anoitecer sem recarregar", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 10, 18, 59, 30));
    saveBlueLight({ mode: "night", level: 2 });
    const { container } = render(<BlueLightOverlay />);
    expect(veil(container)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(veil(container)).not.toBeNull();
  });
  it("noite: de dia fica desligado", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 10, 14, 0));
    saveBlueLight({ mode: "night", level: 2 });
    expect(veil(render(<BlueLightOverlay />).container)).toBeNull();
  });
});
