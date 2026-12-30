import { describe, it, expect, beforeEach } from "vitest";
import { THEMES, loadTheme, monacoThemeFor, resolveTheme } from "./theme";

beforeEach(() => localStorage.clear());

describe("temas", () => {
  it("belt.ran (padrão), Grafite, Claro, Alto contraste e Sistema", () => {
    expect(THEMES.map((t) => t.id)).toEqual(["beltran", "dim", "light", "contrast", "system"]);
    expect(loadTheme()).toBe("beltran");
  });

  it("tema removido cai no mais próximo que ficou", () => {
    for (const [saved, expected] of [
      ["dracula", "beltran"],
      ["dark", "beltran"],
      ["nord", "beltran"],
      ["solarized-dark", "beltran"],
      ["monokai", "beltran"],
      ["gruvbox", "beltran"],
      ["gelo", "light"],
      ["solarized-light", "light"],
      ["light", "light"],
      ["beltran", "beltran"],
      ["contrast", "contrast"],
      ["dim", "dim"],
      ["system", "system"],
    ] as const) {
      localStorage.setItem("beltran.theme", saved);
      expect(loadTheme(), saved).toBe(expected);
    }
  });
});

describe("tema «Sistema»", () => {
  const mock = (light: boolean) =>
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (q: string) => ({ matches: q.includes("light") ? light : !light, addEventListener() {}, removeEventListener() {} }),
    });
  it("segue o SO: claro", () => {
    mock(true);
    expect(resolveTheme("system")).toBe("light");
    expect(monacoThemeFor("system")).toBe("beltran-light");
  });
  it("segue o SO: escuro", () => {
    mock(false);
    expect(resolveTheme("system")).toBe("beltran");
    expect(monacoThemeFor("system")).toBe("beltran-fusion");
  });
  it("temas fixos não dependem do SO", () => {
    mock(true);
    expect(resolveTheme("beltran")).toBe("beltran");
    expect(resolveTheme("contrast")).toBe("contrast");
    expect(monacoThemeFor("contrast")).toBe("beltran-contrast");
  });
});
