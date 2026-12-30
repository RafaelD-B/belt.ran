import { beforeEach, describe, expect, it } from "vitest";
import { applyDensity, readDensity, setDensity } from "./density";

describe("densidade", () => {
  beforeEach(() => {
    localStorage.clear();
    applyDensity("compact");
  });

  it("compacta é o padrão (sem atributo no <html>)", () => {
    expect(readDensity()).toBe("compact");
    expect(document.documentElement.dataset.density).toBeUndefined();
  });

  it("confortável fica salva e marca o <html>", () => {
    setDensity("comfortable");
    expect(readDensity()).toBe("comfortable");
    expect(document.documentElement.dataset.density).toBe("comfortable");
    setDensity("compact");
    expect(document.documentElement.dataset.density).toBeUndefined();
  });
});
