// Carga da topologia de alta disponibilidade, sem React: a aba Topologia, o vigia em
// segundo plano e o painel de clusters usam o mesmo carregador. Tudo só-leitura.
//
// Além das tabelas para a tela, cada carga devolve `nodes` — a lista normalizada de nós
// (papel, saúde, atraso) que alimenta os alertas, o histórico de atraso e as ações.

import { invoke } from "@tauri-apps/api/core";
import { execute } from "./api";
import {
  TOPOLOGY,
  MYSQL_IC_CLUSTER,
  MYSQL_IC_ROUTERS,
  pgIsPrimary,
  mysqlIsReplica,
  groupReplicationActive,
  groupLocalRole,
  hadrEnabled,
  agLocalRole,
  parsePatroniCluster,
  patroniRoleKey,
  rowsAsObjects,
  sqlServerBackupFindings,
  pgArchiveFindings,
  slotFindings,
  PG_SLOTS,
  PG_SLOTS_LEGACY,
  mysqlBinlogFindings,
  formatLagBytes,
  type AgDatabase,
  type AgReplica,
  type Finding,
  type GroupMember,
  type Notice,
  type SqlBackupRow,
  type SlotRow,
} from "./topology";
import type { ConnectionProfile, ResultSet } from "./types";
import type { PendingMember } from "./pgparams";
import { t } from "./i18n";

export type TopoRole = "primary" | "replica" | "standalone" | "?";
/** Unidade do atraso dos nós: bytes de WAL/log, segundos (réplica MySQL) ou transações na fila (Group Replication). */
export type LagUnit = "bytes" | "s" | "tx";

export interface HaNode {
  name: string;
  role: "primary" | "replica" | "?";
  /** Estado cru do motor (ONLINE, streaming, HEALTHY…). */
  state: string;
  healthy: boolean;
  /** Atraso na unidade do cluster (`Topo.lagUnit`); null = não se aplica/desconhecido. */
  lag: number | null;
  /** É o nó desta conexão. */
  local: boolean;
  /** Identificador para ações (UUID do membro no Group Replication). */
  id?: string;
  /** Réplica síncrona (Patroni `sync_standby`): com synchronous_mode, a única que pode virar líder. */
  sync?: boolean;
  /** API do nó como o Patroni anuncia (`api_url`), para ações que rodam no próprio membro. */
  apiUrl?: string | null;
  /** host:porta, quando o motor informa. */
  address?: string | null;
  /** Fatos do nó no vocabulário do motor (cartão do mapa). */
  facts?: NodeFact[];
  /** Grupo do AG a que este nó pertence (o mesmo servidor aparece uma vez por grupo). */
  group?: string;
  /** Marcas curtas ao lado do papel (réplica síncrona, restart pendente…). */
  tags?: NodeTag[];
}

export interface NodeFact {
  label: string;
  value: string;
  tone?: "ok" | "warn" | "bad";
}

export interface NodeTag {
  text: string;
  tone?: "accent" | "warn";
}

export interface TopoTable {
  columns: string[];
  rows: (string | null)[][];
}

export interface TopoSection {
  id: "members" | "replicas" | "agReplicas" | "agDatabases" | "routers" | "slots" | "backups";
  title: string;
  table: TopoTable | null;
  empty: string;
  hint?: string;
}

export type TopoKind = "pg" | "patroni" | "group" | "mysql" | "ag" | "none";

export interface AgGroup {
  name: string;
  clusterType: string;
  /** REQUIRED_SYNCHRONIZED_SECONDARIES_TO_COMMIT atual (o failover sem cluster sobe para 1 e devolve). */
  requiredSync: number;
  replicas: AgReplica[];
  databases: string[];
  /** Commit exige mais secundários sincronizados do que há: as gravações no primário param. */
  writeBlocked?: { ok: number; need: number };
}

export interface Topo {
  kind: TopoKind;
  role: TopoRole;
  /** Ex.: "InnoDB Cluster «prod»", "Patroni «pg-main»". */
  cluster?: string;
  self: Array<[string, string]>;
  nodes: HaNode[];
  lagUnit: LagUnit;
  /** Avisos que não são de um nó (pausa, backup, threads paradas, Patroni fora do ar). */
  notices: Notice[];
  sections: TopoSection[];
  /** syncMode: `synchronous_mode` da configuração dinâmica (null se não deu para ler). */
  patroni?: {
    url: string;
    scope: string | null;
    paused: boolean;
    leader: string | null;
    syncMode: boolean | null;
    /** Nós com parâmetro esperando restart. */
    pending?: PendingMember[];
  };
  ag?: AgGroup[];
}

export interface TopoDeps {
  exec: (sql: string) => Promise<ResultSet | null>;
  patroni: (url: string) => Promise<unknown>;
  /** `GET /config` do Patroni (modo síncrono); opcional. */
  patroniConfig?: (url: string) => Promise<unknown>;
  /** Carrega a saúde de backup (o vigia faz isso com menos frequência). */
  backups?: boolean;
}

/** Dependências reais: a sessão da aba/vigia + o backend do Patroni. */
export function sessionDeps(sessionId: string, backups = true): TopoDeps {
  return {
    exec: async (sql) => (await execute(sessionId, sql, 500)).result_sets[0] ?? null,
    patroni: (url) => invoke("patroni_cluster", { url }),
    patroniConfig: (url) => invoke("patroni_config", { url }),
    backups,
  };
}

/** Valor da 1ª linha por nome de coluna (case-insensitive). */
export function pick(rs: ResultSet | null, col: string): string | null {
  if (!rs || rs.rows.length === 0) return null;
  const i = rs.columns.findIndex((c) => c.name.toLowerCase() === col.toLowerCase());
  return i < 0 ? null : rs.rows[0][i];
}

const toTable = (rs: ResultSet | null): TopoTable | null =>
  rs ? { columns: rs.columns.map((c) => c.name), rows: rs.rows } : null;

const num = (v: string | null | undefined): number | null => {
  if (v == null || String(v).trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const findingText = (f: Finding): Notice => ({ level: f.level, text: t(f.key, f.params), source: "backup" });

/** Avisos para a tela: nós fora do normal primeiro, depois os demais. */
export function topoAlerts(topo: Pick<Topo, "nodes" | "notices">): Notice[] {
  return [
    ...topo.nodes.filter((n) => !n.healthy).map((n): Notice => ({ level: "warn", text: `${n.name}: ${n.state || "?"}` })),
    ...topo.notices,
  ];
}

/** Atraso legível na unidade do cluster. */
export function formatLag(v: number | null, unit: LagUnit): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (unit === "bytes") return formatLagBytes(v);
  return unit === "s" ? `${v} s` : `${v} tx`;
}

// ---------------------------------------------------------------------------

async function backupsSection(
  deps: TopoDeps,
  sql: string | undefined,
  findings: (rs: ResultSet | null) => Finding[],
  hint: string,
): Promise<{ section: TopoSection; notices: Notice[] } | null> {
  if (!deps.backups || !sql) return null;
  try {
    const rs = await deps.exec(sql);
    return {
      section: { id: "backups", title: t("topo.backup.title"), empty: t("topo.backup.empty"), table: toTable(rs), hint },
      notices: findings(rs).map(findingText),
    };
  } catch (e) {
    return { section: { id: "backups", title: t("topo.backup.title"), empty: String(e), table: null, hint }, notices: [] };
  }
}

/** Este nó, parado fora do grupo (das variáveis do servidor). */
function outsideNode(rs: ResultSet | null): HaNode {
  const port = pick(rs, "porta");
  const host = pick(rs, "host") ?? "?";
  return {
    name: port && port !== "3306" ? `${host}:${port}` : host,
    role: "?",
    state: "OFFLINE",
    healthy: false,
    lag: null,
    local: true,
    id: pick(rs, "id") ?? undefined,
  };
}

async function loadPostgres(profile: ConnectionProfile, deps: TopoDeps): Promise<Topo> {
  const spec = TOPOLOGY.postgres!;
  const roleRs = await deps.exec(spec.role);
  const primary = pgIsPrimary(roleRs?.rows[0]?.[0] ?? null);
  const topo: Topo = {
    kind: "pg",
    role: primary ? "primary" : "replica",
    self: [],
    nodes: [],
    lagUnit: "bytes",
    notices: [],
    sections: [],
  };

  // Patroni primeiro: é a visão do cluster inteiro (o nó nativo só vê o próprio entorno).
  const patroniUrl = profile.options?.patroniUrl?.trim();
  if (patroniUrl) {
    try {
      const c = parsePatroniCluster(await deps.patroni(patroniUrl));
      topo.kind = "patroni";
      topo.cluster = `Patroni «${c.scope ?? "?"}»`;
      const leader = c.members.find((m) => m.role === "leader" || m.role === "standby_leader");
      let syncMode: boolean | null = null;
      if (deps.patroniConfig) {
        try {
          const cfg = (await deps.patroniConfig(patroniUrl)) as { synchronous_mode?: unknown } | null;
          syncMode = cfg?.synchronous_mode === true || cfg?.synchronous_mode === "on" || cfg?.synchronous_mode === "quorum";
        } catch {
          // sem /config (versão antiga ou sem permissão): só não oferece a troca de modo
        }
      }
      const pending: PendingMember[] = c.members
        .filter((m) => (m.pendingRestart?.length ?? 0) > 0)
        .map((m) => ({ name: m.name, leader: m === leader, apiUrl: m.apiUrl ?? null, params: m.pendingRestart! }));
      topo.patroni = { url: patroniUrl, scope: c.scope, paused: c.paused, leader: leader?.name ?? null, syncMode, pending };
      if (pending.length) {
        const params = [...new Set(pending.flatMap((m) => m.params.map((p) => p.name)))].join(", ");
        topo.notices.push({ level: "warn", text: t("topo.patroni.pendingRestart", { nodes: pending.map((m) => m.name).join(", "), params }) });
      }
      if (c.paused) topo.notices.push({ level: "warn", text: t("topo.patroni.paused") });
      topo.nodes = c.members.map((m): HaNode => {
        const isLeader = m === leader;
        const healthy = ["running", "streaming"].includes(m.state);
        return {
          name: m.name,
          role: m.role === "leader" || m.role === "standby_leader" ? "primary" : "replica",
          state: m.state,
          healthy,
          lag: m.lag,
          local: false,
          sync: m.role === "sync_standby",
          apiUrl: m.apiUrl ?? null,
          address: m.port ? `${m.host}:${m.port}` : m.host || null,
          facts: [
            { label: t("topo.map.state"), value: m.state || "?", tone: healthy ? "ok" : "bad" },
            { label: "timeline", value: m.timeline == null ? "—" : String(m.timeline) },
            ...(isLeader ? [] : [{ label: t("topo.map.lag"), value: formatLagBytes(m.lag) }]),
          ],
          tags: [
            ...(m.role === "sync_standby" ? [{ text: t("topo.map.syncTag"), tone: "accent" as const }] : []),
            ...(m.role === "standby_leader" ? [{ text: "standby leader" }] : []),
            ...((m.pendingRestart?.length ?? 0) > 0 ? [{ text: t("topo.map.pendingTag"), tone: "warn" as const }] : []),
          ],
        };
      });
      topo.sections.push({
        id: "members",
        title: t("topo.members"),
        empty: t("topo.noMembers"),
        table: {
          columns: [t("topo.col.member"), t("topo.col.role"), t("topo.col.state"), t("topo.col.host"), "timeline", t("topo.col.lag")],
          rows: c.members.map((m) => {
            const k = patroniRoleKey(m.role);
            return [
              m.name,
              k ? t(k) : m.role || "?",
              m.state,
              m.port ? `${m.host}:${m.port}` : m.host,
              m.timeline == null ? null : String(m.timeline),
              formatLagBytes(m.lag),
            ];
          }),
        },
      });
    } catch (e) {
      topo.notices.push({ level: "warn", text: `${t("topo.patroni.unreachable")}: ${String(e)}` });
    }
  }

  if (primary) {
    const rs = await deps.exec(spec.replicas);
    const lagCol = rs?.columns.findIndex((c) => c.name.toLowerCase() === "lag_bytes") ?? -1;
    if (topo.kind === "pg") {
      topo.nodes = [
        { name: profile.name, role: "primary", state: "primary", healthy: true, lag: null, local: true },
        ...(rowsAsObjects<{ aplicacao: string | null; endereco: string | null; estado: string | null; sync?: string | null; lag_bytes: string | null }>(rs).map(
          (r): HaNode => ({
            name: r.aplicacao || r.endereco || "?",
            role: "replica",
            state: r.estado ?? "",
            healthy: (r.estado ?? "") === "streaming",
            lag: num(r.lag_bytes),
            local: false,
            address: r.aplicacao ? r.endereco : null,
            facts: [
              { label: t("topo.map.state"), value: r.estado ?? "?", tone: (r.estado ?? "") === "streaming" ? "ok" : "bad" },
              { label: t("topo.map.lag"), value: formatLagBytes(num(r.lag_bytes)) },
            ],
            tags: r.sync === "sync" || r.sync === "quorum" ? [{ text: t("topo.map.syncTag"), tone: "accent" }] : [],
          }),
        )),
      ];
    }
    const table = toTable(rs);
    topo.sections.push({
      id: "replicas",
      title: t("topo.connectedReplicas"),
      empty: t("topo.noReplicas"),
      table:
        table && lagCol >= 0
          ? { ...table, rows: table.rows.map((r) => r.map((v, ci) => (ci === lagCol && v !== null ? formatLagBytes(Number(v)) : v))) }
          : table,
    });
  } else if (spec.replicaLag) {
    const lag = await deps.exec(spec.replicaLag);
    const bytes = num(pick(lag, "lag_bytes"));
    topo.self.push([t("topo.replayLag"), formatLagBytes(bytes)], [t("topo.lastReplay"), pick(lag, "ultimo_replay") ?? "—"]);
    if (topo.kind === "pg") topo.nodes = [{ name: profile.name, role: "replica", state: "recovery", healthy: true, lag: bytes, local: true }];
  }

  // Slots: um inativo segurando WAL enche o disco do nó (vale para primário e réplica).
  const slots = await deps
    .exec(PG_SLOTS)
    .catch(() => deps.exec(PG_SLOTS_LEGACY))
    .catch(() => null);
  if (slots) {
    topo.sections.push({ id: "slots", title: t("topo.slot.title"), empty: t("topo.slot.empty"), table: toTable(slots) });
    topo.notices.push(...slotFindings(rowsAsObjects<SlotRow>(slots)).map(findingText));
  }

  const bk = await backupsSection(
    deps,
    spec.backups,
    (rs) => pgArchiveFindings(rowsAsObjects<{ archive_mode: string | null; falhando: string | null }>(rs)[0]),
    t("topo.backup.pgHint"),
  );
  if (bk) {
    topo.sections.push(bk.section);
    topo.notices.push(...bk.notices);
  }
  return topo;
}

async function loadMysql(profile: ConnectionProfile, deps: TopoDeps): Promise<Topo> {
  const spec = TOPOLOGY[profile.driver]!;
  const bk = await backupsSection(
    deps,
    spec.backups,
    (rs) => mysqlBinlogFindings(rowsAsObjects<{ log_bin: string | null }>(rs)[0]),
    t("topo.backup.mysqlHint"),
  );
  const withBackups = (topo: Topo): Topo => {
    if (bk) {
      topo.sections.push(bk.section);
      topo.notices.push(...bk.notices);
    }
    return topo;
  };

  // Group Replication / InnoDB Cluster: se o nó está num grupo, essa é a topologia.
  if (spec.cluster) {
    const group = await deps.exec(spec.cluster).catch(() => null);
    const members = rowsAsObjects<GroupMember>(group);
    const active = groupReplicationActive(members);
    // Membro fora do grupo (GR parado): só ele aparece, OFFLINE. Se o nó tem grupo configurado,
    // segue como membro do cluster (para poder religá-lo) em vez de virar «standalone».
    const self =
      !active && members.some((m) => (m.estado ?? "").toUpperCase() === "OFFLINE")
        ? await deps
            .exec("SELECT @@group_replication_group_name AS g, COALESCE(@@report_host, @@hostname) AS host, @@port AS porta, @@server_uuid AS id")
            .catch(() => null)
        : null;
    const outside = !!pick(self, "g");
    if (active || outside) {
      const ic = await deps.exec(MYSQL_IC_CLUSTER).catch(() => null);
      const name = pick(ic, "cluster_name");
      const clusterset = pick(ic, "clusterset");
      const sections: TopoSection[] = [{ id: "members", title: t("topo.members"), empty: t("topo.noMembers"), table: toTable(group) }];
      if (name) {
        sections.push({
          id: "routers",
          title: t("topo.ic.routers"),
          empty: t("topo.ic.noRouters"),
          table: toTable(await deps.exec(MYSQL_IC_ROUTERS).catch(() => null)),
        });
      }
      return withBackups({
        kind: "group",
        role: groupLocalRole(members),
        cluster: name
          ? `InnoDB Cluster «${name}»${clusterset ? ` · ClusterSet «${clusterset}»` : ""}${pick(ic, "primary_mode") === "mm" ? " · multi-primary" : ""}`
          : "Group Replication",
        self: [],
        nodes: members
          .filter((m) => !!m.host)
          .map((m): HaNode => ({
            name: m.porta && m.porta !== "3306" ? `${m.host}:${m.porta}` : m.host!,
            role: (m.papel ?? "").toUpperCase() === "PRIMARY" ? "primary" : (m.papel ?? "").toUpperCase() === "SECONDARY" ? "replica" : "?",
            state: m.estado ?? "",
            healthy: (m.estado ?? "").toUpperCase() === "ONLINE",
            lag: num(m.fila_aplicacao),
            local: m.este_no === "sim",
            id: m.member_id ?? undefined,
            address: m.porta ? `${m.host}:${m.porta}` : m.host,
            facts: [
              { label: t("topo.map.state"), value: m.estado ?? "?", tone: (m.estado ?? "").toUpperCase() === "ONLINE" ? "ok" : "bad" },
              ...(m.versao ? [{ label: t("topo.map.version"), value: m.versao }] : []),
              { label: t("topo.map.queue"), value: `${m.fila_certificacao ?? "—"} / ${m.fila_aplicacao ?? "—"}` },
            ],
          }))
          // Depois de um STOP a linha ainda traz o nó; nunca iniciado no boot, vem vazia.
          .concat(outside && !members.some((m) => m.host && m.este_no === "sim") ? [outsideNode(self)] : []),
        lagUnit: "tx",
        notices: outside ? [{ level: "warn", text: t("topo.gr.outside") }] : [],
        sections,
      });
    }
  }

  // Source/replica clássico: tenta REPLICA, cai para SLAVE nas versões antigas.
  let status = await deps.exec("SHOW REPLICA STATUS").catch(() => null);
  if (!status) status = await deps.exec("SHOW SLAVE STATUS").catch(() => null);
  if (mysqlIsReplica(status?.rows.length ?? 0)) {
    const io = pick(status, "Replica_IO_Running") ?? pick(status, "Slave_IO_Running") ?? "—";
    const sql = pick(status, "Replica_SQL_Running") ?? pick(status, "Slave_SQL_Running") ?? "—";
    const lastErr = pick(status, "Last_Error") || pick(status, "Last_IO_Error") || pick(status, "Last_SQL_Error");
    const delay = pick(status, "Seconds_Behind_Source") ?? pick(status, "Seconds_Behind_Master");
    const running = io === "Yes" && sql === "Yes";
    return withBackups({
      kind: "mysql",
      role: "replica",
      self: [
        [t("topo.source"), pick(status, "Source_Host") ?? pick(status, "Master_Host") ?? "—"],
        [t("topo.delay"), delay ?? "—"],
        ["IO", io],
        ["SQL", sql],
        ["GTID", pick(status, "Executed_Gtid_Set") || "—"],
      ],
      nodes: [{ name: profile.name, role: "replica", state: running ? "running" : `IO ${io} / SQL ${sql}`, healthy: running, lag: num(delay), local: true }],
      lagUnit: "s",
      notices: [
        ...(!running ? [{ level: "warn" as const, text: t("topo.mysql.threadsStopped") }] : []),
        ...(lastErr ? [{ level: "warn" as const, text: lastErr }] : []),
      ],
      sections: [],
    });
  }
  let replicas = await deps.exec("SHOW REPLICAS").catch(() => null);
  if (!replicas) replicas = await deps.exec("SHOW SLAVE HOSTS").catch(() => null);
  return withBackups({
    kind: "mysql",
    role: "primary",
    self: [],
    nodes: [{ name: profile.name, role: "primary", state: "primary", healthy: true, lag: null, local: true }],
    lagUnit: "s",
    notices: [],
    sections: [{ id: "replicas", title: t("topo.connectedReplicas"), empty: t("topo.noReplicas"), table: toTable(replicas) }],
  });
}

async function loadSqlServer(deps: TopoDeps): Promise<Topo> {
  const spec = TOPOLOGY.sqlserver!;
  const bk = await backupsSection(
    deps,
    spec.backups,
    (rs) => sqlServerBackupFindings(rowsAsObjects<SqlBackupRow>(rs)),
    t("topo.backup.sqlHint"),
  );
  const base = (topo: Topo): Topo => {
    if (bk) {
      topo.sections.push(bk.section);
      topo.notices.push(...bk.notices);
    }
    return topo;
  };
  if (!hadrEnabled(pick(await deps.exec(spec.role), "hadr"))) {
    return base({
      kind: "none",
      role: "standalone",
      self: [],
      nodes: [],
      lagUnit: "bytes",
      notices: [{ level: "info", text: t("topo.ag.disabled") }],
      sections: [],
    });
  }
  const replicasRs = await deps.exec(spec.cluster!);
  const replicas = rowsAsObjects<AgReplica>(replicasRs);
  const databasesRs = spec.databases ? await deps.exec(spec.databases) : null;
  const dbs = rowsAsObjects<AgDatabase>(databasesRs);
  // Atraso de cada réplica = filas de envio + redo (KB) somadas nos bancos → bytes.
  const lagOf = (replica: string | null) => {
    const mine = dbs.filter((d) => d.replica === replica);
    if (mine.length === 0) return null;
    return mine.reduce((s, d) => s + (num(d.fila_envio_kb) ?? 0) + (num(d.fila_redo_kb) ?? 0), 0) * 1024;
  };
  const names = [...new Set(replicas.map((r) => r.grupo).filter((g): g is string => !!g))];
  const ag: AgGroup[] = names.map((name) => {
    const rs = replicas.filter((r) => r.grupo === name);
    return {
      name,
      clusterType: (rs[0]?.tipo_cluster ?? "").toUpperCase(),
      requiredSync: num(rs[0]?.required_sync) ?? 0,
      replicas: rs,
      databases: [...new Set(dbs.filter((d) => d.grupo === name).map((d) => d.banco).filter((b): b is string => !!b))],
      writeBlocked: writeBlock(name, num(rs[0]?.required_sync) ?? 0, rs, dbs),
    };
  });
  // O secundário não enxerga o estado das outras réplicas (papel «?»): ficam fora dos nós. O
  // primário ele sabe quem é (sem saúde nem filas): entra no mapa, saudável enquanto esta
  // secundária estiver conectada a ele.
  const visible = replicas.filter((r) => r.replica && r.papel && r.papel !== "?");
  const localConn = (g: string | null) => replicas.find((r) => r.grupo === g && r.este_no === "sim")?.conexao ?? "";
  return base({
    kind: "ag",
    role: replicas.length === 0 ? "standalone" : agLocalRole(replicas),
    cluster: names.length ? `Always On «${names.join(", ")}»` : undefined,
    self: [],
    nodes: visible.map((r): HaNode => {
      const primary = (r.papel ?? "").toUpperCase() === "PRIMARY";
      const name = names.length > 1 ? `${r.grupo}/${r.replica}` : r.replica!;
      if (!r.saude && r.este_no !== "sim") {
        const up = localConn(r.grupo).toUpperCase() === "CONNECTED";
        return {
          name,
          group: r.grupo ?? undefined,
          role: primary ? "primary" : "replica",
          state: t(up ? "topo.ag.remoteUp" : "topo.ag.remoteDown"),
          healthy: up,
          lag: null,
          local: false,
          facts: [...agFacts(r, dbs), { label: t("topo.map.state"), value: t(up ? "topo.ag.remoteUp" : "topo.ag.remoteDown"), tone: up ? "ok" : "bad" }],
        };
      }
      return {
        name,
        group: r.grupo ?? undefined,
        role: primary ? "primary" : "replica",
        state: r.saude ?? "",
        healthy: (r.saude ?? "").toUpperCase() === "HEALTHY",
        lag: primary ? null : lagOf(r.replica),
        local: r.este_no === "sim",
        sync: !primary && (r.modo ?? "").toUpperCase() === "SYNCHRONOUS_COMMIT",
        facts: agFacts(r, dbs),
      };
    }),
    lagUnit: "bytes",
    notices: [
      ...(replicas.length === 0 ? [{ level: "info" as const, text: t("topo.ag.noGroups") }] : []),
      ...ag
        .filter((g) => g.writeBlocked)
        .map((g): Notice => ({ level: "warn", source: "blocked", text: t(g.writeBlocked!.ok ? "topo.ag.writesBlockedSome" : "topo.ag.writesBlocked", { group: g.name, ok: g.writeBlocked!.ok, n: g.writeBlocked!.need }) })),
    ],
    sections: [
      { id: "agReplicas", title: t("topo.ag.replicas"), empty: t("topo.ag.noGroups"), table: toTable(replicasRs) },
      { id: "agDatabases", title: t("topo.ag.databases"), empty: t("topo.ag.noDatabases"), table: toTable(databasesRs) },
    ],
    ag,
  });
}

/**
 * O commit no primário espera REQUIRED_SYNCHRONIZED_SECONDARIES_TO_COMMIT secundários
 * síncronos em SYNCHRONIZED. Conta os que estão (bancos todos sincronizados e conectado) e os
 * que daqui não dá para ver (de um secundário, os outros secundários): só acusa trava quando
 * nem contando os invisíveis chega ao exigido — foi o que deixou o cluster parado depois de
 * um failover interrompido (exigência em 1 e o único secundário suspenso).
 */
function writeBlock(group: string, need: number, rs: AgReplica[], dbs: AgDatabase[]): AgGroup["writeBlocked"] {
  if (need < 1) return undefined;
  let ok = 0;
  let unknown = 0;
  for (const r of rs) {
    const papel = (r.papel ?? "").toUpperCase();
    if (papel === "PRIMARY" || (r.modo ?? "").toUpperCase() !== "SYNCHRONOUS_COMMIT") continue;
    const mine = dbs.filter((d) => d.grupo === group && d.replica === r.replica);
    if (papel !== "SECONDARY" || mine.length === 0) {
      unknown++;
      continue;
    }
    const connected = !r.conexao || r.conexao.toUpperCase() === "CONNECTED";
    if (connected && mine.every((d) => !d.suspenso && (d.sincronizacao ?? "").toUpperCase() === "SYNCHRONIZED")) ok++;
  }
  return ok + unknown < need ? { ok, need } : undefined;
}

/** Fatos de uma réplica do AG: modo de commit, failover, conexão e bancos sincronizados. */
function agFacts(r: AgReplica, dbs: AgDatabase[]): NodeFact[] {
  const mine = dbs.filter((d) => d.grupo === r.grupo && d.replica === r.replica);
  const synced = mine.filter((d) => (d.sincronizacao ?? "").toUpperCase() === "SYNCHRONIZED").length;
  const suspended = mine.filter((d) => !!d.suspenso).length;
  const sync = (r.modo ?? "").toUpperCase() === "SYNCHRONOUS_COMMIT";
  const out: NodeFact[] = [
    { label: t("topo.map.commit"), value: t(sync ? "topo.map.modeSync" : "topo.map.modeAsync") },
    { label: "failover", value: t((r.failover ?? "").toUpperCase() === "AUTOMATIC" ? "topo.map.failAuto" : "topo.map.failManual") },
  ];
  if (r.conexao) out.push({ label: t("topo.map.connection"), value: r.conexao, tone: r.conexao.toUpperCase() === "CONNECTED" ? "ok" : "bad" });
  if (mine.length > 0) {
    out.push({
      label: t("topo.map.databases"),
      value: suspended ? t("topo.map.dbsSuspended", { n: suspended }) : t("topo.map.dbsSynced", { ok: synced, n: mine.length }),
      // Assíncrona fica SYNCHRONIZING o tempo todo: só é problema se estiver suspensa ou parada.
      tone: suspended ? "bad" : synced === mine.length || (!sync && mine.every((d) => (d.sincronizacao ?? "").toUpperCase() === "SYNCHRONIZING")) ? "ok" : "warn",
    });
  }
  return out;
}

/** Topologia do nó conectado (e do cluster, quando o motor enxerga). */
export async function loadTopology(profile: ConnectionProfile, deps: TopoDeps): Promise<Topo> {
  if (!TOPOLOGY[profile.driver]) throw new Error(t("topo.unsupported"));
  if (profile.driver === "postgres") return loadPostgres(profile, deps);
  if (profile.driver === "sqlserver") return loadSqlServer(deps);
  return loadMysql(profile, deps);
}

/** Erro de permissão vira uma dica de privilégio; o resto passa como veio. */
export function topoErrorText(e: unknown): string {
  const msg = String(e);
  return /permission|denied|privilege|not allowed|REPLICATION|VIEW SERVER STATE/i.test(msg) ? t("topo.noPermission") : msg;
}
