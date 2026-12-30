// Topologia de replicação e alta disponibilidade — queries nativas por engine + lógica
// pura de papel/lag/backup. Parte do "modo avançado (DBA)", recurso licenciado (`dba`).
// Aqui só se LÊ; as ações guiadas (switchover/failover) ficam em `haactions.ts`.
//   PostgreSQL: streaming nativo + Patroni (REST /cluster, quando o perfil tem a URL)
//   MySQL: source/replica clássico + Group Replication / InnoDB Cluster
//   SQL Server: Always On Availability Groups

import type { DriverKind } from "./types";
import type { MessageKey } from "./i18n";

export interface TopologySpec {
  /** Query que revela o papel do nó (1 coluna). */
  role: string;
  /** Réplicas conectadas (rodada no primário). */
  replicas: string;
  /** Lag deste nó quando ele é réplica. */
  replicaLag?: string;
  /** Membros do cluster (Group Replication / Availability Group), visto de qualquer nó. */
  cluster?: string;
  /** Estado por banco (Always On: fila de envio/redo de cada réplica). */
  databases?: string;
  /** Saúde de backup (msdb / arquivamento de WAL / binlog). */
  backups?: string;
}

const postgres: TopologySpec = {
  role: `SELECT pg_is_in_recovery() AS in_recovery`,
  replicas: `
    SELECT application_name AS aplicacao,
           client_addr::text AS endereco,
           state AS estado,
           sync_state AS sync,
           pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) AS lag_bytes
    FROM pg_stat_replication
    ORDER BY lag_bytes DESC NULLS LAST`,
  replicaLag: `
    SELECT pg_wal_lsn_diff(pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn()) AS lag_bytes,
           pg_last_xact_replay_timestamp()::text AS ultimo_replay`,
  // Sem catálogo de backups no PostgreSQL: o que dá para ver daqui é o arquivamento de WAL,
  // a base de qualquer backup com point-in-time recovery (pgBackRest, Barman, WAL-G…).
  backups: `
    SELECT current_setting('archive_mode') AS archive_mode,
           CASE WHEN current_setting('archive_command') NOT IN ('', '(disabled)') THEN current_setting('archive_command')
                ELSE NULLIF(current_setting('archive_library', true), '') END AS destino,
           archived_count AS arquivados,
           last_archived_wal AS ultimo_wal,
           to_char(last_archived_time, 'YYYY-MM-DD HH24:MI:SS') AS ultimo_arquivamento,
           failed_count AS falhas,
           to_char(last_failed_time, 'YYYY-MM-DD HH24:MI:SS') AS ultima_falha,
           (last_failed_time IS NOT NULL AND (last_archived_time IS NULL OR last_failed_time > last_archived_time)) AS falhando
    FROM pg_stat_archiver`,
};

// ---------------------------------------------------------------------------
// Slots de replicação (PostgreSQL)

/** Slots deste nó com o WAL que cada um segura (PG 13+: wal_status e margem até perder o slot). */
export const PG_SLOTS = `
    SELECT slot_name AS slot,
           slot_type AS tipo,
           database AS banco,
           CASE WHEN active THEN 'sim' ELSE '' END AS ativo,
           wal_status AS wal_status,
           pg_wal_lsn_diff(CASE WHEN pg_is_in_recovery() THEN pg_last_wal_receive_lsn() ELSE pg_current_wal_lsn() END, restart_lsn)::bigint AS retido_bytes,
           safe_wal_size AS margem_bytes,
           CASE WHEN database IS NULL OR database = current_database() THEN 'sim' ELSE '' END AS mesmo_banco
    FROM pg_replication_slots
    ORDER BY retido_bytes DESC NULLS LAST`;

/** PG 10–12: sem wal_status/safe_wal_size. */
export const PG_SLOTS_LEGACY = `
    SELECT slot_name AS slot,
           slot_type AS tipo,
           database AS banco,
           CASE WHEN active THEN 'sim' ELSE '' END AS ativo,
           pg_wal_lsn_diff(CASE WHEN pg_is_in_recovery() THEN pg_last_wal_receive_lsn() ELSE pg_current_wal_lsn() END, restart_lsn)::bigint AS retido_bytes,
           CASE WHEN database IS NULL OR database = current_database() THEN 'sim' ELSE '' END AS mesmo_banco
    FROM pg_replication_slots
    ORDER BY retido_bytes DESC NULLS LAST`;

export interface SlotRow {
  slot: string | null;
  tipo: string | null;
  banco: string | null;
  ativo: string | null;
  wal_status?: string | null;
  retido_bytes: string | null;
  margem_bytes?: string | null;
  mesmo_banco: string | null;
}

/** Slot inativo segurando mais que isso de WAL → aviso (o disco do pg_wal enche). */
export const SLOT_RETAIN_WARN_BYTES = 1024 ** 3;

/** Slots que põem o disco ou a réplica em risco. */
export function slotFindings(rows: SlotRow[]): Finding[] {
  const out: Finding[] = [];
  for (const r of rows) {
    const slot = r.slot ?? "?";
    const status = (r.wal_status ?? "").toLowerCase();
    if (status === "lost") {
      out.push({ level: "warn", key: "topo.slot.lost", params: { slot } });
      continue;
    }
    if (status === "unreserved") out.push({ level: "warn", key: "topo.slot.unreserved", params: { slot } });
    const retained = toNum(r.retido_bytes);
    if (r.ativo !== "sim" && retained != null && retained >= SLOT_RETAIN_WARN_BYTES) {
      out.push({ level: "warn", key: "topo.slot.inactive", params: { slot, size: formatLagBytes(retained) } });
    }
  }
  return out;
}

// MySQL: o papel sai de SHOW REPLICA STATUS ter linhas (é réplica) ou não
// (primário). O painel tenta REPLICA e cai para SLAVE nas versões antigas.
const mysql: TopologySpec = {
  role: `SHOW REPLICA STATUS`,
  replicas: `SHOW REPLICAS`,
  replicaLag: `SHOW REPLICA STATUS`,
};

// Group Replication / InnoDB Cluster: performance_schema enxerga o grupo inteiro de
// qualquer membro. Sem o plugin a tabela vem vazia (ou só com o próprio nó OFFLINE).
const MYSQL_GROUP = `
    SELECT m.MEMBER_ID AS member_id,
           m.MEMBER_HOST AS host,
           m.MEMBER_PORT AS porta,
           m.MEMBER_ROLE AS papel,
           m.MEMBER_STATE AS estado,
           m.MEMBER_VERSION AS versao,
           s.COUNT_TRANSACTIONS_IN_QUEUE AS fila_certificacao,
           s.COUNT_TRANSACTIONS_REMOTE_IN_APPLIER_QUEUE AS fila_aplicacao,
           IF(m.MEMBER_ID = @@server_uuid, 'sim', '') AS este_no
    FROM performance_schema.replication_group_members m
    LEFT JOIN performance_schema.replication_group_member_stats s ON s.MEMBER_ID = m.MEMBER_ID
    ORDER BY m.MEMBER_ROLE = 'PRIMARY' DESC, m.MEMBER_HOST, m.MEMBER_PORT`;

/** InnoDB Cluster (metadados do MySQL Shell) do nó conectado; falha/vazio em Group Replication "cru". */
export const MYSQL_IC_CLUSTER = `
    SELECT c.cluster_name, c.cluster_type, c.primary_mode, cs.domain_name AS clusterset
    FROM mysql_innodb_cluster_metadata.v2_this_instance ti
    JOIN mysql_innodb_cluster_metadata.clusters c ON c.cluster_id = ti.cluster_id
    LEFT JOIN mysql_innodb_cluster_metadata.clustersets cs ON cs.clusterset_id = c.clusterset_id`;

/** MySQL Routers registrados no cluster (ou no ClusterSet) do nó conectado. */
export const MYSQL_IC_ROUTERS = `
    SELECT r.router_name AS nome,
           r.address AS endereco,
           r.version AS versao,
           CAST(r.last_check_in AS char) AS ultimo_contato,
           r.attributes->>'$.RWEndpoint' AS porta_rw,
           r.attributes->>'$.ROEndpoint' AS porta_ro
    FROM mysql_innodb_cluster_metadata.routers r
    JOIN mysql_innodb_cluster_metadata.v2_this_instance ti
    JOIN mysql_innodb_cluster_metadata.clusters c ON c.cluster_id = ti.cluster_id
    WHERE r.cluster_id = c.cluster_id OR (c.clusterset_id IS NOT NULL AND r.clusterset_id = c.clusterset_id)
    ORDER BY r.address, r.router_name`;

const mysqlFull: TopologySpec = {
  ...mysql,
  cluster: MYSQL_GROUP,
  // Sem catálogo de backups no MySQL Community: o binlog é o que garante point-in-time recovery.
  backups: `
    SELECT @@log_bin AS log_bin,
           @@binlog_format AS formato,
           @@gtid_mode AS gtid_mode,
           @@binlog_expire_logs_seconds AS retencao_seg,
           @@sync_binlog AS sync_binlog`,
};

// SQL Server Always On: o primário enxerga todas as réplicas; um secundário, só a si mesmo.
const sqlserver: TopologySpec = {
  role: `SELECT CAST(SERVERPROPERTY('IsHadrEnabled') AS int) AS hadr`,
  replicas: "",
  // O secundário só vê o próprio estado, mas sabe quem é o primário do grupo (gs.primary_replica).
  cluster: `
    SELECT ag.name AS grupo,
           ar.replica_server_name AS replica,
           COALESCE(ars.role_desc, CASE WHEN ar.replica_server_name = gs.primary_replica THEN 'PRIMARY' END, '?') AS papel,
           ar.availability_mode_desc AS modo,
           ar.failover_mode_desc AS failover,
           ag.cluster_type_desc AS tipo_cluster,
           ag.required_synchronized_secondaries_to_commit AS required_sync,
           COALESCE(ars.connected_state_desc, '') AS conexao,
           COALESCE(ars.synchronization_health_desc, '') AS saude,
           (SELECT TOP 1 l.dns_name + ':' + CAST(l.port AS varchar(10))
              FROM sys.availability_group_listeners l WHERE l.group_id = ag.group_id) AS listener,
           CASE WHEN ars.is_local = 1 THEN 'sim' ELSE '' END AS este_no
    FROM sys.availability_groups ag
    JOIN sys.availability_replicas ar ON ar.group_id = ag.group_id
    LEFT JOIN sys.dm_hadr_availability_replica_states ars
           ON ars.replica_id = ar.replica_id AND ars.group_id = ag.group_id
    LEFT JOIN sys.dm_hadr_availability_group_states gs ON gs.group_id = ag.group_id
    ORDER BY ag.name, CASE WHEN ars.role_desc = 'PRIMARY' OR ar.replica_server_name = gs.primary_replica THEN 0 ELSE 1 END, ar.replica_server_name`,
  databases: `
    SELECT ag.name AS grupo,
           ar.replica_server_name AS replica,
           DB_NAME(drs.database_id) AS banco,
           drs.synchronization_state_desc AS sincronizacao,
           drs.synchronization_health_desc AS saude,
           CASE WHEN drs.is_suspended = 1 THEN ISNULL(drs.suspend_reason_desc, 'SUSPENDED') ELSE '' END AS suspenso,
           drs.log_send_queue_size AS fila_envio_kb,
           drs.redo_queue_size AS fila_redo_kb,
           CONVERT(varchar(19), drs.last_commit_time, 120) AS ultimo_commit
    FROM sys.dm_hadr_database_replica_states drs
    JOIN sys.availability_replicas ar ON ar.replica_id = drs.replica_id
    JOIN sys.availability_groups ag ON ag.group_id = drs.group_id
    ORDER BY ag.name, ar.replica_server_name, banco`,
  // O msdb só conhece os backups feitos NESTA instância: no Always On, cada réplica tem o seu.
  backups: `
    SELECT d.name AS banco,
           d.recovery_model_desc AS recuperacao,
           CONVERT(varchar(19), MAX(CASE WHEN b.type = 'D' THEN b.backup_finish_date END), 120) AS ultimo_full,
           CONVERT(varchar(19), MAX(CASE WHEN b.type = 'I' THEN b.backup_finish_date END), 120) AS ultimo_diff,
           CONVERT(varchar(19), MAX(CASE WHEN b.type = 'L' THEN b.backup_finish_date END), 120) AS ultimo_log,
           DATEDIFF(hour, MAX(CASE WHEN b.type = 'D' THEN b.backup_finish_date END), GETDATE()) AS horas_desde_full,
           DATEDIFF(minute, MAX(CASE WHEN b.type = 'L' THEN b.backup_finish_date END), GETDATE()) AS min_desde_log,
           CASE WHEN d.replica_id IS NULL THEN NULL
                WHEN sys.fn_hadr_backup_is_preferred_replica(d.name) = 1 THEN 'sim' ELSE '' END AS replica_preferida
    FROM sys.databases d
    LEFT JOIN msdb.dbo.backupset b ON b.database_name = d.name
    WHERE d.name NOT IN ('tempdb', 'model')
    GROUP BY d.name, d.recovery_model_desc, d.replica_id
    ORDER BY d.name`,
};

export const TOPOLOGY: Partial<Record<DriverKind, TopologySpec>> = {
  postgres,
  mysql: mysqlFull,
  doris: mysql, // Doris fala o protocolo MySQL (sem Group Replication)
  sqlserver,
};

/** PG: primário quando NÃO está em recovery. Aceita 't'/'f', 'true'/'false', '0'/'1'. */
export function pgIsPrimary(inRecovery: string | null): boolean {
  const v = String(inRecovery ?? "").trim().toLowerCase();
  return v === "f" || v === "false" || v === "0" || v === "no" || v === "";
}

/** MySQL: é réplica quando SHOW REPLICA STATUS devolve ao menos uma linha. */
export function mysqlIsReplica(replicaStatusRows: number): boolean {
  return replicaStatusRows > 0;
}

/** Lag em bytes → texto humano. `null`/negativo → "—". */
export function formatLagBytes(bytes: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i === 0 ? n : n.toFixed(1)} ${units[i]}`;
}

// ---------------------------------------------------------------------------
// Group Replication / InnoDB Cluster

/** Linha de membro do grupo (colunas de MYSQL_GROUP). */
export interface GroupMember {
  member_id?: string | null;
  host: string | null;
  porta?: string | null;
  versao?: string | null;
  fila_certificacao?: string | null;
  fila_aplicacao?: string | null;
  papel: string | null;
  estado: string | null;
  este_no: string | null;
}

/** O nó participa de um grupo de verdade? (ignora o próprio nó OFFLINE sem grupo). */
export function groupReplicationActive(members: GroupMember[]): boolean {
  return members.some((m) => !!m.host && (m.estado ?? "").toUpperCase() !== "OFFLINE");
}

/** Papel do nó conectado no grupo: PRIMARY → primário, SECONDARY → réplica. */
export function groupLocalRole(members: GroupMember[]): "primary" | "replica" | "?" {
  const me = members.find((m) => m.este_no === "sim");
  const role = (me?.papel ?? "").toUpperCase();
  return role === "PRIMARY" ? "primary" : role === "SECONDARY" ? "replica" : "?";
}

/** Membros fora de ONLINE (RECOVERING/UNREACHABLE/ERROR) — o que o DBA precisa ver primeiro. */
export function groupUnhealthy(members: GroupMember[]): GroupMember[] {
  return members.filter((m) => !!m.host && (m.estado ?? "").toUpperCase() !== "ONLINE");
}

// ---------------------------------------------------------------------------
// SQL Server Always On

export interface AgReplica {
  grupo: string | null;
  replica: string | null;
  papel: string | null;
  saude: string | null;
  este_no: string | null;
  modo?: string | null;
  failover?: string | null;
  tipo_cluster?: string | null;
  required_sync?: string | null;
  conexao?: string | null;
  listener?: string | null;
}

/** Linha de banco do AG (colunas de `databases`). */
export interface AgDatabase {
  grupo: string | null;
  replica: string | null;
  banco: string | null;
  sincronizacao: string | null;
  suspenso?: string | null;
  fila_envio_kb: string | null;
  fila_redo_kb: string | null;
}

/** Always On ligado na instância? (`SERVERPROPERTY('IsHadrEnabled')`). */
export function hadrEnabled(v: string | null): boolean {
  return String(v ?? "").trim() === "1";
}

/** Papel do nó conectado: PRIMARY em algum AG → primário; senão SECONDARY → réplica. */
export function agLocalRole(replicas: AgReplica[]): "primary" | "replica" | "?" {
  const local = replicas.filter((r) => r.este_no === "sim").map((r) => (r.papel ?? "").toUpperCase());
  if (local.includes("PRIMARY")) return "primary";
  if (local.includes("SECONDARY")) return "replica";
  return "?";
}

/** Réplicas com saúde diferente de HEALTHY (as que o DBA olha primeiro). */
export function agUnhealthy(replicas: AgReplica[]): AgReplica[] {
  return replicas.filter((r) => !!r.papel && r.papel !== "?" && (r.saude ?? "").toUpperCase() !== "HEALTHY");
}

// ---------------------------------------------------------------------------
// Patroni (REST GET /cluster)

export interface PatroniMember {
  name: string;
  role: string;
  state: string;
  host: string;
  port: number | null;
  timeline: number | null;
  /** Lag em bytes; null quando o Patroni reporta "unknown"/ausente (ex.: o líder). */
  lag: number | null;
  /** API do nó como o Patroni anuncia (`api_url`). */
  apiUrl?: string | null;
  /** Parâmetros esperando restart neste nó (`pending_restart_reason`; Patroni 3+). Vazio = nenhum. */
  pendingRestart?: Array<{ name: string; old: string | null; new: string | null }>;
}

export interface PatroniCluster {
  scope: string | null;
  paused: boolean;
  members: PatroniMember[];
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (v == null ? "" : String(v));

function pendingOf(m: Record<string, unknown>): Array<{ name: string; old: string | null; new: string | null }> {
  if (m.pending_restart !== true) return [];
  const reason = m.pending_restart_reason;
  if (!reason || typeof reason !== "object") return [{ name: "?", old: null, new: null }];
  return Object.entries(reason as Record<string, { old_value?: unknown; new_value?: unknown }>).map(([name, v]) => ({
    name,
    old: v?.old_value == null ? null : String(v.old_value),
    new: v?.new_value == null ? null : String(v.new_value),
  }));
}

/** Normaliza o JSON de `GET /cluster` (Patroni 2.x–4.x). Líder primeiro, depois por nome. */
export function parsePatroniCluster(json: unknown): PatroniCluster {
  const o = (json ?? {}) as Record<string, unknown>;
  const raw = Array.isArray(o.members) ? (o.members as Record<string, unknown>[]) : [];
  const members = raw.map((m) => ({
    name: str(m.name),
    role: str(m.role),
    state: str(m.state),
    host: str(m.host),
    port: num(m.port),
    timeline: num(m.timeline),
    // Patroni 4 separa receive_lag/replay_lag; o `lag` (replay) continua presente.
    lag: num(m.lag) ?? num(m.replay_lag),
    apiUrl: typeof m.api_url === "string" ? m.api_url : null,
    pendingRestart: pendingOf(m),
  }));
  const leader = (r: string) => (r === "leader" || r === "standby_leader" ? 0 : 1);
  members.sort((a, b) => leader(a.role) - leader(b.role) || a.name.localeCompare(b.name));
  return { scope: typeof o.scope === "string" ? o.scope : null, paused: o.pause === true, members };
}

/** Chave i18n do papel do Patroni (o painel traduz). */
export function patroniRoleKey(role: string): MessageKey | null {
  switch (role) {
    case "leader":
      return "topo.patroni.leader";
    case "standby_leader":
      return "topo.patroni.standbyLeader";
    case "sync_standby":
      return "topo.patroni.syncStandby";
    case "replica":
      return "topo.patroni.replica";
    default:
      return null;
  }
}

/** Membros que não estão rodando/replicando normalmente. */
export function patroniUnhealthy(c: PatroniCluster): PatroniMember[] {
  return c.members.filter((m) => !["running", "streaming"].includes(m.state));
}

/** Linhas de ResultSet → objetos por nome de coluna (minúsculas), para as funções acima. */
export function rowsAsObjects<T>(rs: { columns: { name: string }[]; rows: (string | null)[][] } | null): T[] {
  if (!rs) return [];
  const names = rs.columns.map((c) => c.name.toLowerCase());
  return rs.rows.map((r) => Object.fromEntries(names.map((n, i) => [n, r[i]])) as T);
}

// ---------------------------------------------------------------------------
// Saúde de backup

/** Aviso que não é de um nó: pausa, backup, threads paradas. `info` não pesa na saúde. */
export interface Notice {
  level: "warn" | "info";
  text: string;
  /** Origem «backup»: o vigia consulta backups mais devagar e reaproveita o último.
   *  «blocked»: gravações travadas no AG, que a Topologia mostra em destaque com as saídas. */
  source?: "backup" | "blocked";
}

export interface Finding {
  level: Notice["level"];
  key: MessageKey;
  params?: Record<string, string>;
}

/** Sem backup completo há mais que isso → aviso. */
export const BACKUP_FULL_MAX_HOURS = 24 * 7;
/** Banco em recuperação FULL sem backup de log há mais que isso → aviso. */
export const BACKUP_LOG_MAX_MINUTES = 24 * 60;

export interface SqlBackupRow {
  banco: string | null;
  recuperacao: string | null;
  horas_desde_full: string | null;
  min_desde_log: string | null;
  /** null = fora do Always On; "sim" = réplica preferida para backup; "" = não é. */
  replica_preferida: string | null;
}

const toNum = (v: string | null | undefined): number | null => {
  if (v == null || String(v).trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** SQL Server: bancos sem backup completo recente ou sem backup de log (recuperação FULL).
 *  Num AG, só cobra da réplica preferida para backup — nas outras, o msdb não tem os backups. */
export function sqlServerBackupFindings(rows: SqlBackupRow[]): Finding[] {
  const out: Finding[] = [];
  for (const r of rows) {
    const db = r.banco ?? "?";
    if (r.replica_preferida === "") continue;
    const full = toNum(r.horas_desde_full);
    if (full == null) out.push({ level: "warn", key: "topo.backup.noFull", params: { db } });
    else if (full > BACKUP_FULL_MAX_HOURS) out.push({ level: "warn", key: "topo.backup.staleFull", params: { db } });
    const model = (r.recuperacao ?? "").toUpperCase();
    if (model === "FULL" || model === "BULK_LOGGED") {
      const log = toNum(r.min_desde_log);
      if (log == null || log > BACKUP_LOG_MAX_MINUTES) out.push({ level: "warn", key: "topo.backup.noLog", params: { db } });
    }
  }
  return out;
}

const truthy = (v: string | null | undefined) => ["t", "true", "1", "on", "yes"].includes(String(v ?? "").trim().toLowerCase());

/** PostgreSQL: arquivamento de WAL desligado (info) ou falhando (aviso). */
export function pgArchiveFindings(row: { archive_mode: string | null; falhando: string | null } | undefined): Finding[] {
  if (!row) return [];
  const mode = String(row.archive_mode ?? "").toLowerCase();
  if (mode === "off" || mode === "") return [{ level: "info", key: "topo.backup.pgArchiveOff" }];
  return truthy(row.falhando) ? [{ level: "warn", key: "topo.backup.pgArchiveFailing" }] : [];
}

/** MySQL: sem binlog não há point-in-time recovery (nem réplica). */
export function mysqlBinlogFindings(row: { log_bin: string | null } | undefined): Finding[] {
  if (!row) return [];
  return truthy(row.log_bin) ? [] : [{ level: "warn", key: "topo.backup.mysqlBinlogOff" }];
}

// ---------------------------------------------------------------------------
// Nomes de coluna (os aliases das queries são identificadores; a tela traduz)

const TOPO_COLS: Record<string, MessageKey> = {
  aplicacao: "topo.col.application",
  endereco: "topo.col.address",
  estado: "topo.col.state",
  sync: "topo.col.sync",
  lag_bytes: "topo.col.lag",
  host: "topo.col.host",
  porta: "topo.col.port",
  papel: "topo.col.role",
  versao: "topo.col.version",
  fila_certificacao: "topo.col.certQueue",
  fila_aplicacao: "topo.col.applierQueue",
  este_no: "topo.col.thisNode",
  grupo: "topo.col.group",
  replica: "topo.col.replica",
  modo: "topo.col.mode",
  failover: "topo.col.failover",
  tipo_cluster: "topo.col.clusterType",
  conexao: "topo.col.connection",
  saude: "topo.col.health",
  listener: "topo.col.listener",
  banco: "topo.col.database",
  sincronizacao: "topo.col.sync",
  suspenso: "topo.col.suspended",
  fila_envio_kb: "topo.col.sendQueue",
  fila_redo_kb: "topo.col.redoQueue",
  ultimo_commit: "topo.col.lastCommit",
  recuperacao: "topo.col.recovery",
  ultimo_full: "topo.col.lastFull",
  ultimo_diff: "topo.col.lastDiff",
  ultimo_log: "topo.col.lastLog",
  replica_preferida: "topo.col.preferred",
  archive_mode: "topo.col.archiveMode",
  destino: "topo.col.destination",
  arquivados: "topo.col.archived",
  ultimo_wal: "topo.col.lastWal",
  ultimo_arquivamento: "topo.col.lastArchived",
  falhas: "topo.col.failures",
  ultima_falha: "topo.col.lastFailure",
  falhando: "topo.col.failing",
  log_bin: "topo.col.binlog",
  formato: "topo.col.format",
  gtid_mode: "topo.col.gtid",
  retencao_seg: "topo.col.retention",
  sync_binlog: "topo.col.syncBinlog",
  nome: "topo.col.name",
  ultimo_contato: "topo.col.lastCheckIn",
  porta_rw: "topo.col.rwPort",
  porta_ro: "topo.col.roPort",
  slot: "topo.col.slot",
  tipo: "topo.col.type",
  ativo: "topo.col.active",
  wal_status: "topo.col.walStatus",
  retido_bytes: "topo.col.retained",
  margem_bytes: "topo.col.margin",
};

/** Chave i18n do nome de coluna (null = mostra o nome cru, ex.: colunas do SHOW REPLICAS). */
export function topoColKey(name: string): MessageKey | null {
  return TOPO_COLS[name.toLowerCase()] ?? null;
}

/** Colunas que só servem às ações (ex.: o UUID do membro), fora da tela. */
export const HIDDEN_TOPO_COLS = new Set(["member_id", "horas_desde_full", "min_desde_log", "required_sync", "mesmo_banco"]);

/** Valores-marcador das queries ("sim" em este_no/replica_preferida) → símbolo neutro. */
export function topoCell(column: string, v: string | null): string | null {
  const c = column.toLowerCase();
  if ((c === "este_no" || c === "replica_preferida" || c === "ativo") && v === "sim") return "✓";
  if (c === "retido_bytes" || c === "margem_bytes") return v == null ? null : formatLagBytes(Number(v));
  if (c === "falhando") return truthy(v) ? "✓" : "";
  return v;
}
