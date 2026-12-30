import { describe, expect, it } from "vitest";
import { GATE_TEMPLATES, templateById, templatePatch, templateWrites } from "./gatetemplates";

describe("modelos de Gate", () => {
  it("tem analista, suporte, dev e personalizado (este por último)", () => {
    expect(GATE_TEMPLATES.map((t) => t.id)).toEqual(["analyst", "support", "dev", "custom"]);
  });
  it("analista: só leitura com limites", () => {
    expect(templateWrites("analyst", "dev")).toBe("block");
    expect(templatePatch("analyst")).toEqual({ timeoutSecs: 60, maxQueriesPerHour: 200, maxRowsPerHour: 200_000 });
  });
  it("suporte: pergunta antes de escrever", () => expect(templateWrites("support", "dev")).toBe("approve"));
  it("dev: escrita livre em dev e staging", () => {
    expect(templateWrites("dev", "dev")).toBe("allow");
    expect(templateWrites("dev", "staging")).toBe("allow");
  });
  it("dev em produção nunca tem escrita livre: vira «aprovar»", () => expect(templateWrites("dev", "production")).toBe("approve"));
  it("personalizado não preenche nada e fica só-leitura", () => {
    expect(templatePatch("custom")).toEqual({});
    expect(templateWrites("custom", "dev")).toBe("block");
  });
  it("dev não impõe limites por hora", () => {
    const p = templatePatch("dev");
    expect(p.maxQueriesPerHour).toBeUndefined();
    expect(p.timeoutSecs).toBe(120);
  });
  it("id desconhecido cai no personalizado", () => expect(templateById("xyz" as never).id).toBe("custom"));
  it("os limites do suporte são mais apertados que os do analista", () => {
    expect(templatePatch("support").maxQueriesPerHour!).toBeLessThan(templatePatch("analyst").maxQueriesPerHour!);
    expect(templatePatch("support").maxRowsPerHour!).toBeLessThan(templatePatch("analyst").maxRowsPerHour!);
  });
});
