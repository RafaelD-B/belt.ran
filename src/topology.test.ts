import { describe, it, expect } from "vitest";
import {
  pgIsPrimary,
  mysqlIsReplica,
  formatLagBytes,
  TOPOLOGY,
  groupReplicationActive,
  groupLocalRole,
  groupUnhealthy,
  hadrEnabled,
  agLocalRole,
  agUnhealthy,
  parsePatroniCluster,
  slotFindings,
  SLOT_RETAIN_WARN_BYTES,
  patroniRoleKey,
  patroniUnhealthy,
  rowsAsObjects,
  sqlServerBackupFindings,
  pgArchiveFindings,
  mysqlBinlogFindings,
  topoColKey,
  topoCell,
  HIDDEN_TOPO_COLS,
  BACKUP_FULL_MAX_HOURS,
  type GroupMember,
  type AgReplica,
} from "./topology";

describe("pgIsPrimary", () => {
  it("papel do nó PostgreSQL pelo recovery (t/f, true/false, 0/1)", () => {
    // NÃO em recovery → primário
    for (const v of ["f", "false", "0", "no", ""]) expect(pgIsPrimary(v)).toBe(true);
    // em recovery → réplica
    for (const v of ["t", "true", "1", "yes"]) expect(pgIsPrimary(v)).toBe(false);
  });
});

describe("mysqlIsReplica", () => {
  it("papel do nó MySQL pelo status de réplica (linhas de SHOW REPLICA STATUS)", () => {
    expect(mysqlIsReplica(1)).toBe(true); // tem status de réplica → é réplica
    expect(mysqlIsReplica(2)).toBe(true);
    expect(mysqlIsReplica(0)).toBe(false); // sem status → primário
  });
});

describe("formatLagBytes", () => {
  it("formata o lag em bytes (humano; null/negativo vira travessão)", () => {
    expect(formatLagBytes(null)).toBe("—");
    expect(formatLagBytes(-5)).toBe("—");
    expect(formatLagBytes(0)).toBe("0 B");
    expect(formatLagBytes(512)).toBe("512 B");
    expect(formatLagBytes(2048)).toBe("2.0 KB");
    expect(formatLagBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});

describe("TOPOLOGY", () => {
  it("cobre PostgreSQL, MySQL (+ Group Replication), Doris e SQL Server; ausente para os demais", () => {
    expect(TOPOLOGY.postgres?.role).toContain("pg_is_in_recovery");
    expect(TOPOLOGY.mysql?.role).toContain("SHOW REPLICA STATUS");
    expect(TOPOLOGY.mysql?.cluster).toContain("replication_group_members");
    // Doris fala MySQL mas não tem Group Replication
    expect(TOPOLOGY.doris?.role).toBe(TOPOLOGY.mysql?.role);
    expect(TOPOLOGY.doris?.cluster).toBeUndefined();
    expect(TOPOLOGY.sqlserver?.cluster).toContain("sys.dm_hadr_availability_replica_states");
    expect(TOPOLOGY.sqlserver?.databases).toContain("log_send_queue_size");
    expect(TOPOLOGY.mongodb).toBeUndefined();
  });

  it("só leitura: nenhuma query muda o cluster", () => {
    const all = Object.values(TOPOLOGY).flatMap((s) => [s!.role, s!.replicas, s!.replicaLag, s!.cluster, s!.databases]);
    for (const q of all.filter(Boolean)) {
      expect(q!.trim()).toMatch(/^(SELECT|SHOW)\b/i);
      expect(q).not.toContain(";");
    }
  });
});

const gm = (host: string | null, papel: string, estado: string, este_no = ""): GroupMember => ({ host, papel, estado, este_no });

describe("Group Replication / InnoDB Cluster", () => {
  it("só conta como grupo quando há membro de verdade fora de OFFLINE", () => {
    expect(groupReplicationActive([])).toBe(false);
    expect(groupReplicationActive([gm("", "", "OFFLINE")])).toBe(false); // plugin sem grupo
    expect(groupReplicationActive([gm("db1", "PRIMARY", "OFFLINE")])).toBe(false);
    expect(groupReplicationActive([gm("db1", "PRIMARY", "ONLINE")])).toBe(true);
  });

  it("papel do nó conectado e membros fora de ONLINE", () => {
    const group = [gm("db1", "PRIMARY", "ONLINE"), gm("db2", "SECONDARY", "ONLINE", "sim"), gm("db3", "SECONDARY", "RECOVERING")];
    expect(groupLocalRole(group)).toBe("replica");
    expect(groupLocalRole([gm("db1", "PRIMARY", "ONLINE", "sim")])).toBe("primary");
    expect(groupLocalRole([gm("db1", "PRIMARY", "ONLINE")])).toBe("?");
    expect(groupUnhealthy(group).map((m) => m.host)).toEqual(["db3"]);
  });
});

const ag = (replica: string, papel: string | null, saude: string, este_no = ""): AgReplica => ({ grupo: "ag1", replica, papel, saude, este_no });

describe("SQL Server Always On", () => {
  it("HADR ligado só com IsHadrEnabled = 1", () => {
    expect(hadrEnabled("1")).toBe(true);
    expect(hadrEnabled("0")).toBe(false);
    expect(hadrEnabled(null)).toBe(false);
  });

  it("papel local e réplicas não saudáveis", () => {
    const reps = [ag("sql1", "PRIMARY", "HEALTHY", "sim"), ag("sql2", "SECONDARY", "NOT_HEALTHY"), ag("sql3", "?", "")];
    expect(agLocalRole(reps)).toBe("primary");
    expect(agLocalRole([ag("sql2", "SECONDARY", "HEALTHY", "sim")])).toBe("replica");
    expect(agLocalRole([ag("sql2", "SECONDARY", "HEALTHY")])).toBe("?");
    // a réplica sem estado (vista de um secundário) não vira alerta
    expect(agUnhealthy(reps).map((r) => r.replica)).toEqual(["sql2"]);
  });
});

describe("Patroni", () => {
  const json = {
    scope: "pg-main",
    pause: true,
    members: [
      { name: "pg3", role: "replica", state: "streaming", host: "10.0.0.3", port: 5432, timeline: 4, lag: 2048 },
      { name: "pg1", role: "leader", state: "running", host: "10.0.0.1", port: 5432, timeline: 4 },
      { name: "pg2", role: "sync_standby", state: "stopped", host: "10.0.0.2", port: 5432, timeline: 4, lag: "unknown" },
      { name: "pg4", role: "replica", state: "streaming", host: "10.0.0.4", replay_lag: 10 },
    ],
  };

  it("normaliza GET /cluster: líder primeiro, lag numérico ou null", () => {
    const c = parsePatroniCluster(json);
    expect(c.scope).toBe("pg-main");
    expect(c.paused).toBe(true);
    expect(c.members.map((m) => m.name)).toEqual(["pg1", "pg2", "pg3", "pg4"]);
    expect(c.members.map((m) => m.lag)).toEqual([null, null, 2048, 10]);
    expect(c.members[3].port).toBeNull();
  });

  it("tolera resposta vazia/estranha", () => {
    expect(parsePatroniCluster(null)).toEqual({ scope: null, paused: false, members: [] });
    expect(parsePatroniCluster({ members: "x" }).members).toEqual([]);
  });

  it("restart pendente com o motivo (parâmetro, valor antigo e novo) e a API anunciada", () => {
    const c = parsePatroniCluster({
      members: [
        {
          name: "pg1",
          role: "leader",
          state: "running",
          api_url: "http://pg1:8008/patroni",
          pending_restart: true,
          pending_restart_reason: { max_connections: { old_value: "100", new_value: "120" } },
        },
        { name: "pg2", role: "replica", state: "streaming", pending_restart: true },
        { name: "pg3", role: "replica", state: "streaming" },
      ],
    });
    expect(c.members.map((m) => [m.name, m.apiUrl, m.pendingRestart])).toEqual([
      ["pg1", "http://pg1:8008/patroni", [{ name: "max_connections", old: "100", new: "120" }]],
      ["pg2", null, [{ name: "?", old: null, new: null }]],
      ["pg3", null, []],
    ]);
  });

  it("papéis traduzíveis e membros fora do normal", () => {
    expect(patroniRoleKey("leader")).toBe("topo.patroni.leader");
    expect(patroniRoleKey("sync_standby")).toBe("topo.patroni.syncStandby");
    expect(patroniRoleKey("algo")).toBeNull();
    expect(patroniUnhealthy(parsePatroniCluster(json)).map((m) => m.name)).toEqual(["pg2"]);
  });
});

describe("rowsAsObjects", () => {
  it("linhas → objetos por nome de coluna (minúsculas)", () => {
    const rs = { columns: [{ name: "HOST" }, { name: "papel" }], rows: [["db1", "PRIMARY"], ["db2", null]] };
    expect(rowsAsObjects(rs)).toEqual([{ host: "db1", papel: "PRIMARY" }, { host: "db2", papel: null }]);
    expect(rowsAsObjects(null)).toEqual([]);
  });
});

describe("saúde de backup", () => {
  const row = (banco: string, recuperacao: string, full: string | null, log: string | null, pref: string | null = null) => ({
    banco,
    recuperacao,
    horas_desde_full: full,
    min_desde_log: log,
    replica_preferida: pref,
  });

  it("SQL Server: sem full, full velho e FULL sem backup de log", () => {
    const f = sqlServerBackupFindings([
      row("ok", "FULL", "2", "30"),
      row("nunca", "SIMPLE", null, null),
      row("velho", "SIMPLE", String(BACKUP_FULL_MAX_HOURS + 1), null),
      row("semlog", "FULL", "1", null),
    ]);
    expect(f.map((x) => [x.key, x.params?.db])).toEqual([
      ["topo.backup.noFull", "nunca"],
      ["topo.backup.staleFull", "velho"],
      ["topo.backup.noLog", "semlog"],
    ]);
  });

  it("SQL Server no Always On: só a réplica preferida é cobrada", () => {
    expect(sqlServerBackupFindings([row("loja", "FULL", null, null, "")])).toEqual([]);
    expect(sqlServerBackupFindings([row("loja", "FULL", null, null, "sim")])).toHaveLength(2);
  });

  it("PostgreSQL: arquivamento desligado é informativo; falhando é aviso", () => {
    expect(pgArchiveFindings({ archive_mode: "off", falhando: "f" })).toEqual([{ level: "info", key: "topo.backup.pgArchiveOff" }]);
    expect(pgArchiveFindings({ archive_mode: "on", falhando: "true" })).toEqual([{ level: "warn", key: "topo.backup.pgArchiveFailing" }]);
    expect(pgArchiveFindings({ archive_mode: "on", falhando: "f" })).toEqual([]);
    expect(pgArchiveFindings(undefined)).toEqual([]);
  });

  it("MySQL: binlog desligado", () => {
    expect(mysqlBinlogFindings({ log_bin: "0" })).toHaveLength(1);
    expect(mysqlBinlogFindings({ log_bin: "1" })).toEqual([]);
  });
});

describe("colunas da topologia", () => {
  it("aliases das queries têm tradução; desconhecidos passam crus", () => {
    expect(topoColKey("fila_envio_kb")).toBe("topo.col.sendQueue");
    expect(topoColKey("Replica_IO_Running")).toBeNull();
  });

  it("marcadores viram símbolo", () => {
    expect(topoCell("este_no", "sim")).toBe("✓");
    expect(topoCell("este_no", "")).toBe("");
    expect(topoCell("falhando", "t")).toBe("✓");
    expect(topoCell("banco", "sim")).toBe("sim");
  });

  it("toda query da topologia só usa aliases traduzidos (nada de coluna em pt na tela em inglês)", () => {
    for (const [driver, spec] of Object.entries(TOPOLOGY)) {
      for (const sql of [spec!.replicas, spec!.replicaLag, spec!.cluster, spec!.databases, spec!.backups]) {
        for (const m of (sql ?? "").matchAll(/\bAS\s+([a-z_]+)\s*(?:,|$|\n)/gim)) {
          const alias = m[1].toLowerCase();
          if (HIDDEN_TOPO_COLS.has(alias) || ["in_recovery", "hadr", "ultimo_replay"].includes(alias)) continue;
          expect(topoColKey(alias), `${driver}: ${alias}`).not.toBeNull();
        }
      }
    }
  });
});

describe("slots de replicação: avisos", () => {
  const row = (slot: string, extra: Record<string, string | null> = {}) => ({
    slot,
    tipo: "physical",
    banco: null,
    ativo: "",
    wal_status: "reserved",
    retido_bytes: "0",
    mesmo_banco: "sim",
    ...extra,
  });

  it("inativo segurando muito WAL, perdido e sem reserva; ativo com atraso não é aviso de slot", () => {
    const keys = slotFindings([
      row("velho", { retido_bytes: String(SLOT_RETAIN_WARN_BYTES * 3) }),
      row("perdido", { wal_status: "lost", retido_bytes: null }),
      row("apertado", { wal_status: "unreserved", ativo: "sim" }),
      row("ativo", { ativo: "sim", retido_bytes: String(SLOT_RETAIN_WARN_BYTES * 3) }),
      row("pequeno", { retido_bytes: "1024" }),
    ]).map((f) => [f.key, f.params?.slot]);
    expect(keys).toEqual([
      ["topo.slot.inactive", "velho"],
      ["topo.slot.lost", "perdido"],
      ["topo.slot.unreserved", "apertado"],
    ]);
  });
});
