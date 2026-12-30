import { describe, it, expect } from "vitest";
import { loadTopology, topoAlerts, formatLag, type TopoDeps } from "./topoload";
import { TOPOLOGY, MYSQL_IC_CLUSTER, MYSQL_IC_ROUTERS } from "./topology";
import type { ConnectionProfile, ResultSet } from "./types";

const rs = (columns: string[], rows: (string | null)[][]): ResultSet => ({
  columns: columns.map((name) => ({ name, type_name: "text" })),
  rows,
  truncated: false,
  affected_rows: null,
});

const profile = (driver: ConnectionProfile["driver"], options?: Record<string, string>): ConnectionProfile => ({
  id: "p1",
  name: "node-a",
  driver,
  host: "127.0.0.1",
  port: 1,
  user: "u",
  password: "",
  tls: "disable",
  options,
});

/** Dependências falsas: cada SQL conhecido devolve um resultado; o resto falha. */
function fake(map: Array<[string, ResultSet | Error]>, patroni?: unknown, backups = true): TopoDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    backups,
    exec: async (sql) => {
      calls.push(sql);
      const hit = map.find(([k]) => k === sql);
      if (!hit) throw new Error(`sql inesperado: ${sql.slice(0, 40)}`);
      if (hit[1] instanceof Error) throw hit[1];
      return hit[1];
    },
    patroni: async () => {
      if (patroni instanceof Error) throw patroni;
      return patroni;
    },
  };
}

describe("loadTopology — Group Replication / InnoDB Cluster", () => {
  const spec = TOPOLOGY.mysql!;
  const group = rs(
    ["member_id", "host", "porta", "papel", "estado", "versao", "fila_certificacao", "fila_aplicacao", "este_no"],
    [
      ["11111111-1111-1111-1111-111111111111", "mysql1", "3306", "PRIMARY", "ONLINE", "8.4", "0", "0", "sim"],
      ["22222222-2222-2222-2222-222222222222", "mysql2", "3306", "SECONDARY", "ONLINE", "8.4", "0", "5", ""],
      ["33333333-3333-3333-3333-333333333333", "mysql3", "3306", "SECONDARY", "RECOVERING", "8.4", "0", "900", ""],
    ],
  );

  it("nós, papel, atraso em transações e o nome do InnoDB Cluster + Routers", async () => {
    const deps = fake([
      [spec.backups!, rs(["log_bin", "formato", "gtid_mode", "retencao_seg", "sync_binlog"], [["1", "ROW", "ON", "2592000", "1"]])],
      [spec.cluster!, group],
      [MYSQL_IC_CLUSTER, rs(["cluster_name", "cluster_type", "primary_mode", "clusterset"], [["belt", "gr", "pm", null]])],
      [MYSQL_IC_ROUTERS, rs(["nome", "endereco", "versao", "ultimo_contato", "porta_rw", "porta_ro"], [["", "r1", "8.0.32", null, "6446", "6447"]])],
    ]);
    const topo = await loadTopology(profile("mysql"), deps);
    expect(topo.kind).toBe("group");
    expect(topo.role).toBe("primary");
    expect(topo.cluster).toBe("InnoDB Cluster «belt»");
    expect(topo.lagUnit).toBe("tx");
    expect(topo.nodes.map((n) => [n.name, n.role, n.healthy, n.lag, n.local])).toEqual([
      ["mysql1", "primary", true, 0, true],
      ["mysql2", "replica", true, 5, false],
      ["mysql3", "replica", false, 900, false],
    ]);
    expect(topo.nodes[1].id).toBe("22222222-2222-2222-2222-222222222222");
    expect(topo.sections.map((s) => s.id)).toEqual(["members", "routers", "backups"]);
    expect(topoAlerts(topo).map((a) => a.text)).toEqual(["mysql3: RECOVERING"]);
  });

  it("Group Replication sem metadados do Shell: sem seção de Router", async () => {
    const deps = fake([
      [spec.backups!, rs(["log_bin"], [["0"]])],
      [spec.cluster!, group],
      [MYSQL_IC_CLUSTER, new Error("Unknown database 'mysql_innodb_cluster_metadata'")],
    ]);
    const topo = await loadTopology(profile("mysql"), deps);
    expect(topo.cluster).toBe("Group Replication");
    expect(topo.sections.map((s) => s.id)).toEqual(["members", "backups"]);
    // binlog desligado vira aviso de backup
    expect(topo.notices.map((n) => [n.level, n.source])).toEqual([["warn", "backup"]]);
  });

  it("sem backups pedidos, nem consulta a saúde de backup", async () => {
    const deps = fake([[spec.cluster!, group], [MYSQL_IC_CLUSTER, rs(["cluster_name"], [])]], undefined, false);
    await loadTopology(profile("mysql"), deps);
    expect(deps.calls).not.toContain(spec.backups);
  });
});

describe("loadTopology — Group Replication parado neste nó", () => {
  const spec = TOPOLOGY.mysql!;
  const SELF = "SELECT @@group_replication_group_name AS g, COALESCE(@@report_host, @@hostname) AS host, @@port AS porta, @@server_uuid AS id";
  const offline = rs(
    ["member_id", "host", "porta", "papel", "estado", "versao", "fila_certificacao", "fila_aplicacao", "este_no"],
    [["", "", null, "", "OFFLINE", "", null, null, ""]],
  );

  it("com grupo configurado: continua como membro do cluster, fora do grupo, para poder religar", async () => {
    const deps = fake([
      [spec.cluster!, offline],
      [SELF, rs(["g", "host", "porta", "id"], [["8a94f357-aab4-11df-86ab-c80aa9429562", "mysql2", "3306", "22222222-2222-2222-2222-222222222222"]])],
      [MYSQL_IC_CLUSTER, rs(["cluster_name"], [["belt"]])],
      [MYSQL_IC_ROUTERS, rs(["nome"], [])],
    ], undefined, false);
    const topo = await loadTopology(profile("mysql"), deps);
    expect(topo.kind).toBe("group");
    expect(topo.nodes.map((n) => [n.name, n.state, n.local, n.id])).toEqual([["mysql2", "OFFLINE", true, "22222222-2222-2222-2222-222222222222"]]);
    expect(topo.notices.map((n) => n.level)).toEqual(["warn"]);
  });

  it("depois de um STOP GROUP_REPLICATION a linha ainda traz o nó: não duplica", async () => {
    const stopped = rs(offline.columns.map((c) => c.name), [["22222222-2222-2222-2222-222222222222", "mysql2", "3306", "", "OFFLINE", "8.4", null, null, "sim"]]);
    const deps = fake([
      [spec.cluster!, stopped],
      [SELF, rs(["g", "host", "porta", "id"], [["8a94f357", "mysql2", "3306", "22222222-2222-2222-2222-222222222222"]])],
      [MYSQL_IC_CLUSTER, rs(["cluster_name"], [])],
    ], undefined, false);
    const topo = await loadTopology(profile("mysql"), deps);
    expect(topo.nodes.map((n) => [n.name, n.local])).toEqual([["mysql2", true]]);
  });

  it("sem grupo configurado: MySQL comum", async () => {
    const deps = fake([
      [spec.cluster!, offline],
      [SELF, rs(["g", "host", "porta", "id"], [["", "db", "3306", "x"]])],
      ["SHOW REPLICA STATUS", rs(["Source_Host"], [])],
      [spec.replicas!, rs(["Server_Id"], [])],
    ], undefined, false);
    expect((await loadTopology(profile("mysql"), deps)).kind).not.toBe("group");
  });
});

describe("loadTopology — MySQL clássico", () => {
  it("réplica: atraso em segundos e threads paradas viram aviso", async () => {
    const spec = TOPOLOGY.mysql!;
    const deps = fake([
      [spec.cluster!, rs(["host", "estado"], [])],
      [
        "SHOW REPLICA STATUS",
        rs(
          ["Source_Host", "Replica_IO_Running", "Replica_SQL_Running", "Seconds_Behind_Source", "Last_Error"],
          [["db1", "Yes", "No", "42", "Error 1062"]],
        ),
      ],
    ], undefined, false);
    const topo = await loadTopology(profile("mysql"), deps);
    expect(topo.role).toBe("replica");
    expect(topo.lagUnit).toBe("s");
    expect(topo.nodes).toEqual([expect.objectContaining({ name: "node-a", healthy: false, lag: 42, local: true })]);
    expect(topo.notices.map((n) => n.text)).toContain("Error 1062");
  });
});

describe("loadTopology — PostgreSQL", () => {
  const spec = TOPOLOGY.postgres!;

  it("primário nativo: réplicas do pg_stat_replication viram nós com atraso em bytes", async () => {
    const deps = fake(
      [
        [spec.role, rs(["in_recovery"], [["f"]])],
        [
          spec.replicas,
          rs(["aplicacao", "endereco", "estado", "sync", "lag_bytes"], [
            ["r1", "10.0.0.2", "streaming", "async", "2048"],
            ["r2", "10.0.0.3", "catchup", "async", null],
          ]),
        ],
      ],
      undefined,
      false,
    );
    const topo = await loadTopology(profile("postgres"), deps);
    expect(topo.kind).toBe("pg");
    expect(topo.nodes.map((n) => [n.name, n.role, n.healthy, n.lag])).toEqual([
      ["node-a", "primary", true, null],
      ["r1", "replica", true, 2048],
      ["r2", "replica", false, null],
    ]);
    // a tela mostra o atraso legível
    expect(topo.sections[0].table!.rows[0][4]).toBe("2.0 KB");
  });

  it("Patroni: o cluster inteiro vem do /cluster; arquivamento desligado é só informativo", async () => {
    const deps = fake([
      [spec.role, rs(["in_recovery"], [["f"]])],
      [spec.replicas, rs(["aplicacao", "estado", "lag_bytes"], [])],
      [spec.backups!, rs(["archive_mode", "falhando"], [["off", "f"]])],
    ], {
      scope: "demo",
      pause: true,
      members: [
        { name: "pg1", role: "replica", state: "streaming", host: "pg1", port: 5432, lag: 0 },
        { name: "pg3", role: "leader", state: "running", host: "pg3", port: 5432 },
        { name: "pg2", role: "sync_standby", state: "stopped", host: "pg2", port: 5432, lag: "unknown" },
      ],
    });
    const topo = await loadTopology(profile("postgres", { patroniUrl: "http://pg:8008" }), deps);
    expect(topo.kind).toBe("patroni");
    expect(topo.patroni).toEqual({ url: "http://pg:8008", scope: "demo", paused: true, leader: "pg3", syncMode: null, pending: [] });
    expect(topo.nodes.map((n) => [n.name, n.role, n.healthy])).toEqual([
      ["pg3", "primary", true],
      ["pg1", "replica", true],
      ["pg2", "replica", false],
    ]);
    expect(topo.notices.map((n) => n.level)).toEqual(["warn", "info"]); // pausa + arquivamento off
  });

  it("Patroni fora do ar: aviso, e a visão nativa continua", async () => {
    const deps = fake([
      [spec.role, rs(["in_recovery"], [["t"]])],
      [spec.replicaLag!, rs(["lag_bytes", "ultimo_replay"], [["0", "2026-10-12"]])],
    ], new Error("connection refused"), false);
    const topo = await loadTopology(profile("postgres", { patroniUrl: "http://pg:8008" }), deps);
    expect(topo.kind).toBe("pg");
    expect(topo.role).toBe("replica");
    expect(topo.notices[0].text).toContain("connection refused");
    expect(topo.nodes).toEqual([expect.objectContaining({ role: "replica", lag: 0, local: true })]);
  });
});

describe("loadTopology — SQL Server Always On", () => {
  const spec = TOPOLOGY.sqlserver!;
  const replicas = rs(
    ["grupo", "replica", "papel", "modo", "failover", "tipo_cluster", "conexao", "saude", "listener", "este_no"],
    [
      ["ag1", "sql1", "PRIMARY", "SYNCHRONOUS_COMMIT", "MANUAL", "NONE", "CONNECTED", "HEALTHY", null, "sim"],
      ["ag1", "sql2", "SECONDARY", "SYNCHRONOUS_COMMIT", "MANUAL", "NONE", "CONNECTED", "HEALTHY", null, ""],
    ],
  );
  const dbs = rs(
    ["grupo", "replica", "banco", "sincronizacao", "saude", "fila_envio_kb", "fila_redo_kb", "ultimo_commit"],
    [
      ["ag1", "sql1", "loja", "SYNCHRONIZED", "HEALTHY", null, null, null],
      ["ag1", "sql2", "loja", "SYNCHRONIZED", "HEALTHY", "3", "1", null],
    ],
  );

  it("réplicas viram nós; atraso = filas de envio + redo; backups cobrados só da réplica preferida", async () => {
    const deps = fake([
      [spec.backups!, rs(
        ["banco", "recuperacao", "horas_desde_full", "min_desde_log", "replica_preferida"],
        [
          ["loja", "FULL", "0", null, ""],
          ["master", "SIMPLE", null, null, null],
        ],
      )],
      [spec.role, rs(["hadr"], [["1"]])],
      [spec.cluster!, replicas],
      [spec.databases!, dbs],
    ]);
    const topo = await loadTopology(profile("sqlserver"), deps);
    expect(topo.kind).toBe("ag");
    expect(topo.cluster).toBe("Always On «ag1»");
    expect(topo.nodes.map((n) => [n.name, n.role, n.lag])).toEqual([
      ["sql1", "primary", null],
      ["sql2", "replica", 4 * 1024],
    ]);
    expect(topo.ag).toEqual([
      expect.objectContaining({ name: "ag1", clusterType: "NONE", databases: ["loja"], requiredSync: 0 }),
    ]);
    // loja: réplica não preferida → nada; master: sem backup completo → aviso
    expect(topo.notices.map((n) => n.text)).toEqual([expect.stringContaining("master")]);
  });

  it("secundário não enxerga o estado das outras réplicas: elas ficam fora dos nós", async () => {
    const fromSecondary = rs(replicas.columns.map((c) => c.name), [
      ["ag1", "sql1", "?", "SYNCHRONOUS_COMMIT", "MANUAL", "NONE", "", "", null, ""],
      ["ag1", "sql2", "SECONDARY", "SYNCHRONOUS_COMMIT", "MANUAL", "NONE", "CONNECTED", "HEALTHY", null, "sim"],
    ]);
    const deps = fake([
      [spec.role, rs(["hadr"], [["1"]])],
      [spec.cluster!, fromSecondary],
      [spec.databases!, dbs],
    ], undefined, false);
    const topo = await loadTopology(profile("sqlserver"), deps);
    expect(topo.role).toBe("replica");
    expect(topo.nodes.map((n) => n.name)).toEqual(["sql2"]);
  });

  it("secundário sabe quem é o primário: entra no mapa, saudável enquanto esta conexão o alcança", async () => {
    const rows = (conexao: string) =>
      rs(replicas.columns.map((c) => c.name), [
        ["ag1", "sql1", "PRIMARY", "SYNCHRONOUS_COMMIT", "MANUAL", "NONE", "", "", null, ""],
        ["ag1", "sql2", "SECONDARY", "SYNCHRONOUS_COMMIT", "MANUAL", "NONE", conexao, conexao === "CONNECTED" ? "HEALTHY" : "NOT_HEALTHY", null, "sim"],
      ]);
    const load = (conexao: string) =>
      loadTopology(profile("sqlserver"), fake([
        [spec.role, rs(["hadr"], [["1"]])],
        [spec.cluster!, rows(conexao)],
        [spec.databases!, dbs],
      ], undefined, false));
    const up = await load("CONNECTED");
    expect(up.nodes.map((n) => [n.name, n.role, n.healthy, n.local])).toEqual([
      ["sql1", "primary", true, false],
      ["sql2", "replica", true, true],
    ]);
    expect(up.ag![0].replicas.find((r) => r.papel === "PRIMARY")?.replica).toBe("sql1");
    const down = await load("DISCONNECTED");
    expect(down.nodes.find((n) => n.name === "sql1")?.healthy).toBe(false);
  });

  it("gravações travadas: commit exige 1 secundário sincronizado e o único está suspenso", async () => {
    const cols = ["grupo", "replica", "papel", "modo", "failover", "tipo_cluster", "required_sync", "conexao", "saude", "listener", "este_no"];
    const load = (required: string, suspenso: string) =>
      loadTopology(profile("sqlserver"), fake([
        [spec.role, rs(["hadr"], [["1"]])],
        [spec.cluster!, rs(cols, [
          ["ag1", "sql2", "PRIMARY", "SYNCHRONOUS_COMMIT", "MANUAL", "NONE", required, "CONNECTED", "HEALTHY", null, "sim"],
          ["ag1", "sql1", "SECONDARY", "SYNCHRONOUS_COMMIT", "MANUAL", "NONE", required, "CONNECTED", suspenso ? "NOT_HEALTHY" : "HEALTHY", null, ""],
        ])],
        [spec.databases!, rs(["grupo", "replica", "banco", "sincronizacao", "suspenso"], [
          ["ag1", "sql2", "loja", "SYNCHRONIZED", ""],
          ["ag1", "sql1", "loja", suspenso ? "NOT SYNCHRONIZING" : "SYNCHRONIZED", suspenso],
        ])],
      ], undefined, false));
    const stuck = await load("1", "SUSPEND_FROM_PARTNER");
    expect(stuck.ag![0].writeBlocked).toEqual({ ok: 0, need: 1 });
    expect(stuck.notices).toContainEqual(expect.objectContaining({ level: "warn", source: "blocked" }));
    expect((await load("0", "SUSPEND_FROM_PARTNER")).ag![0].writeBlocked).toBeUndefined();
    expect((await load("1", "")).ag![0].writeBlocked).toBeUndefined();
  });

  it("gravações travadas, vistas de um secundário: outro secundário invisível daqui não acusa trava", async () => {
    const cols = ["grupo", "replica", "papel", "modo", "failover", "tipo_cluster", "required_sync", "conexao", "saude", "listener", "este_no"];
    const topo = await loadTopology(profile("sqlserver"), fake([
      [spec.role, rs(["hadr"], [["1"]])],
      [spec.cluster!, rs(cols, [
        ["ag1", "sql2", "PRIMARY", "SYNCHRONOUS_COMMIT", "MANUAL", "NONE", "1", "", "", null, ""],
        ["ag1", "sql1", "SECONDARY", "SYNCHRONOUS_COMMIT", "MANUAL", "NONE", "1", "CONNECTED", "NOT_HEALTHY", null, "sim"],
        ["ag1", "sql3", "?", "SYNCHRONOUS_COMMIT", "MANUAL", "NONE", "1", "", "", null, ""],
      ])],
      [spec.databases!, rs(["grupo", "replica", "banco", "sincronizacao", "suspenso"], [["ag1", "sql1", "loja", "NOT SYNCHRONIZING", "SUSPEND_FROM_PARTNER"]])],
    ], undefined, false));
    expect(topo.ag![0].writeBlocked).toBeUndefined();
  });

  it("Always On desligado: sem nós, aviso informativo", async () => {
    const topo = await loadTopology(profile("sqlserver"), fake([[spec.role, rs(["hadr"], [["0"]])]], undefined, false));
    expect(topo.role).toBe("standalone");
    expect(topo.nodes).toEqual([]);
    expect(topo.notices[0].level).toBe("info");
  });
});

describe("formatLag", () => {
  it("por unidade", () => {
    expect(formatLag(2048, "bytes")).toBe("2.0 KB");
    expect(formatLag(12, "s")).toBe("12 s");
    expect(formatLag(7, "tx")).toBe("7 tx");
    expect(formatLag(null, "s")).toBe("—");
  });
});
