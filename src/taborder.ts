// Reordenação de abas — lógica PURA, testável fora do hook.
// O `useTabGroups` só envolve estas funções em setState. Concentra aqui o que
// é propenso a off-by-one (arrastar) e a herança de grupo.

import type { QueryTab } from "./types";

/** Ordena para exibição: fixadas primeiro, depois agrupadas (contíguas por
 *  grupo), por fim as soltas — preservando a ordem relativa de cada faixa. */
export function normalizeTabOrder(tabs: QueryTab[]): QueryTab[] {
  const pinned = tabs.filter((t) => t.pinned);
  const rest = tabs.filter((t) => !t.pinned);
  const groupOrder: string[] = [];
  for (const t of rest) {
    if (t.groupId && !groupOrder.includes(t.groupId)) groupOrder.push(t.groupId);
  }
  const grouped = groupOrder.flatMap((gid) => rest.filter((t) => t.groupId === gid));
  const loose = rest.filter((t) => !t.groupId);
  return [...pinned, ...grouped, ...loose];
}

/** Move a aba `dragId` para `targetIndex` (índice de destino no array visível).
 *  Regra de navegador: caiu no meio de um grupo → entra nele; numa borda → solta. */
export function computeDrop(tabs: QueryTab[], dragId: string, targetIndex: number): QueryTab[] {
  const from = tabs.findIndex((t) => t.id === dragId);
  if (from < 0) return tabs;
  const moving = tabs[from];
  const rest = tabs.filter((t) => t.id !== dragId);
  // Ao mover para a frente, o alvo "recua" 1 porque a própria aba saiu do array.
  const at = Math.min(Math.max(targetIndex > from ? targetIndex - 1 : targetIndex, 0), rest.length);
  const before = rest[at - 1]?.groupId ?? null;
  const after = rest[at]?.groupId ?? null;
  const groupId = before !== null && before === after ? before : null;
  return normalizeTabOrder([...rest.slice(0, at), { ...moving, groupId }, ...rest.slice(at)]);
}

/** Move a aba para dentro (ou fora, se `groupId` = null) de um grupo, mantendo
 *  as abas do grupo contíguas (insere após a última do grupo). */
export function computeMoveToGroup(
  tabs: QueryTab[],
  tabId: string,
  groupId: string | null,
): QueryTab[] {
  const tab = tabs.find((t) => t.id === tabId);
  if (!tab) return tabs;
  const updated = { ...tab, groupId };
  const rest = tabs.filter((t) => t.id !== tabId);
  if (!groupId) return normalizeTabOrder([...rest, updated]);
  const lastIdx = rest.map((t) => t.groupId).lastIndexOf(groupId);
  const insertAt = lastIdx >= 0 ? lastIdx + 1 : rest.length;
  return normalizeTabOrder([...rest.slice(0, insertAt), updated, ...rest.slice(insertAt)]);
}

/** Desfaz um grupo: zera o `groupId` de todas as suas abas. */
export function computeUngroup(tabs: QueryTab[], groupId: string): QueryTab[] {
  return normalizeTabOrder(tabs.map((t) => (t.groupId === groupId ? { ...t, groupId: null } : t)));
}
