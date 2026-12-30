// Navegação de árvore por teclado (padrão ARIA "tree"), pura e sem React.
// A ORDEM VISUAL e o NÍVEL dos nós são a fonte da verdade: o componente monta a
// lista `NavNode[]` na mesma ordem em que renderiza (via DOM), e estas funções só
// calculam para onde o foco vai / o que ativar. Nada aqui toca no DOM nem no estado.

export interface NavNode {
  /** Chave estável do nó (mesmo esquema de `expanded` no ObjectExplorer). */
  key: string;
  /** Profundidade 1-based (vira `aria-level`). */
  level: number;
  /** Pode expandir/colapsar (tem filhos ou é pasta lazy). */
  expandable: boolean;
  /** Estado atual de expansão. */
  expanded: boolean;
}

/** Intenção resolvida a partir de uma tecla — o componente a executa. */
export type NavIntent =
  | { type: "focus"; key: string }
  | { type: "toggle"; key: string }
  | { type: "activate"; key: string }
  | { type: "none" };

const indexOfKey = (nodes: NavNode[], key: string | null): number =>
  key == null ? -1 : nodes.findIndex((n) => n.key === key);

export const firstKey = (nodes: NavNode[]): string | null =>
  nodes.length ? nodes[0].key : null;

export const lastKey = (nodes: NavNode[]): string | null =>
  nodes.length ? nodes[nodes.length - 1].key : null;

/** Próximo nó visível; `null` no último (sem wrap). */
export const nextKey = (nodes: NavNode[], key: string): string | null => {
  const i = indexOfKey(nodes, key);
  return i >= 0 && i < nodes.length - 1 ? nodes[i + 1].key : null;
};

/** Nó anterior; `null` no primeiro (sem wrap). */
export const prevKey = (nodes: NavNode[], key: string): string | null => {
  const i = indexOfKey(nodes, key);
  return i > 0 ? nodes[i - 1].key : null;
};

/** Nó pai = nó anterior mais próximo com nível menor. */
export const parentKey = (nodes: NavNode[], key: string): string | null => {
  const i = indexOfKey(nodes, key);
  if (i < 0) return null;
  const level = nodes[i].level;
  for (let j = i - 1; j >= 0; j--) {
    if (nodes[j].level < level) return nodes[j].key;
  }
  return null;
};

/** Primeiro filho = nó imediatamente seguinte com nível maior. */
export const firstChildKey = (nodes: NavNode[], key: string): string | null => {
  const i = indexOfKey(nodes, key);
  if (i < 0 || i >= nodes.length - 1) return null;
  return nodes[i + 1].level > nodes[i].level ? nodes[i + 1].key : null;
};

/** Nó que deve receber `tabIndex=0`: o focado (se visível) ou o primeiro. */
export const tabbableKey = (nodes: NavNode[], focusedKey: string | null): string | null =>
  indexOfKey(nodes, focusedKey) >= 0 ? focusedKey : firstKey(nodes);

/** Atributos ARIA/roving de um nó (puro — testado à parte da fiação React). */
export const nodeAria = (
  node: NavNode,
  tabKey: string | null,
): {
  role: "treeitem";
  "aria-level": number;
  "aria-expanded"?: boolean;
  tabIndex: number;
  "data-node-key": string;
} => ({
  role: "treeitem",
  "aria-level": node.level,
  ...(node.expandable ? { "aria-expanded": node.expanded } : {}),
  tabIndex: node.key === tabKey ? 0 : -1,
  "data-node-key": node.key,
});

/**
 * Reconcilia o foco quando a lista visível muda (filtro/colapso/rebuild):
 * mantém o focado se ainda existe; senão cai para o nó visível mais próximo da
 * posição anterior (tipicamente o ancestral/irmão acima); senão o primeiro nó.
 */
export const reconcileFocus = (
  next: NavNode[],
  prev: NavNode[],
  focusedKey: string | null,
): string | null => {
  if (indexOfKey(next, focusedKey) >= 0) return focusedKey;
  const has = new Set(next.map((n) => n.key));
  const pi = indexOfKey(prev, focusedKey);
  if (pi >= 0) {
    for (let j = pi - 1; j >= 0; j--) {
      if (has.has(prev[j].key)) return prev[j].key;
    }
  }
  return firstKey(next);
};

/** Resolve a tecla numa intenção. `key` é `event.key`. */
export const resolveKey = (
  nodes: NavNode[],
  focusedKey: string | null,
  key: string,
): NavIntent => {
  if (nodes.length === 0) return { type: "none" };
  const cur = indexOfKey(nodes, focusedKey) >= 0 ? (focusedKey as string) : nodes[0].key;
  const node = nodes[indexOfKey(nodes, cur)];
  const move = (k: string | null): NavIntent => (k ? { type: "focus", key: k } : { type: "none" });

  switch (key) {
    case "ArrowDown":
      return move(nextKey(nodes, cur));
    case "ArrowUp":
      return move(prevKey(nodes, cur));
    case "Home":
      return move(firstKey(nodes));
    case "End":
      return move(lastKey(nodes));
    case "ArrowRight":
      if (node.expandable && !node.expanded) return { type: "toggle", key: cur };
      if (node.expandable && node.expanded) return move(firstChildKey(nodes, cur));
      return { type: "none" };
    case "ArrowLeft":
      if (node.expandable && node.expanded) return { type: "toggle", key: cur };
      return move(parentKey(nodes, cur));
    case "Enter":
    case " ":
      return node.expandable ? { type: "toggle", key: cur } : { type: "activate", key: cur };
    default:
      return { type: "none" };
  }
};
