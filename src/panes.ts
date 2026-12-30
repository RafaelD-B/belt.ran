// Larguras dos painéis laterais (explorer, abas verticais, IA) que CABEM na
// janela. O usuário escolhe um tamanho «preferido» (persistido); o que aparece
// é sempre limitado à janela atual — trocar para um monitor menor, ou
// encolher a janela, nunca empurra o editor/grid para fora da tela. Voltando
// à janela grande, os painéis voltam ao tamanho preferido.

export interface PaneSpec {
  min: number;
  max: number;
  /** Tamanho padrão (primeiro uso). */
  def: number;
}

export const PANES = {
  sidebar: { min: 200, max: 560, def: 280 },
  vtabs: { min: 150, max: 400, def: 210 },
  ai: { min: 280, max: 640, def: 380 },
} satisfies Record<string, PaneSpec>;

export type PaneId = keyof typeof PANES;

/** Largura mínima garantida para a área de trabalho (editor + grid). */
export const MAIN_MIN = 520;
/** Painel recolhido (rail de ícones). */
export const RAIL_W = 48;

/** Preferência de cada painel; `null` = painel fechado (não ocupa espaço). */
export type PaneWants = Record<PaneId, number | null>;

/** Ordem de quem cede espaço primeiro quando falta: IA, depois abas, depois explorer. */
const SHRINK_ORDER: PaneId[] = ["ai", "vtabs", "sidebar"];

/**
 * Larguras efetivas para uma janela de `win` px (já descontados rails fixos
 * em `fixed`). Cada painel aberto fica entre seu min e max; se a soma não
 * couber deixando `MAIN_MIN` para o editor, os painéis encolhem (na ordem
 * IA → abas → explorer) até o mínimo de cada um. Abaixo disso a janela é
 * pequena demais para tudo — devolve os mínimos.
 */
export function fitPanes(win: number, wants: PaneWants, fixed = 0): Record<PaneId, number> {
  const out = {} as Record<PaneId, number>;
  for (const id of Object.keys(PANES) as PaneId[]) {
    const w = wants[id];
    const spec = PANES[id];
    out[id] = w === null ? 0 : clampPane(id, Number.isFinite(w) ? w : spec.def);
  }
  let excess = sum(out) - Math.max(0, win - fixed - MAIN_MIN);
  for (const id of SHRINK_ORDER) {
    if (excess <= 0) break;
    if (wants[id] === null) continue;
    const give = Math.min(excess, out[id] - PANES[id].min);
    out[id] -= give;
    excess -= give;
  }
  return out;
}

/** Limita ao intervalo do painel (arredondado a px inteiro). */
export function clampPane(id: PaneId, w: number): number {
  const { min, max } = PANES[id];
  return Math.round(Math.min(max, Math.max(min, w)));
}

function sum(r: Record<PaneId, number>): number {
  return r.sidebar + r.vtabs + r.ai;
}
