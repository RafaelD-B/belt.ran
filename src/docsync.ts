// Biblioteca em pasta: reconcilia uma aba de caderno aberta com o arquivo no
// disco (git pull, edição no editor, arquivo apagado). PURO — o hook
// useDocFiles aplica o patch na aba.

import type { NotebookCell, QueryTab } from "./types";
import { currentCells, type DocCell, type SavedQuery } from "./savedqueries";
import { cellsSignature } from "./libraryfs";

type DocTab = Pick<QueryTab, "docId" | "cells" | "docBase" | "docRemoved" | "docConflict">;

/** Blocos do arquivo → células da aba (ids novos, sem saída de execução). */
export function cellsFromDisk(cells: DocCell[]): NotebookCell[] {
  return cells.map((c) => {
    const cell: NotebookCell = { id: crypto.randomUUID(), kind: c.kind, text: c.text };
    if (c.chart) cell.chart = c.chart;
    if (c.profileId) cell.profileId = c.profileId;
    if (c.connName) cell.connName = c.connName;
    return cell;
  });
}

export function tabSignature(tab: Pick<QueryTab, "cells">): string {
  return cellsSignature(tab.cells ?? []);
}

/**
 * O que muda na aba depois de reler a pasta:
 * - arquivo sumiu → `docRemoved` (a aba fica aberta como rascunho);
 * - arquivo mudou e a aba NÃO foi editada → recarrega do disco;
 * - arquivo mudou e a aba foi editada → nada aqui (a divergência é tratada
 *   ao salvar, com a pergunta «Manter a minha / Carregar a do disco»).
 * `null` = nada a fazer.
 */
export function reconcileDocTab(tab: DocTab, item: SavedQuery | undefined): Partial<QueryTab> | null {
  if (!tab.docId) return null;
  if (!item) return tab.docRemoved ? null : { docRemoved: true };
  const patch: Partial<QueryTab> = {};
  if (tab.docRemoved) patch.docRemoved = false;
  if (!!item.conflict !== !!tab.docConflict) patch.docConflict = !!item.conflict;
  const diskCells = currentCells(item);
  const disk = cellsSignature(diskCells);
  if (tab.docBase === undefined) {
    // aba restaurada de antes da biblioteca em pasta: a base é o que ela tem
    patch.docBase = tabSignature(tab);
  } else if (tab.docBase !== disk && tabSignature(tab) === tab.docBase) {
    patch.cells = cellsFromDisk(diskCells);
    patch.docBase = disk;
  }
  return Object.keys(patch).length ? patch : null;
}

export type SaveDecision = "write" | "diverged" | "recreate" | "conflict";

/** Antes de gravar a aba por cima do arquivo: o que o disco tem agora? */
export function decideSave(tab: DocTab, diskCells: DocCell[] | null): SaveDecision {
  if (tab.docConflict) return "conflict";
  if (diskCells === null) return "recreate";
  if (tab.docBase !== undefined && cellsSignature(diskCells) !== tab.docBase) return "diverged";
  return "write";
}
