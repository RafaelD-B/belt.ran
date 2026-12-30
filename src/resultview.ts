import type { QueryOutcome } from "./types";

/**
 * Qual aba de resultado abrir após executar: o GRID só quando há linhas de
 * verdade para mostrar; caso contrário (0 linhas, DDL, INSERT/UPDATE/DELETE sem
 * retorno) abre MENSAGENS — evita um grid vazio sem necessidade.
 */
export function resultViewFor(outcome: QueryOutcome): "results" | "messages" {
  const hasRows = outcome.result_sets.some((rs) => rs.columns.length > 0 && rs.rows.length > 0);
  return hasRows ? "results" : "messages";
}

/**
 * Resultado a deixar ativo depois de executar: o PRIMEIRO COM COLUNAS. Num script com um comando sem linhas
 * na frente (INSERT, DDL, SET), o ativo `0` não tem grid — e a barra de resultados (exportar, editar,
 * comparar, gráfico) olha o ativo, então sumia mesmo havendo dados logo abaixo.
 */
export function firstDataSet(outcome: Pick<QueryOutcome, "result_sets">): number {
  const i = outcome.result_sets.findIndex((rs) => rs.columns.length > 0);
  return i < 0 ? 0 : i;
}

/** Há algo para exportar? Qualquer resultado com colunas serve: a barra exporta TODOS (não só o ativo). */
export function hasExportable(outcome: Pick<QueryOutcome, "result_sets"> | null | undefined): boolean {
  return !!outcome?.result_sets.some((rs) => rs.columns.length > 0);
}
