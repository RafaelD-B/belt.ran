// API de um membro específico do Patroni. Restart e reinitialize só valem na API do
// próprio nó, e a conexão costuma ter só a URL de um deles: aqui se acha a dos outros
// (lembrada, anunciada pelo /cluster ou portas vizinhas) e se espera o nó voltar.

import { invoke } from "@tauri-apps/api/core";
import { nodeAddress, setNodeAddress } from "./hastore";
import { patroniUrlGuesses } from "./pgparams";
import { t } from "./i18n";

/** Resposta do `GET /patroni` de um nó (só o que as ações usam). */
export type MemberInfo = {
  state?: string;
  role?: string;
  replication_state?: string;
  pending_restart?: boolean;
  patroni?: { name?: string };
};

export const memberKey = (name: string) => `patroni:${name}`;

/** Esta URL é a API do nó `name`? (o /patroni responde o nome do nó) */
export async function isPatroniMember(url: string, name: string): Promise<boolean> {
  try {
    const info = (await invoke("patroni_member", { url })) as MemberInfo;
    return info?.patroni?.name === name;
  } catch {
    return false;
  }
}

/** Primeira URL candidata (para preencher o campo antes da busca). */
export function firstMemberGuess(profileId: string, configured: string, name: string, apiUrl: string | null): string {
  return patroniUrlGuesses(configured, apiUrl, nodeAddress(profileId, memberKey(name)))[0] ?? "";
}

/** Procura a API do membro entre os candidatos; lembra a que achar. null = nenhuma respondeu como ele. */
export async function findMemberUrl(
  profileId: string,
  configured: string,
  name: string,
  apiUrl: string | null,
  cancelled: () => boolean = () => false,
): Promise<string | null> {
  for (const u of patroniUrlGuesses(configured, apiUrl, nodeAddress(profileId, memberKey(name)))) {
    if (cancelled()) return null;
    if (await isPatroniMember(u, name)) {
      setNodeAddress(profileId, memberKey(name), u);
      return u;
    }
  }
  return null;
}

/** Réplica de volta: rodando e recebendo WAL do líder. */
export const replicaBack = (info: MemberInfo | null) =>
  info?.state === "running" && info.role === "replica" && (info.replication_state ?? "streaming") === "streaming";

/**
 * Espera o nó chegar em `done`, consultando o /patroni a cada 2 s até `ms`. `onState` recebe
 * o estado atual («creating replica», «starting»…) para mostrar o progresso.
 */
export async function waitMember(
  url: string,
  done: (info: MemberInfo | null) => boolean,
  ms: number,
  onState?: (state: string) => void,
): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    const info = (await invoke("patroni_member", { url }).catch(() => null)) as MemberInfo | null;
    if (done(info)) return;
    onState?.(info?.state ?? "?");
    if (Date.now() >= deadline) throw new Error(t("pgr.timeout", { state: info?.state ?? "?" }));
  }
}
