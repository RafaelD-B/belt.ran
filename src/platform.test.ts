import { describe, expect, it } from "vitest";
import { isLinux, isMac, isWindows, kbd, osName } from "./platform";

// No jsdom o SO cai na heurística (não é mac): atalhos saem no formato Ctrl+.
describe("plataforma e atalhos", () => {
  it("osName é um dos valores conhecidos", () => expect(["macos", "windows", "linux", "other"]).toContain(osName()));
  it("exatamente um predicado de SO é verdadeiro (ou nenhum, se 'other')", () => {
    const n = [isMac(), isWindows(), isLinux()].filter(Boolean).length;
    expect(n).toBe(osName() === "other" ? 0 : 1);
  });
  it("teclas F não levam modificador", () => {
    expect(kbd("F5")).toBe("F5");
    expect(kbd("F12", { shift: true })).toBe("F12");
  });
  it("atalho simples", () => expect(kbd("T")).toBe(isMac() ? "⌘T" : "Ctrl+T"));
  it("com Shift", () => expect(kbd("F", { shift: true })).toBe(isMac() ? "⇧⌘F" : "Ctrl+Shift+F"));
  it("com Alt", () => expect(kbd("K", { alt: true })).toBe(isMac() ? "⌥⌘K" : "Ctrl+Alt+K"));
  it("com Shift e Alt", () => expect(kbd("K", { alt: true, shift: true })).toBe(isMac() ? "⌥⇧⌘K" : "Ctrl+Shift+Alt+K"));
  it("tecla especial", () => expect(kbd("Enter")).toBe(isMac() ? "⌘Enter" : "Ctrl+Enter"));
});
