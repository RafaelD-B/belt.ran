// Botão vermelho: revoga o acesso dos agentes AGORA. Ordem: (1) desliga os Gates (o servidor MCP
// derruba as sessões em segundos e deixa de responder), (2) cancela o que está rodando no banco,
// (3) nega as escritas esperando aprovação e, só se o usuário pedir, (4) remove do banco os
// usuários que o belt.ran criou. Desligar é reversível (religar o Gate); remover o usuário não é.
// E/S injetada para testar sem Tauri nem banco.

import { dropManagedRole, type RoleIO } from "./gaterole";
import type { Gate } from "./gates";
import type { ConnectionProfile } from "./types";

export interface KillIO {
  /** Grava a lista inteira de Gates (todos desligados). */
  saveAll: (gates: Gate[]) => Promise<void>;
  /** Apaga o segredo do Gate no Keychain (Gate removido junto com o usuário do banco). */
  forget: (gateId: string) => Promise<void>;
  live: () => Promise<Array<{ id: string }>>;
  cancel: (id: string) => Promise<void>;
  pending: () => Promise<Array<{ id: string }>>;
  deny: (id: string) => Promise<void>;
  role: RoleIO;
}

export interface KillResult {
  disabled: number;
  cancelled: number;
  denied: number;
  /** Usuários removidos do banco e os que falharam (com o motivo). */
  dropped: string[];
  dropFailed: Array<{ role: string; error: string }>;
}

/** Quantos Gates estão ligados (só esses precisam de revogação). */
export const enabledGates = (gates: Gate[]) => gates.filter((g) => g.enabled !== false);

export async function revokeAllAgents(
  gates: Gate[],
  profiles: ConnectionProfile[],
  opts: { dropDbUsers: boolean },
  io: KillIO,
): Promise<KillResult> {
  const out: KillResult = { disabled: 0, cancelled: 0, denied: 0, dropped: [], dropFailed: [] };
  // 1) o que corta o acesso vem PRIMEIRO e não depende de nada que possa falhar depois
  out.disabled = enabledGates(gates).length;
  await io.saveAll(gates.map((g) => ({ ...g, enabled: false })));
  // 2) e 3) melhor esforço: uma falha aqui não desfaz o desligamento
  for (const r of await io.live().catch(() => [])) {
    if (await io.cancel(r.id).then(() => true, () => false)) out.cancelled += 1;
  }
  for (const r of await io.pending().catch(() => [])) {
    if (await io.deny(r.id).then(() => true, () => false)) out.denied += 1;
  }
  // 4) remover o usuário do banco: opt-in, pela conexão de admin que o criou
  const droppedIds = new Set<string>();
  if (opts.dropDbUsers) {
    for (const g of gates.filter((x) => x.managed)) {
      const admin = profiles.find((p) => p.id === g.managed!.adminProfileId);
      try {
        if (!admin) throw new Error("admin connection not found");
        await dropManagedRole(g, admin, io.role);
        out.dropped.push(g.managed!.role);
        droppedIds.add(g.id);
      } catch (e) {
        out.dropFailed.push({ role: g.managed!.role, error: String(e) });
      }
    }
  }
  // Um Gate cujo usuário deixou de existir não serve mais: sai da lista (e do Keychain).
  if (droppedIds.size > 0) {
    await io.saveAll(gates.filter((g) => !droppedIds.has(g.id)).map((g) => ({ ...g, enabled: false })));
    for (const id of droppedIds) await io.forget(id).catch(() => {});
  }
  return out;
}

