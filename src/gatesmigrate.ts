// Migração única: conexões com o antigo «Acesso para agentes» (`agentAccess` + `agent*`
// no perfil) viram Gates, e os campos `agent*` saem do perfil. Idempotente: depois de
// migrado o perfil não tem mais `agentAccess`.

import { agentWritePolicy } from "./agentaudit";
import { gateSecretKey, parseGates, serializeGates, type Gate } from "./gates";
import type { ConnectionProfile } from "./types";

const LEGACY_FIELDS = [
  "agentAccess",
  "agentTimeoutSecs",
  "agentWrites",
  "agentMaskAuto",
  "agentMaskColumns",
  "agentRunbookOnly",
  "agentDescription",
] as const;

export interface MigrateIO {
  /** Conteúdo de `gates.json` ("" se ainda não existe). Erro de leitura = lança (nada é gravado). */
  readGates: () => Promise<string>;
  writeGates: (raw: string) => Promise<void>;
  /** Copia a senha do perfil (Keychain) para a chave do Gate. */
  copySecret: (fromProfileId: string, toKey: string) => Promise<void>;
}

/** Nome livre entre os já usados («prod», «prod (2)»…), sem diferenciar maiúsculas. */
function uniqueName(name: string, taken: Set<string>): string {
  let n = name.trim() || "gate";
  for (let i = 2; taken.has(n.toLowerCase()); i++) n = `${name.trim() || "gate"} (${i})`;
  taken.add(n.toLowerCase());
  return n;
}

/** Gate equivalente ao perfil (mesma política efetiva). O id é o do perfil: o histórico
 *  de auditoria (que guarda o id da conexão) continua apontando para ele. */
export function gateFromProfile(p: ConnectionProfile, taken: Set<string>): Gate {
  return {
    id: p.id,
    name: uniqueName(p.name, taken),
    description: p.agentDescription?.trim() || undefined,
    driver: p.driver,
    host: p.host,
    port: p.port,
    user: p.user,
    database: p.database,
    tls: p.tls,
    ssh: p.ssh,
    options: p.options,
    environment: p.environment,
    writes: agentWritePolicy({ readOnly: p.readOnly, environment: p.environment, agentWrites: p.agentWrites }),
    maskAuto: p.agentMaskAuto === false ? false : undefined,
    maskColumns: p.agentMaskColumns?.length ? p.agentMaskColumns : undefined,
    timeoutSecs: p.agentTimeoutSecs,
    runbookOnly: p.agentRunbookOnly || undefined,
    inheritedCredential: true,
  };
}

export function stripLegacyAgentFields(p: ConnectionProfile): ConnectionProfile {
  const out = { ...p } as Record<string, unknown>;
  for (const f of LEGACY_FIELDS) delete out[f];
  return out as unknown as ConnectionProfile;
}

/**
 * Migra os perfis com `agentAccess`. Devolve os perfis já sem os campos `agent*`, ou
 * `null` se não havia nada a migrar. Se ler ou gravar `gates.json` falhar, LANÇA e
 * os perfis seguem intactos (a migração tenta de novo na próxima abertura).
 */
export async function migrateLegacyAgentAccess(
  profiles: ConnectionProfile[],
  io: MigrateIO,
): Promise<{ profiles: ConnectionProfile[]; migrated: Gate[] } | null> {
  const legacy = profiles.filter((p) => p.agentAccess);
  if (legacy.length === 0) return null;
  const existing = parseGates(await io.readGates());
  const taken = new Set(existing.map((g) => g.name.trim().toLowerCase()));
  const fresh = legacy.filter((p) => !existing.some((g) => g.id === p.id)).map((p) => gateFromProfile(p, taken));
  if (fresh.length > 0) {
    // Senhas ANTES do arquivo: se o app morrer no meio, a próxima abertura refaz tudo
    // (o Gate só passa a existir já com o segredo no lugar).
    for (const g of fresh) {
      try {
        await io.copySecret(g.id, gateSecretKey(g.id));
      } catch {
        /* sem senha no Keychain (ou acesso negado): o Gate fica sem segredo e a UI mostra «credencial herdada» */
      }
    }
    await io.writeGates(serializeGates([...existing, ...fresh]));
  }
  return { profiles: profiles.map(stripLegacyAgentFields), migrated: fresh };
}
