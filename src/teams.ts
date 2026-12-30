// Teams (protótipo): lógica pura — convite, perfil compartilhado SEM segredo e
// política efetiva de agentes.
//
// Invariante central: nada que identifique um SEGREDO de banco sai da máquina.
// `toSharedProfile` é a única porta de saída de perfis; o teste em teams.test.ts
// trava que usuário, senha e opções sensíveis nunca aparecem no resultado.

import { ENGINES } from "./engines";
import type { Gate } from "./gates";
import type { ConnectionProfile, DriverKind, TlsMode } from "./types";

export type TeamRole = "owner" | "admin" | "member";
export type AgentWrites = "allow" | "approve" | "block";

export interface TeamUser {
  id: string;
  name: string;
}

/** Perfil de conexão como o time o enxerga: sem usuário, senha ou opção sensível. */
export interface SharedProfile {
  id: string;
  name: string;
  driver: DriverKind;
  host: string;
  port: number;
  database?: string;
  tls: TlsMode;
  environment?: ConnectionProfile["environment"];
  folder?: string;
  readOnly?: boolean;
  color?: string | null;
  options: Record<string, string>;
}

/** Gate (o que o agente enxerga) como o time o enxerga: sem usuário, senha, túnel nem opção
 *  sensível. A política é um TETO do admin; cada membro usa o próprio login. */
export interface SharedGate {
  id: string;
  name: string;
  description?: string;
  driver: DriverKind;
  host: string;
  port: number;
  database?: string;
  tls: TlsMode;
  environment?: ConnectionProfile["environment"];
  options: Record<string, string>;
  policy: AgentPolicy;
}

/** Política de agentes do time (o membro pode endurecer, nunca afrouxar). */
export interface AgentPolicy {
  agentAccess: boolean;
  readOnly: boolean;
  writes: AgentWrites;
}

export const POLITICA_PADRAO: AgentPolicy = { agentAccess: false, readOnly: true, writes: "block" };

/** Nome de opção que denuncia segredo (além dos campos `password` do registry). */
const SEGREDO_NO_NOME = /pass(word|wd)?|secret|token|api[_-]?key|private[_-]?key|credential/i;

/** Chaves de `options` que NUNCA vão para o time, por engine. */
export function sensitiveOptionKeys(driver: DriverKind, options: Record<string, string>): Set<string> {
  const keys = new Set<string>();
  for (const f of ENGINES[driver].fieldSpec?.extras ?? []) if (f.kind === "password") keys.add(f.key);
  for (const k of Object.keys(options)) if (SEGREDO_NO_NOME.test(k)) keys.add(k);
  return keys;
}

/** Remove tudo que é pessoal ou secreto: usuário, senha, túnel SSH e opções sensíveis. */
export function toSharedProfile(p: ConnectionProfile): SharedProfile {
  const options = p.options ?? {};
  const drop = sensitiveOptionKeys(p.driver, options);
  const safe: Record<string, string> = {};
  for (const [k, v] of Object.entries(options)) if (!drop.has(k)) safe[k] = v;
  const shared: SharedProfile = {
    id: p.id,
    name: p.name,
    driver: p.driver,
    host: p.host,
    port: p.port,
    tls: p.tls,
    options: safe,
  };
  if (p.database) shared.database = p.database;
  if (p.environment) shared.environment = p.environment;
  if (p.folder) shared.folder = p.folder;
  if (p.readOnly) shared.readOnly = p.readOnly;
  if (p.color) shared.color = p.color;
  return shared;
}

/** Perfil local a partir do compartilhado + a credencial DESTA pessoa. */
export function fromSharedProfile(
  s: SharedProfile,
  cred: { user: string; password: string },
  newId: string,
): ConnectionProfile {
  return {
    id: newId,
    name: s.name,
    driver: s.driver,
    host: s.host,
    port: s.port,
    user: cred.user,
    password: cred.password,
    database: s.database,
    tls: s.tls,
    environment: s.environment,
    folder: s.folder,
    readOnly: s.readOnly || undefined,
    color: s.color,
    options: { ...s.options },
  };
}

/** Remove tudo que é pessoal ou secreto do Gate: usuário, senha, túnel SSH e opções sensíveis. */
export function toSharedGate(g: Gate, policy: AgentPolicy = POLITICA_PADRAO): SharedGate {
  const drop = sensitiveOptionKeys(g.driver, g.options ?? {});
  const options: Record<string, string> = {};
  for (const [k, v] of Object.entries(g.options ?? {})) if (!drop.has(k)) options[k] = v;
  const shared: SharedGate = { id: g.id, name: g.name, driver: g.driver, host: g.host, port: g.port, tls: g.tls, options, policy };
  if (g.description) shared.description = g.description;
  if (g.database) shared.database = g.database;
  if (g.environment) shared.environment = g.environment;
  return shared;
}

/** Gate local a partir do compartilhado + o login (e a senha, que vai ao Keychain) DESTA pessoa.
 *  O Gate nasce preso à política do time (`teamPolicy`) e só-leitura por conta própria. */
export function fromSharedGate(s: SharedGate, user: string, newId: string): Gate {
  return {
    id: newId,
    name: s.name,
    description: s.description,
    driver: s.driver,
    host: s.host,
    port: s.port,
    user,
    database: s.database,
    tls: s.tls,
    options: { ...s.options },
    environment: s.environment,
    writes: "block",
    teamGateId: s.id,
    teamPolicy: s.policy,
  };
}

const ORDEM_ESCRITA: AgentWrites[] = ["allow", "approve", "block"];

/** Política efetiva = a mais restritiva entre a local e a do time. Sem política local,
 *  vale a do time. */
export function effectivePolicy(local: Partial<AgentPolicy> | undefined, team: AgentPolicy): AgentPolicy {
  if (!local) return { ...team };
  const lw = local.writes ?? team.writes;
  return {
    agentAccess: team.agentAccess && (local.agentAccess ?? true),
    readOnly: team.readOnly || Boolean(local.readOnly),
    writes: ORDEM_ESCRITA[Math.max(ORDEM_ESCRITA.indexOf(team.writes), ORDEM_ESCRITA.indexOf(lw))],
  };
}

// ---- convite ----------------------------------------------------------------

export interface Invite {
  code: string;
  teamId: string;
  createdBy: string;
  expiresAt: number;
  maxUses: number;
  uses: number;
  revoked: boolean;
}

export type InviteProblem = "revoked" | "expired" | "exhausted";

/** Por que o convite não vale (ou null se vale). */
export function inviteProblem(inv: Invite, now: number): InviteProblem | null {
  if (inv.revoked) return "revoked";
  if (now >= inv.expiresAt) return "expired";
  if (inv.uses >= inv.maxUses) return "exhausted";
  return null;
}

// Alfabeto sem 0/O/1/I/l: o código é digitado/ditado.
const ALFABETO = "abcdefghjkmnpqrstuvwxyz23456789";

export const slugify = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24) || "time";

/** `acme-x7k2m9`: slug do time + 6 caracteres aleatórios (≈ 30 bits). O backend real
 *  vai guardar só o hash e limitar tentativas; aqui é o protótipo. */
export function makeInviteCode(teamName: string, rnd: (n: number) => Uint8Array = randomBytes): string {
  const bytes = rnd(6);
  let suffix = "";
  for (const b of bytes) suffix += ALFABETO[b % ALFABETO.length];
  return `${slugify(teamName)}-${suffix}`;
}

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

export const INVITE_SCHEME = "beltran://join/";

export const inviteLink = (code: string): string => `${INVITE_SCHEME}${code}`;

/** Aceita o código puro, o link `beltran://join/<código>` ou um https `…/join/<código>`. */
export function parseInvite(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  const m = /^(?:beltran:\/\/|https:\/\/[^/\s]+\/)join\/([a-z0-9-]+)\/?(?:[?#].*)?$/i.exec(s);
  const code = (m ? m[1] : s).toLowerCase();
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(code) && code.length >= 4 ? code : null;
}

export const SETE_DIAS_MS = 7 * 24 * 60 * 60 * 1000;
