// Lógica pura da conexão por célula do notebook (híbrido) — sem React, testável.
// A UI (NotebookView) e o App só consomem estas funções.

import type { NotebookCell } from "./types";

/** Conexão efetiva de uma célula: a própria (quando definida) ou, senão, a do caderno. */
export function effectiveProfileId(
  cell: Pick<NotebookCell, "profileId">,
  notebookProfileId: string,
): string {
  return cell.profileId ?? notebookProfileId;
}

/** A célula tem conexão PRÓPRIA e diferente da do caderno? (indicador só então). */
export function cellConnDiffers(
  cell: Pick<NotebookCell, "profileId">,
  notebookProfileId: string,
): boolean {
  return cell.profileId != null && cell.profileId !== notebookProfileId;
}

/** Define (profileId) ou limpa (null → volta a herdar) a conexão própria da célula. */
export function setCellConn(cell: NotebookCell, profileId: string | null): NotebookCell {
  const next = { ...cell };
  // escolher uma conexão resolve o nome pendente vindo do arquivo
  delete next.connName;
  if (profileId == null) delete next.profileId;
  else next.profileId = profileId;
  return next;
}

export type CellSession = { sessionId: string } | { error: "disconnected" };

/**
 * Sessão a usar para rodar a célula. A conexão do caderno usa `notebookSessionId`;
 * qualquer outra conexão usa o mapa `profileId → sessionId` que o caderno mantém.
 * Sem sessão viva para a conexão efetiva → `disconnected` (a célula não roda).
 */
export function pickCellSession(
  cell: Pick<NotebookCell, "profileId">,
  notebookProfileId: string,
  notebookSessionId: string | null,
  sessionMap: Record<string, string | null | undefined>,
): CellSession {
  const eff = effectiveProfileId(cell, notebookProfileId);
  const sid = eff === notebookProfileId ? notebookSessionId : sessionMap[eff];
  return sid ? { sessionId: sid } : { error: "disconnected" };
}
