// Mapa da topologia (aba Topologia do modo DBA): o vocabulário de cada motor para papéis,
// o resumo do cluster no cabeçalho e qual ação de um nó vira botão. Parte pura, testável.

import type { HaPlan } from "./haactions";
import type { AgGroup, HaNode, Topo } from "./topoload";
import { t, type MessageKey } from "./i18n";

/** Papel do nó como o motor chama: líder no Patroni, primária no AG, primário no GR… */
export function roleLabel(kind: Topo["kind"], node: HaNode): string {
  if (node.role === "?") return node.state || "?";
  const keys: Record<Topo["kind"], [MessageKey, MessageKey]> = {
    patroni: ["topo.map.role.leader", "topo.map.role.replica"],
    ag: ["topo.map.role.primaryF", "topo.map.role.secondaryF"],
    group: ["topo.map.role.primary", "topo.map.role.secondary"],
    pg: ["topo.map.role.primary", "topo.map.role.replica"],
    mysql: ["topo.map.role.source", "topo.map.role.replica"],
    none: ["topo.map.role.primary", "topo.map.role.replica"],
  };
  return t(keys[kind][node.role === "primary" ? 0 : 1]);
}

/** Estado visual do nó: saudável, atenção (atrasado/recuperando) ou fora. */
export function nodeTone(node: HaNode): "ok" | "warn" | "bad" {
  // Nó no ar com algo errado dentro (banco suspenso, conexão caída): atenção.
  if (node.healthy) return node.facts?.some((f) => f.tone === "bad") ? "warn" : "ok";
  return /recovering|starting|creating|catchup|synchronizing/i.test(node.state) ? "warn" : "bad";
}

export interface ClusterChip {
  label: string;
  value: string;
  tone?: "ok" | "warn" | "bad";
}

/** Resumo do cluster no cabeçalho, no que importa para cada motor. */
export function clusterChips(topo: Topo): ClusterChip[] {
  const out: ClusterChip[] = [];
  const online = topo.nodes.filter((n) => n.healthy).length;
  if (topo.nodes.length > 1) {
    out.push({ label: t("topo.map.chip.nodes"), value: t("topo.map.chip.healthy", { ok: online, n: topo.nodes.length }), tone: online === topo.nodes.length ? "ok" : "warn" });
  }
  if (topo.kind === "patroni" && topo.patroni) {
    const p = topo.patroni;
    if (p.leader) out.push({ label: t("topo.map.role.leader"), value: p.leader });
    if (p.syncMode != null) out.push({ label: t("topo.map.chip.syncMode"), value: t(p.syncMode ? "topo.map.on" : "topo.map.off") });
    out.push({ label: t("topo.map.chip.autoFailover"), value: t(p.paused ? "topo.map.paused" : "topo.map.active"), tone: p.paused ? "warn" : "ok" });
  }
  // Com vários AGs, o que é de cada grupo vai no cabeçalho da faixa dele no mapa.
  if (topo.kind === "ag" && topo.ag?.length === 1) out.push(...agGroupChips(topo.ag[0]));
  return out;
}

/** O que importa de um AG: tipo de cluster, secundários exigidos no commit e o listener. */
export function agGroupChips(g: AgGroup): ClusterChip[] {
  const out: ClusterChip[] = [
    { label: t("topo.map.chip.clusterType"), value: g.clusterType || "WSFC" },
    { label: t("topo.map.chip.requiredSync"), value: String(g.requiredSync) },
  ];
  const listener = g.replicas.find((r) => r.listener)?.listener;
  if (listener) out.push({ label: "listener", value: listener });
  return out;
}

/**
 * Faixas do mapa: uma por grupo quando o nó participa de vários AGs (cada grupo tem o seu
 * primário e as suas ligações); senão uma só, sem título.
 */
export function mapLanes(topo: Topo): { group: AgGroup | null; nodes: HaNode[] }[] {
  const groups = topo.kind === "ag" ? (topo.ag ?? []) : [];
  if (groups.length < 2) return [{ group: null, nodes: topo.nodes }];
  return groups.map((g) => ({ group: g, nodes: topo.nodes.filter((n) => n.group === g.name) })).filter((l) => l.nodes.length > 0);
}

/** O botão do cartão é a 1ª ação não destrutiva; o resto (e as destrutivas) vai para o menu «⋯». */
export function splitActions(plans: HaPlan[]): { main: HaPlan | null; more: HaPlan[] } {
  const main = plans.find((p) => !p.danger) ?? null;
  return { main, more: plans.filter((p) => p !== main) };
}

/** Lados do mapa: quem escreve à esquerda, quem replica à direita (sem primário visível, uma coluna só). */
export function mapColumns(nodes: HaNode[]): { writers: HaNode[]; replicas: HaNode[] } {
  const writers = nodes.filter((n) => n.role === "primary");
  return { writers, replicas: nodes.filter((n) => n.role !== "primary") };
}
