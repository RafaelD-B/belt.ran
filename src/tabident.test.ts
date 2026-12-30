import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { tabEnvClass, tabColor } from "./tabident";

describe("tabident — ambiente vira classe", () => {
  it("production/staging viram env-prod/env-staging; dev/sem env → vazio", () => {
    expect(tabEnvClass("production")).toBe("env-prod");
    expect(tabEnvClass("staging")).toBe("env-staging");
    expect(tabEnvClass("dev")).toBe("");
    expect(tabEnvClass(undefined)).toBe("");
    expect(tabEnvClass(null)).toBe("");
  });
});

describe("tabident — cor da conexão reflete", () => {
  it("sem cor por-aba, usa a cor da conexão sobre o accent do engine", () => {
    expect(tabColor(undefined, "#4d9fff", "#bd93f9")).toBe("#4d9fff");
    // Cor por-aba, se houver, ainda tem prioridade.
    expect(tabColor("#e05c5c", "#4d9fff", "#bd93f9")).toBe("#e05c5c");
  });
});

describe("tabident — sem cor mantém engine", () => {
  it("sem cor por-aba nem da conexão → accent do engine", () => {
    expect(tabColor(undefined, undefined, "#bd93f9")).toBe("#bd93f9");
    expect(tabColor(null, null, "#bd93f9")).toBe("#bd93f9");
    expect(tabColor(undefined, undefined, undefined)).toBeUndefined();
  });
});

describe("tabident — prod vence a cor custom", () => {
  it("environment=production vira env-prod mesmo com cor de conexão definida", () => {
    // A classe de ambiente independe da cor; o CSS .tab.env-prod pinta prod por cima.
    expect(tabEnvClass("production")).toBe("env-prod");
    // (a cor calculada pode ser a custom, mas o CSS de prod sobrepõe — ver o teste de CSS)
    expect(tabColor(undefined, "#4d9fff", "#bd93f9")).toBe("#4d9fff");
  });
});

describe("tabident — CSS de env na aba", () => {
  it("App.css define .tab.env-prod/.tab.env-staging pintando a barra por token", () => {
    const css = readFileSync(resolve(process.cwd(), "src/App.css"), "utf8");
    expect(css).toMatch(/\.tab\.env-prod/);
    expect(css).toMatch(/\.tab\.env-staging/);
    // Usa tokens de ambiente, não hex solto no seletor da aba.
    const block = css.slice(css.indexOf(".tab.env-prod"));
    expect(block.slice(0, 400)).toMatch(/var\(--env-prod/);
  });
});
