import { describe, expect, it } from "vitest";
import { perfEntries, perfSummary, perfTime } from "./perf";

describe("perf", () => {
  it("perfTime registra o tempo e devolve o resultado", async () => {
    const before = perfEntries().length;
    const v = await perfTime("teste.ok", async () => 42, "pg");
    expect(v).toBe(42);
    expect(perfEntries().length).toBe(before + 1);
    expect(perfEntries()[perfEntries().length - 1]).toMatchObject({ label: "teste.ok", info: "pg" });
  });

  it("registra mesmo quando a operação falha, e repassa o erro", async () => {
    await expect(perfTime("teste.erro", async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(perfSummary()["teste.erro"].n).toBe(1);
  });

  it("resumo agrega por rótulo", async () => {
    for (let i = 0; i < 3; i++) await perfTime("teste.agg", async () => i);
    const r = perfSummary()["teste.agg"];
    expect(r.n).toBe(3);
    expect(r.max).toBeGreaterThanOrEqual(r.avg);
  });
});
