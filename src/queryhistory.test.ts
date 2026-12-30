import { describe, expect, it } from "vitest";
import { filterHistory, groupByDay, historyConnections, oneLine } from "./queryhistory";
import type { HistoryEntry } from "./history";

const h = (id: string, at: string, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id,
  profileId: "pg",
  profileName: "Produção",
  sql: `select ${id}`,
  at,
  ...extra,
});

describe("histórico de consultas", () => {
  const now = new Date(2026, 11, 5, 15, 0);
  const list = [
    h("a", new Date(2026, 11, 5, 14, 0).toISOString()),
    h("b", new Date(2026, 11, 5, 9, 0).toISOString(), { error: "boom" }),
    h("c", new Date(2026, 11, 4, 22, 0).toISOString(), { profileId: "my", profileName: "MySQL local" }),
    h("d", new Date(2026, 10, 30, 8, 0).toISOString()),
  ];

  it("agrupa por dia: Hoje, Ontem, depois a data", () => {
    const g = groupByDay(list, now);
    expect(g.map((x) => x.day)).toEqual(["today", "yesterday", "2026-11-30"]);
    expect(g[0].items.map((x) => x.id)).toEqual(["a", "b"]);
    // fora de ordem: o dia não se repete
    expect(groupByDay([list[3], list[0], list[2]], now).map((x) => x.day)).toEqual(["today", "yesterday", "2026-11-30"]);
  });

  it("recortes: com erro, por conexão e busca", () => {
    expect(filterHistory(list, { kind: "errors" }, "").map((x) => x.id)).toEqual(["b"]);
    expect(filterHistory(list, { kind: "conn", profileId: "my" }, "").map((x) => x.id)).toEqual(["c"]);
    expect(filterHistory(list, { kind: "all" }, "MYSQL").map((x) => x.id)).toEqual(["c"]);
    expect(filterHistory(list, { kind: "all" }, "select d").map((x) => x.id)).toEqual(["d"]);
  });

  it("conexões com contagem, a mais usada primeiro", () => {
    expect(historyConnections(list)).toEqual([
      { profileId: "pg", name: "Produção", count: 3 },
      { profileId: "my", name: "MySQL local", count: 1 },
    ]);
    expect(oneLine("select *\n  from x")).toBe("select * from x");
  });
});
