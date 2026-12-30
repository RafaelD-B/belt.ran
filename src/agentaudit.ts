// Auditoria do servidor MCP (`beltran mcp`): o processo do agente grava cada
// chamada em `agent-audit.jsonl` (src-tauri/src/agent/audit.rs) e a aba
// «Atividade dos agentes» lê pelo comando `agent_audit`. Aqui ficam o tipo da
// linha e a lógica pura da view (filtros, resumo, tempo limite por conexão).

/** Desfecho de uma chamada (= `audit::Status` no Rust). */
export type AgentAuditStatus = "ok" | "error" | "blocked" | "timeout" | "cancelled";

export const AGENT_AUDIT_STATUSES: AgentAuditStatus[] = ["ok", "error", "blocked", "timeout", "cancelled"];

/** Uma linha do log (= `audit::Entry`). */
export interface AgentAuditEntry {
  /** Epoch em ms. */
  ts: number;
  /** Cliente MCP, ex.: "claude-code 2.1.0". */
  client?: string;
  tool: "query" | "describe" | string;
  connection: string;
  connection_id: string;
  /** Banco escolhido pelo agente (`database`), quando o Gate permite mais de um. */
  database?: string;
  driver: string;
  environment?: string;
  query: string;
  status: AgentAuditStatus;
  rows?: number;
  affected?: number;
  elapsed_ms: number;
  error?: string;
  /** Escrita que passou pela aprovação humana. */
  approval?: "approved" | "denied" | "expired";
  /** Marcas de segurança: `injection:N`, `hidden-text:N`, `truncated:N`, `tripwire`, `objects`. */
  flags?: string[];
}

/** Pedido de escrita esperando aprovação (= `approval::Request` no Rust). */
export interface AgentApprovalRequest {
  id: string;
  ts: number;
  expires_at: number;
  client?: string;
  connection: string;
  connection_id: string;
  driver: string;
  environment?: string;
  /** Banco escolhido pelo agente (Gate com vários bancos): onde a escrita vai rodar. */
  database?: string;
  query: string;
  /** "read" = Gate com «ler com aprovação»; ausente = escrita. */
  kind?: "write" | "read";
}

/** Política de escrita efetiva (= `StoredProfile::write_policy` no Rust). */
export function agentWritePolicy(p: {
  readOnly?: boolean;
  environment?: string;
  agentWrites?: "allow" | "approve" | "block";
}): "allow" | "approve" | "block" {
  if (p.readOnly) return "block";
  const prod = p.environment === "production";
  if (p.agentWrites === "approve") return "approve";
  if (p.agentWrites === "block") return "block";
  return prod ? "block" : "allow";
}

/** Tempo limite padrão de uma query do agente (= `AGENT_TIMEOUT_DEFAULT_SECS`). */
export const AGENT_TIMEOUT_DEFAULT = 60;
/** Teto do tempo limite por conexão (= `AGENT_TIMEOUT_MAX_SECS`). */
export const AGENT_TIMEOUT_MAX = 3600;

/**
 * Valor do campo «tempo limite» do formulário → o que vai no perfil.
 * Vazio, inválido ou igual ao padrão = `undefined` (o servidor usa o padrão);
 * fora da faixa é trazido para [1, AGENT_TIMEOUT_MAX].
 */
export function normalizeAgentTimeout(raw: string | number | undefined | null): number | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === "") return undefined;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return undefined;
  const v = Math.min(AGENT_TIMEOUT_MAX, Math.max(1, n));
  return v === AGENT_TIMEOUT_DEFAULT ? undefined : v;
}

export interface AgentAuditFilter {
  /** id da conexão; vazio = todas. */
  connectionId: string;
  /** vazio = todos. */
  status: AgentAuditStatus | "";
  /** Busca livre no SQL, na conexão, no cliente e no erro (sem caixa). */
  text: string;
  /** Banco escolhido pelo agente (`database`); vazio/ausente = todos. */
  database?: string;
}

export function filterAudit(entries: AgentAuditEntry[], f: AgentAuditFilter): AgentAuditEntry[] {
  const q = f.text.trim().toLowerCase();
  return entries.filter(
    (e) =>
      (!f.connectionId || e.connection_id === f.connectionId) &&
      (!f.status || e.status === f.status) &&
      (!f.database || e.database === f.database) &&
      (!q ||
        e.query.toLowerCase().includes(q) ||
        e.connection.toLowerCase().includes(q) ||
        (e.client ?? "").toLowerCase().includes(q) ||
        (e.error ?? "").toLowerCase().includes(q)),
  );
}

/** Contagem por desfecho (para os chips do topo da view). */
export function auditSummary(entries: AgentAuditEntry[]): Record<AgentAuditStatus, number> {
  const out: Record<AgentAuditStatus, number> = { ok: 0, error: 0, blocked: 0, timeout: 0, cancelled: 0 };
  for (const e of entries) if (e.status in out) out[e.status] += 1;
  return out;
}

/** Conexões presentes no log (id → nome mais recente), para o filtro. */
export function auditConnections(entries: AgentAuditEntry[]): { id: string; name: string }[] {
  const seen = new Map<string, string>();
  for (const e of entries) if (!seen.has(e.connection_id)) seen.set(e.connection_id, e.connection);
  return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Bancos que o agente escolheu, presentes no log (para o filtro); vazio quando nenhum Gate usou `database`. */
export function auditDatabases(entries: AgentAuditEntry[]): string[] {
  return [...new Set(entries.map((e) => e.database).filter((d): d is string => !!d))].sort((a, b) => a.localeCompare(b));
}

/** Atividade de agentes por conexão/Gate (id → contagem, bloqueios e última chamada). */
export interface ConnActivity {
  count: number;
  blocked: number;
  /** Epoch ms da chamada mais recente. */
  last: number;
}
export function activityByConnection(entries: AgentAuditEntry[]): Map<string, ConnActivity> {
  const out = new Map<string, ConnActivity>();
  for (const e of entries) {
    const a = out.get(e.connection_id) ?? { count: 0, blocked: 0, last: 0 };
    a.count += 1;
    if (e.status === "blocked") a.blocked += 1;
    a.last = Math.max(a.last, e.ts);
    out.set(e.connection_id, a);
  }
  return out;
}

/** Uma barra da linha do tempo: chamadas de uma hora, separadas por desfecho. */
export interface TimelineBucket {
  /** Início da hora (epoch ms). */
  start: number;
  ok: number;
  /** blocked + error + timeout + cancelled — o que merece atenção. */
  bad: number;
  total: number;
}

/** Agrupa as chamadas por hora, nas últimas `hours` (a última barra é a hora de `now`). Puro. */
export function bucketAudit(entries: AgentAuditEntry[], now: number, hours = 24): TimelineBucket[] {
  const HOUR = 3_600_000;
  const end = Math.floor(now / HOUR) * HOUR;
  const first = end - (hours - 1) * HOUR;
  const out: TimelineBucket[] = Array.from({ length: hours }, (_, i) => ({ start: first + i * HOUR, ok: 0, bad: 0, total: 0 }));
  for (const e of entries) {
    if (e.ts < first || e.ts >= end + HOUR) continue;
    const b = out[Math.floor((e.ts - first) / HOUR)];
    b.total += 1;
    if (e.status === "ok") b.ok += 1;
    else b.bad += 1;
  }
  return out;
}

/** Janela em que um agente conta como «em uso» (a auditoria é gravada ao fim de cada chamada). */
export const AGENT_IN_USE_MS = 30_000;

/** O agente deste Gate fez uma chamada há pouco? (a bolinha verde da barra lateral) */
export function isAgentInUse(a: ConnActivity | undefined, now: number): boolean {
  return !!a && now - a.last <= AGENT_IN_USE_MS && now >= a.last - 5_000;
}

/** Duração legível: "850 ms", "1.2 s", "2 min 5 s". */
export function fmtElapsed(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s - m * 60)} s`;
}

/** «email, cpf ; observacao» → ["email","cpf","observacao"] (vazio = undefined). */
export function parseMaskColumns(raw: string): string[] | undefined {
  const cols = [...new Set(raw.split(/[,;\s]+/).map((c) => c.trim()).filter(Boolean))];
  return cols.length ? cols : undefined;
}

/** A atividade como tabela (para exportar em CSV): uma linha por chamada, mais antiga primeiro. */
export function auditToResultSet(entries: AgentAuditEntry[]): import("./types").ResultSet {
  const cols = ["time", "agent", "tool", "gate", "database", "outcome", "rows", "elapsed_ms", "approval", "query", "error"];
  const rows = [...entries]
    .sort((a, b) => a.ts - b.ts)
    .map((e) => [
      new Date(e.ts).toISOString(),
      e.client ?? "",
      e.tool,
      e.connection,
      e.database ?? "",
      e.status,
      e.rows === undefined ? "" : String(e.rows),
      String(e.elapsed_ms),
      e.approval ?? "",
      e.query,
      e.error ?? "",
    ]);
  return { columns: cols.map((name) => ({ name, type_name: "text" })), rows, truncated: false, affected_rows: null };
}

/** Dia de um registro relativo a `now` (fuso local), para a coluna «Quando» mostrar só a hora hoje. */
export function auditDay(ts: number, now: number): "today" | "yesterday" | "older" {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const t0 = start.getTime();
  if (ts >= t0) return "today";
  start.setDate(start.getDate() - 1);
  return ts >= start.getTime() ? "yesterday" : "older";
}

/**
 * Opções do filtro por conexão: Gates + ids que só existem no log. Quando dois ids têm o mesmo
 * nome (ex.: a conexão de antes dos Gates e o Gate atual), o que só está no log ganha `logOnly`.
 */
export function auditConnectionOptions(
  logConns: { id: string; name: string }[],
  gates: { id: string; name: string }[],
  logOnly: (name: string) => string,
): { id: string; name: string }[] {
  const gateIds = new Set(gates.map((g) => g.id));
  const byId = new Map(logConns.map((c) => [c.id, c.name]));
  for (const g of gates) byId.set(g.id, g.name);
  const count = new Map<string, number>();
  for (const name of byId.values()) count.set(name, (count.get(name) ?? 0) + 1);
  return [...byId]
    .map(([id, name]) => ({ id, name: (count.get(name) ?? 0) > 1 && !gateIds.has(id) ? logOnly(name) : name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
