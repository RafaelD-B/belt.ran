// Gates: o que o agente enxerga. Objeto próprio, separado das conexões do dev
// (`gates.json`, lido pelo `beltran mcp`), com credencial própria no Keychain.
// Espelho do Rust: src-tauri/src/agent/gates.rs.

import { fieldSpecFor, ENGINES } from "./engines";
import { effectivePolicy, type AgentPolicy } from "./teams";
import type { MessageKey } from "./i18n";
import type { ConnectionProfile, DriverKind, SshConfig, TlsMode } from "./types";

/** = `GATES_STORE` em `agent/gates.rs`. */
export const GATES_STORE = "gates.json";

export type GateWrites = "block" | "approve" | "allow";
export type GateEnvironment = NonNullable<ConnectionProfile["environment"]>;

export interface Gate {
  id: string;
  /** Papel: o nome que o agente usa em `query` («analista-leitura»). */
  name: string;
  /** Para o agente escolher o Gate certo (o que é, quando usar). */
  description?: string;
  driver: DriverKind;
  host: string;
  port: number;
  user: string;
  database?: string;
  /** Outros bancos do MESMO servidor que o agente pode escolher (`database` em query/describe). Vazio = só o `database`. */
  databases?: string[];
  tls: TlsMode;
  ssh?: SshConfig | null;
  options?: Record<string, string>;
  environment?: GateEnvironment;
  /** Padrão "block": o Gate é opt-in a escrita. Produção nunca é "allow". */
  writes: GateWrites;
  /** Ausente = ligado. */
  maskAuto?: boolean;
  maskColumns?: string[];
  /** Ausente = padrão (60 s). */
  timeoutSecs?: number;
  /** Só executa runbooks do time (`run_doc`), sem SQL livre. */
  runbookOnly?: boolean;
  /** Veio de uma conexão do dev e usa a MESMA senha dela (migração): a UI pede
   *  para trocar por um usuário só-leitura. Some quando o usuário grava uma senha. */
  inheritedCredential?: boolean;
  /** Desligado pelo próprio dono (o agente não o enxerga). Ausente = ligado. */
  enabled?: boolean;
  /** Fim do acesso (epoch ms): passado esse instante o agente deixa de enxergar o Gate. Ausente = sem prazo. */
  expiresAt?: number;
  /** Teto de chamadas por hora (janela móvel, todos os agentes juntos). Ausente = sem teto. */
  maxQueriesPerHour?: number;
  /** Teto de linhas devolvidas por hora. Ausente = sem teto. */
  maxRowsPerHour?: number;
  /** Gate vindo do time: id do Gate compartilhado e a política (teto) do time.
   *  O Rust aplica a mais restritiva entre esta e a do próprio Gate. */
  teamGateId?: string;
  teamPolicy?: AgentPolicy;
  /** Usuário de banco criado pelo belt.ran para este Gate («gate a partir da conexão»): permite
   *  removê-lo do banco ao excluir/revogar, usando a conexão de admin que o criou. */
  managed?: { adminProfileId: string; role: string; host?: string; database?: string; databases?: string[] };
  /** Só estes agentes (trecho do nome que o cliente MCP informa) enxergam o Gate; vazio = todos.
   *  O nome é autodeclarado pelo cliente: organiza, não é segurança. */
  clients?: string[];
  /** Proteções contra injeção de prompt e excesso de alcance (todas opcionais; `agent/inject.rs`, `objects.rs`). */
  /** "approve": toda leitura do agente espera uma pessoa no app (como as escritas). Ausente = leitura livre. */
  reads?: "approve";
  /** Só estes objetos (padrões `tabela`, `schema.*`, `prefixo_*`) ficam acessíveis; vazio = todos. */
  allowObjects?: string[];
  /** Objetos-isca: o agente que citar um deles tem o Gate desligado na hora. */
  decoys?: string[];
  /** Detecção de «instruções para uma IA» nos dados: "flag" (padrão) avisa, "redact" troca a célula, "off" desliga. */
  injection?: "flag" | "redact" | "off";
  /** Teto de caracteres por célula devolvida ao agente. Ausente = 2000; 0 = sem teto. */
  maxCellChars?: number;
}

/** Engines em que a lista de objetos funciona (= `objects::supported` no Rust: tudo menos Redis e MCP). */
export const OBJECT_LIST_ENGINES: DriverKind[] = ["postgres", "mysql", "sqlite", "sqlserver", "clickhouse", "doris", "mongodb", "kafka", "dynamodb"];

/** «pedidos, vendas.*» → ["pedidos","vendas.*"] (sem repetição; vazio = undefined). */
export function parseNameList(raw: string): string[] | undefined {
  const list = [...new Set(raw.split(/[,;\n]+/).map((c) => c.trim()).filter(Boolean))];
  return list.length ? list : undefined;
}

/** Teto de caracteres por célula: vazio = padrão; 0 = sem teto; inteiro positivo = o teto. */
export function parseCellCap(raw: string): number | undefined {
  if (raw.trim() === "") return undefined;
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Chave do segredo no Keychain (= `SECRET_PREFIX` em `agent/gates.rs`). */
export const gateSecretKey = (id: string) => `gate:${id}`;

export function blankGate(driver: DriverKind = "postgres"): Gate {
  return {
    id: crypto.randomUUID(),
    name: "",
    driver,
    host: "localhost",
    port: ENGINES[driver].defaultPort,
    user: "",
    tls: "disable",
    environment: "dev",
    writes: "block",
  };
}

/** Opções de escrita permitidas: produção nunca tem escrita livre. */
export function gateWritesOptions(environment: GateEnvironment | undefined): GateWrites[] {
  return environment === "production" ? ["block", "approve"] : ["block", "approve", "allow"];
}

/** Política efetiva (= `StoredProfile::write_policy` no Rust para um Gate). */
export function effectiveWrites(g: Pick<Gate, "writes" | "environment">): GateWrites {
  return g.environment === "production" && g.writes === "allow" ? "block" : g.writes;
}

export const HOUR_MS = 3_600_000;
/** Durações oferecidas para «dar acesso por…». */
export const GRANT_PRESETS = [
  { id: "1h", ms: HOUR_MS },
  { id: "4h", ms: 4 * HOUR_MS },
  { id: "24h", ms: 24 * HOUR_MS },
  { id: "7d", ms: 7 * 24 * HOUR_MS },
] as const;

export const isExpired = (g: Pick<Gate, "expiresAt">, now: number) => g.expiresAt !== undefined && now >= g.expiresAt;

/** Liga o Gate por uma duração (substitui qualquer prazo anterior). */
export const grantFor = (g: Gate, ms: number, now: number): Gate => ({ ...g, enabled: undefined, expiresAt: now + ms });

/** Tempo restante legível, como partes para o i18n: minutos (arredondados para cima), horas+min ou dias. */
export function remainingParts(ms: number): { key: "gates.in.min" | "gates.in.hour" | "gates.in.day"; n: number; m: number } {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  if (min < 60) return { key: "gates.in.min", n: min, m: 0 };
  if (min < 48 * 60) return { key: "gates.in.hour", n: Math.floor(min / 60), m: min % 60 };
  return { key: "gates.in.day", n: Math.floor(min / (24 * 60)), m: 0 };
}

/** Número inteiro positivo do campo (vazio/inválido = sem teto). */
export function parseLimit(raw: string): number | undefined {
  const n = Math.round(Number(raw));
  return raw.trim() !== "" && Number.isFinite(n) && n > 0 ? n : undefined;
}

/** O que o agente de fato recebe: política do Gate ∩ política do time (a mais restritiva
 *  vence; = `Gate::is_enabled` / `effective_writes` no Rust). */
export function effectiveGateAccess(g: Gate, now = Date.now()): { enabled: boolean; writes: GateWrites } {
  const own: AgentPolicy = { agentAccess: g.enabled !== false && !isExpired(g, now), readOnly: false, writes: effectiveWrites(g) };
  const eff = g.teamPolicy ? effectivePolicy(own, g.teamPolicy) : own;
  return { enabled: eff.agentAccess, writes: eff.readOnly ? "block" : eff.writes };
}

/** Erro de validação do formulário (chave de i18n) ou null. */
export function validateGate(g: Gate, others: Gate[]): MessageKey | null {
  const name = g.name.trim();
  if (!name) return "gates.err.name";
  if (others.some((o) => o.id !== g.id && o.name.trim().toLowerCase() === name.toLowerCase())) return "gates.err.nameTaken";
  const spec = fieldSpecFor(g.driver);
  if (g.driver === "sqlite") return g.database?.trim() ? null : "gates.err.database";
  if (spec.showHost && !g.host.trim()) return "gates.err.host";
  if (spec.showUserPass && g.driver !== "kafka" && !g.user.trim()) return "gates.err.user";
  return null;
}

/** `gates.json` → lista. Tolerante: entrada inválida é pulada. */
export function parseGates(raw: string): Gate[] {
  if (!raw.trim()) return [];
  let items: unknown;
  try {
    items = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(items)) return [];
  return items.filter(
    (g): g is Gate =>
      !!g &&
      typeof g.id === "string" &&
      typeof g.name === "string" &&
      typeof g.driver === "string" &&
      g.driver in ENGINES,
  );
}

/** Lista → `gates.json`. A senha NUNCA vai aqui (Keychain, `gate:<id>`); o Rust
 *  exige o campo `password`, então grava vazio. Campos vazios saem. */
export function serializeGates(gates: Gate[]): string {
  return JSON.stringify(
    gates.map((g) => ({
      ...g,
      name: g.name.trim(),
      description: g.description?.trim() || undefined,
      database: g.database?.trim() || undefined,
      maskColumns: g.maskColumns?.length ? g.maskColumns : undefined,
      allowObjects: g.allowObjects?.length ? g.allowObjects : undefined,
      decoys: g.decoys?.length ? g.decoys : undefined,
      injection: g.injection && g.injection !== "flag" ? g.injection : undefined,
      runbookOnly: g.runbookOnly || undefined,
      writes: effectiveWrites(g),
      password: "",
    })),
  );
}

/** Perfil temporário só para «Testar conexão» do Gate (com a senha digitada). */
export function gateAsProfile(g: Gate, password: string): ConnectionProfile {
  return {
    id: g.id,
    name: g.name || g.user,
    driver: g.driver,
    host: g.host,
    port: g.port,
    user: g.user,
    password,
    database: g.database,
    environment: g.environment,
    tls: g.tls,
    ssh: g.ssh ?? null,
    options: g.options,
  };
}

/** «cursor, claude-code» → ["cursor","claude-code"] (sem repetição; vazio = qualquer agente). */
export function parseClients(raw: string): string[] | undefined {
  const list = [...new Set(raw.split(/[,;\n]+/).map((c) => c.trim()).filter(Boolean))];
  return list.length ? list : undefined;
}

/** Engines em que a sessão escolhe o banco ao conectar (= os que aceitam `database` no MCP). */
export const DB_CHOICE_ENGINES: DriverKind[] = ["postgres", "mysql", "doris", "sqlserver", "clickhouse"];

/** «demo_rh, demo_financeiro» → ["demo_rh","demo_financeiro"] (sem repetição; vazio = só o banco do Gate). */
export function parseDatabases(raw: string): string[] | undefined {
  const list = [...new Set(raw.split(/[,;\n]+/).map((c) => c.trim()).filter(Boolean))];
  return list.length ? list : undefined;
}
