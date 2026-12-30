import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setLang } from "./i18n";
import { clusterChips, mapColumns, mapLanes, nodeTone, roleLabel, splitActions } from "./topomap";
import type { HaPlan } from "./haactions";
import type { HaNode, Topo } from "./topoload";

const node = (name: string, role: HaNode["role"], extra: Partial<HaNode> = {}): HaNode => ({
  name,
  role,
  state: "running",
  healthy: true,
  lag: 0,
  local: false,
  ...extra,
});
const topo = (extra: Partial<Topo>): Topo => ({ kind: "none", role: "primary", self: [], nodes: [], lagUnit: "bytes", notices: [], sections: [], ...extra });
const plan = (id: string, danger = false): HaPlan => ({ id, title: id, short: id, summary: "", confirmWord: id, steps: [], warnings: [], danger });

beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));

describe("mapa da topologia", () => {
  it("papel no vocabulário de cada motor", () => {
    expect(roleLabel("patroni", node("pg1", "primary"))).toBe("Líder");
    expect(roleLabel("ag", node("sql2", "replica"))).toBe("Secundária");
    expect(roleLabel("group", node("mysql1", "primary"))).toBe("Primário");
    expect(roleLabel("mysql", node("m", "primary"))).toBe("Origem");
    expect(roleLabel("group", node("mysql2", "?", { state: "OFFLINE" }))).toBe("OFFLINE");
  });

  it("estado visual: saudável, recuperando (atenção) ou fora", () => {
    expect(nodeTone(node("a", "replica"))).toBe("ok");
    expect(nodeTone(node("a", "replica", { healthy: false, state: "RECOVERING" }))).toBe("warn");
    expect(nodeTone(node("a", "replica", { healthy: false, state: "stopped" }))).toBe("bad");
    expect(nodeTone(node("a", "replica", { facts: [{ label: "bancos", value: "1 suspenso(s)", tone: "bad" }] }))).toBe("warn");
  });

  it("botão principal é a 1ª ação não destrutiva; destrutivas só no menu", () => {
    expect(splitActions([plan("switch"), plan("reinit", true)])).toEqual({ main: plan("switch"), more: [plan("reinit", true)] });
    expect(splitActions([plan("reinit", true)])).toEqual({ main: null, more: [plan("reinit", true)] });
    expect(splitActions([])).toEqual({ main: null, more: [] });
  });

  it("quem escreve à esquerda, réplicas à direita", () => {
    const { writers, replicas } = mapColumns([node("r1", "replica"), node("p", "primary"), node("r2", "?")]);
    expect(writers.map((n) => n.name)).toEqual(["p"]);
    expect(replicas.map((n) => n.name)).toEqual(["r1", "r2"]);
  });

  it("resumo do Patroni: saúde dos nós, líder, modo síncrono e failover automático", () => {
    const t = topo({
      kind: "patroni",
      nodes: [node("pg1", "primary"), node("pg2", "replica", { healthy: false })],
      patroni: { url: "", scope: "c", paused: true, leader: "pg1", syncMode: false },
    });
    expect(clusterChips(t).map((c) => [c.value, c.tone])).toEqual([
      ["1 de 2 saudáveis", "warn"],
      ["pg1", undefined],
      ["desligado", undefined],
      ["pausado", "warn"],
    ]);
  });

  it("resumo do AG: tipo de cluster, secundários exigidos e listener", () => {
    const t = topo({
      kind: "ag",
      nodes: [node("sql1", "primary")],
      ag: [{ name: "ag1", clusterType: "NONE", requiredSync: 1, databases: [], replicas: [{ grupo: "ag1", replica: "sql1", papel: "PRIMARY", saude: "HEALTHY", este_no: "sim", listener: "l:1433" }] }],
    });
    expect(clusterChips(t).map((c) => c.value)).toEqual(["NONE", "1", "l:1433"]);
  });

  it("vários AGs: uma faixa por grupo, cada uma com o seu primário; o resumo do grupo sai do topo", () => {
    const g = (name: string) => ({ name, clusterType: "NONE", requiredSync: 0, databases: [], replicas: [] });
    const t = topo({
      kind: "ag",
      nodes: [
        node("ag1/sql1", "primary", { group: "ag1" }),
        node("ag1/sql2", "replica", { group: "ag1" }),
        node("ag2/sql1", "primary", { group: "ag2" }),
        node("ag2/sql2", "replica", { group: "ag2" }),
      ],
      ag: [g("ag1"), g("ag2")],
    });
    expect(mapLanes(t).map((l) => [l.group?.name, l.nodes.map((n) => n.name)])).toEqual([
      ["ag1", ["ag1/sql1", "ag1/sql2"]],
      ["ag2", ["ag2/sql1", "ag2/sql2"]],
    ]);
    expect(clusterChips(t).map((c) => c.value)).toEqual(["4 de 4 saudáveis"]);
    // um grupo só: uma faixa sem título
    expect(mapLanes({ ...t, ag: [g("ag1")] })).toEqual([{ group: null, nodes: t.nodes }]);
  });
});
