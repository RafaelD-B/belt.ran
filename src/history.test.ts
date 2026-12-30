import { beforeEach, describe, expect, it } from "vitest";
import { addHistory, clearHistory, deleteHistoryBefore, loadHistory } from "./history";

const base = { profileId: "p1", profileName: "Loja", sql: "select 1" };

describe("histórico de consultas", () => {
  beforeEach(() => localStorage.clear());

  it("começa vazio", () => expect(loadHistory()).toEqual([]));
  it("grava com id e data e devolve a lista nova", () => {
    const l = addHistory(base);
    expect(l).toHaveLength(1);
    expect(l[0].id).toMatch(/[0-9a-f-]{36}/);
    expect(Number.isNaN(Date.parse(l[0].at))).toBe(false);
  });
  it("a mais recente vem primeiro", () => {
    addHistory({ ...base, sql: "a" });
    expect(addHistory({ ...base, sql: "b" }).map((e) => e.sql)).toEqual(["b", "a"]);
  });
  it("persiste entre leituras", () => {
    addHistory(base);
    expect(loadHistory()).toHaveLength(1);
  });
  it("guarda tempo, linhas e erro", () => {
    const [e] = addHistory({ ...base, elapsedMs: 12, rows: 3, error: "x" });
    expect([e.elapsedMs, e.rows, e.error]).toEqual([12, 3, "x"]);
  });
  it("limita a 200 entradas, descartando as mais antigas", () => {
    for (let i = 0; i < 205; i++) addHistory({ ...base, sql: `q${i}` });
    const l = loadHistory();
    expect(l).toHaveLength(200);
    expect(l[0].sql).toBe("q204");
    expect(l[199].sql).toBe("q5");
  });
  it("JSON corrompido vira lista vazia", () => {
    localStorage.setItem("beltran.history", "{nao-json");
    expect(loadHistory()).toEqual([]);
  });
  it("limpar remove tudo", async () => {
    addHistory(base);
    expect(await clearHistory()).toEqual([]);
    expect(loadHistory()).toEqual([]);
  });
  it("apagar as mais antigas que uma data", async () => {
    localStorage.setItem(
      "beltran.history",
      JSON.stringify([
        { id: "n", profileId: "p1", profileName: "Loja", sql: "nova", at: "2026-12-05T10:00:00.000Z" },
        { id: "v", profileId: "p1", profileName: "Loja", sql: "velha", at: "2026-10-01T10:00:00.000Z" },
      ]),
    );
    const r = await deleteHistoryBefore(new Date("2026-11-01T00:00:00.000Z"));
    expect(r.removed).toBe(1);
    expect(r.list.map((h) => h.id)).toEqual(["n"]);
    expect(loadHistory().map((h) => h.id)).toEqual(["n"]);
  });
});
