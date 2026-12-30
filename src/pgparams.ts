// Parâmetros do PostgreSQL num cluster Patroni (modo DBA, licenciado). O Patroni guarda os
// parâmetros na configuração dinâmica (`postgresql.parameters`) e aplica em todos os nós:
// os de reload na hora; os que exigem restart ficam «pendentes» até cada nó reiniciar.
// Aqui fica a parte pura: validar contra o pg_settings, montar o PATCH e a ordem do restart.

import { t } from "./i18n";

/** Linha do pg_settings deste nó (colunas da `PG_SETTINGS_SQL`). */
export interface PgSetting {
  name: string;
  setting: string | null;
  unit: string | null;
  context: string | null;
  vartype: string | null;
  enumvals: string | null;
  min_val: string | null;
  max_val: string | null;
  pending_restart: string | null;
  short_desc: string | null;
}

export const PG_SETTINGS_SQL = `
    SELECT name, setting, unit, context, vartype, array_to_string(enumvals, ',') AS enumvals,
           min_val, max_val, pending_restart::text AS pending_restart, short_desc
    FROM pg_settings ORDER BY name`;

/** O Patroni define estes sozinho (ou o nó deixaria de funcionar no cluster): não editáveis aqui. */
export const PATRONI_MANAGED = new Set([
  "listen_addresses",
  "port",
  "cluster_name",
  "hba_file",
  "ident_file",
  "config_file",
  "data_directory",
  "hot_standby",
  "primary_conninfo",
  "primary_slot_name",
  "synchronous_standby_names",
]);

/** Numa réplica, estes precisam ser ≥ que no primário: a ordem do restart depende de subir ou descer. */
export const REPLICA_GE_PRIMARY = new Set([
  "max_connections",
  "max_worker_processes",
  "max_wal_senders",
  "max_prepared_transactions",
  "max_locks_per_transaction",
]);

const BOOL = new Set(["on", "off", "true", "false", "yes", "no", "1", "0"]);
const UNITS = /^-?\d+(\.\d+)?\s*(B|kB|MB|GB|TB|us|ms|s|min|h|d)?$/;

/** Erro de validação do par nome/valor, ou null se estiver ok. */
export function paramError(name: string, value: string, settings: Map<string, PgSetting>): string | null {
  const n = name.trim();
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(n)) return t("pgp.err.name");
  if (PATRONI_MANAGED.has(n.toLowerCase())) return t("pgp.err.managed", { name: n });
  const s = settings.get(n.toLowerCase());
  // Parâmetro de extensão (com ponto) pode não existir até a extensão carregar.
  if (!s) return n.includes(".") ? null : t("pgp.err.unknown", { name: n });
  const v = value.trim();
  if (v === "") return t("pgp.err.empty");
  switch (s.vartype) {
    case "bool":
      return BOOL.has(v.toLowerCase()) ? null : t("pgp.err.bool");
    case "enum": {
      const ok = (s.enumvals ?? "").split(",").filter(Boolean);
      return ok.some((e) => e.toLowerCase() === v.toLowerCase()) ? null : t("pgp.err.enum", { values: ok.join(", ") });
    }
    case "integer":
    case "real": {
      if (!UNITS.test(v)) return t("pgp.err.number");
      // Sem unidade dá para conferir o intervalo do pg_settings (com unidade, quem confere é o servidor).
      if (/^-?\d+(\.\d+)?$/.test(v)) {
        const x = Number(v);
        const min = s.min_val == null ? null : Number(s.min_val);
        const max = s.max_val == null ? null : Number(s.max_val);
        if ((min != null && x < min) || (max != null && x > max)) return t("pgp.err.range", { min: s.min_val ?? "", max: s.max_val ?? "" });
      }
      return null;
    }
    default:
      return null;
  }
}

/** Precisa de restart para valer (contexto postmaster). */
export const needsRestart = (s: PgSetting | undefined) => s?.context === "postmaster";

export interface ParamRow {
  name: string;
  value: string;
}

/** Valores do Patroni (número/bool/texto) como texto, para editar e comparar. */
export function paramsFromConfig(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (v != null) out[k] = typeof v === "boolean" ? (v ? "on" : "off") : String(v);
    }
  }
  return out;
}

export interface ParamChange {
  name: string;
  before: string | null;
  after: string | null;
}

/** O que muda (nome → antes/depois; depois null = remove da configuração do Patroni). */
export function paramChanges(before: Record<string, string>, rows: ParamRow[]): ParamChange[] {
  const after = new Map(rows.filter((r) => r.name.trim()).map((r) => [r.name.trim(), r.value.trim()]));
  const out: ParamChange[] = [];
  for (const [name, v] of after) if (before[name] !== v) out.push({ name, before: before[name] ?? null, after: v });
  for (const name of Object.keys(before)) if (!after.has(name)) out.push({ name, before: before[name], after: null });
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Corpo do PATCH: só o que mudou; removido vai como null (o Patroni apaga a chave). */
export function paramsPatch(changes: ParamChange[]): Record<string, string | null> {
  return Object.fromEntries(changes.map((c) => [c.name, c.after]));
}

// ---------------------------------------------------------------------------
// Restart pendente

export interface PendingMember {
  name: string;
  leader: boolean;
  /** API do nó como o Patroni anuncia (`api_url` sem o /patroni). */
  apiUrl: string | null;
  params: Array<{ name: string; old: string | null; new: string | null }>;
}

/**
 * Ordem do restart nó a nó: réplicas primeiro e o líder por último. Exceção: se algum
 * parâmetro que a réplica precisa ter ≥ que o primário DESCEU, o líder vai primeiro
 * (senão as réplicas reiniciariam com valor menor que o do primário e não subiriam).
 */
export function restartOrder(pending: PendingMember[]): PendingMember[] {
  const leaderFirst = pending.some((m) =>
    m.params.some((p) => REPLICA_GE_PRIMARY.has(p.name) && p.old != null && p.new != null && Number(p.new) < Number(p.old)),
  );
  const leaders = pending.filter((m) => m.leader);
  const replicas = pending.filter((m) => !m.leader).sort((a, b) => a.name.localeCompare(b.name));
  return leaderFirst ? [...leaders, ...replicas] : [...replicas, ...leaders];
}

/**
 * Endereços a tentar para a API de um nó: o lembrado, o `api_url` que o Patroni anuncia e,
 * se a API configurada na conexão é local, as portas vizinhas dela (clusters em contêiner
 * publicam cada nó numa porta seguida). A resposta do /patroni confirma qual é o nó.
 */
export function patroniUrlGuesses(configured: string, apiUrl: string | null, remembered: string | undefined): string[] {
  const out: string[] = [];
  const add = (u: string | null | undefined) => {
    const v = u?.replace(/\/patroni\/?$/, "").replace(/\/+$/, "");
    if (v && !out.includes(v)) out.push(v);
  };
  add(remembered);
  add(apiUrl);
  add(configured);
  try {
    const u = new URL(configured);
    if (["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].includes(u.hostname) && u.port) {
      const port = Number(u.port);
      for (const d of [1, -1, 2, -2, 3, -3, 4, -4]) {
        if (port + d <= 0 || port + d >= 65536) continue;
        const v = new URL(u.toString());
        v.port = String(port + d);
        add(v.toString());
      }
    }
  } catch {
    // URL inválida: fica só com o que já tem
  }
  return out.map((v) => withAuthOf(configured, v));
}

/** Usuário/senha da API (Basic Auth na URL configurada) valem para os outros nós também. */
function withAuthOf(configured: string, url: string): string {
  try {
    const c = new URL(configured);
    const u = new URL(url);
    if (!c.username || u.username) return url;
    u.username = c.username;
    u.password = c.password;
    return u.toString().replace(/\/+$/, "");
  } catch {
    return url;
  }
}
