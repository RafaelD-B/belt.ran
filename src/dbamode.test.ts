import { describe, it, expect, beforeEach } from "vitest";
import { loadDbaMode, saveDbaMode } from "./dbamode";
import { DBA_ENABLED } from "./features";

describe("modo avançado (DBA)", () => {
  beforeEach(() => localStorage.clear());

  it("padrão desligado; com o recurso ligado, persiste a escolha", () => {
    expect(loadDbaMode()).toBe(false); // default: desligado
    saveDbaMode(true);
    expect(loadDbaMode()).toBe(DBA_ENABLED); // recurso desligado: ignora o que foi salvo
    saveDbaMode(false);
    expect(loadDbaMode()).toBe(false);
  });
});
