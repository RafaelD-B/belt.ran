import type { ConnectionProfile } from "./types";

/** O que fazer ao mandar Executar numa aba desconectada. */
export type RunTarget =
  | { kind: "connect"; profileId: string }
  | { kind: "pick"; options: ConnectionProfile[] }
  | { kind: "none"; reason: "noConnections" | "noCompatible" };

/**
 * Decide como conectar: "na lata" quando a escolha é óbvia (a conexão da própria
 * aba, ou a única compatível) e só oferece um seletor quando há ambiguidade real.
 * Vale igual para o botão Executar e para o teclado (F5 / ⌘Enter).
 */
export function runTargetFor(
  tab: { profileId: string },
  profiles: ConnectionProfile[],
  compatible: ConnectionProfile[],
): RunTarget {
  if (profiles.length === 0) return { kind: "none", reason: "noConnections" };
  if (profiles.some((p) => p.id === tab.profileId)) return { kind: "connect", profileId: tab.profileId };
  if (compatible.length === 0) return { kind: "none", reason: "noCompatible" };
  if (compatible.length === 1) return { kind: "connect", profileId: compatible[0].id };
  return { kind: "pick", options: compatible };
}
