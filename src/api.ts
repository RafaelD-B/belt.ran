import { invoke } from "@tauri-apps/api/core";
import type { ConnectionProfile, DriverKind, QueryOutcome, StreamPage } from "./types";
import type { AgentAuditEntry } from "./agentaudit";
import { perfTime } from "./perf";

function toBackendProfile(p: ConnectionProfile) {
  return {
    driver: p.driver,
    host: p.host,
    port: p.port,
    user: p.user,
    password: p.password,
    database: p.database || null,
    tls: p.tls ?? "disable",
    ssh: p.ssh ?? null,
    options: p.options ?? {},
  };
}

/** `claude mcp add …` com o caminho real deste executável (onboarding do MCP). */
export async function agentMcpCommand(): Promise<string> {
  return invoke("agent_mcp_command");
}

/** Log de auditoria do servidor MCP, mais recente primeiro. */
export async function agentAudit(limit = 1000): Promise<AgentAuditEntry[]> {
  return invoke("agent_audit", { limit });
}

/* Senhas: gravadas no Keychain do macOS via backend, nunca em localStorage. */

export async function keychainSet(profileId: string, password: string): Promise<void> {
  await invoke("keychain_set", { profileId, password });
}

export async function keychainGet(profileId: string): Promise<string> {
  return invoke("keychain_get", { profileId });
}

export async function keychainDelete(profileId: string): Promise<void> {
  await invoke("keychain_delete", { profileId });
}

/** Store durável em disco (sobrevive a reinstalar o app). "" quando ausente. */
export async function readAppStore(name: string): Promise<string> {
  return invoke("read_app_store", { name });
}

export async function writeAppStore(name: string, content: string): Promise<void> {
  await invoke("write_app_store", { name, content });
}

/** Consulta do assistente de IA: guarda estrita (uma consulta, sem escrita) e resultado com máscara automática. */
export async function aiRunQuery(sessionId: string, driver: DriverKind, sql: string, maxRows = 200): Promise<QueryOutcome> {
  return invoke("ai_run_query", { sessionId, driver, sql, maxRows });
}

/** Selo do `gates.json`: `legacy` (ainda não selado), `valid` ou `tampered` (alterado fora do belt.ran). */
export type GatesIntegrity = "legacy" | "valid" | "tampered";

export async function gatesIntegrity(): Promise<GatesIntegrity> {
  return invoke("gates_integrity");
}

/** Confia no `gates.json` atual: sela o conteúdo e libera os agentes. */
export async function gatesTrust(): Promise<void> {
  await invoke("gates_trust");
}

export interface TestResult {
  server_version: string | null;
  elapsed_ms: number;
}

export async function testConnection(profile: ConnectionProfile): Promise<TestResult> {
  return invoke("test_connection", { profile: toBackendProfile(profile) });
}

export async function createSession(profile: ConnectionProfile): Promise<string> {
  return perfTime(
    "connect.session",
    () => invoke<string>("create_session", { profile: toBackendProfile(profile) }),
    `${profile.driver}${profile.ssh ? "+ssh" : ""}`,
  );
}

export async function closeSession(sessionId: string): Promise<void> {
  await invoke("close_session", { sessionId });
}

/** Origem (schema.tabela.coluna) de cada coluna que o SELECT devolveria, sem executá-lo.
 *  `null` = o engine não informa (o front usa o fallback por parse do SQL). */
export async function describeColumns(
  sessionId: string,
  sql: string,
): Promise<({ schema: string | null; table: string; column: string } | null)[] | null> {
  return invoke("describe_columns", { sessionId, sql });
}

export async function execute(
  sessionId: string,
  sql: string,
  maxRows = 10_000,
): Promise<QueryOutcome> {
  return invoke("execute", { sessionId, sql, maxRows });
}

export async function cancelQuery(sessionId: string): Promise<void> {
  await invoke("cancel", { sessionId });
}

export async function readTextFile(path: string): Promise<string> {
  return invoke("read_text_file", { path });
}

export async function readFileBase64(path: string): Promise<string> {
  return invoke("read_file_base64", { path });
}

export interface DirEntry {
  name: string;
  path: string;
  is_dir: boolean;
}

export async function listDir(path: string): Promise<DirEntry[]> {
  return invoke("list_dir", { path });
}

export interface StreamStartPayload {
  stream_id: string;
}

export async function streamStart(
  profile: ConnectionProfile,
  sql: string,
  pageSize = 5_000,
): Promise<StreamStartPayload> {
  return invoke("stream_start", { profile: toBackendProfile(profile), sql, pageSize });
}

export async function streamNext(streamId: string): Promise<StreamPage> {
  return invoke("stream_next", { streamId });
}

export async function streamStop(streamId: string): Promise<void> {
  await invoke("stream_stop", { streamId });
}

/* Agentes: o que está rodando e o que espera aprovação (botão «Revogar todos os agentes»). */

export async function agentLive(): Promise<Array<{ id: string; connection_id?: string }>> {
  return invoke("agent_live");
}

export async function agentLiveCancel(id: string): Promise<void> {
  await invoke("agent_live_cancel", { id });
}

export async function agentApprovalsPending(): Promise<Array<{ id: string }>> {
  return invoke("agent_approvals_pending");
}

export async function agentApprovalDecide(id: string, approve: boolean): Promise<void> {
  await invoke("agent_approval_decide", { id, approve });
}
