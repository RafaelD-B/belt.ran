/**
 * Capacidades por engine: o que faz sentido exibir para cada tecnologia. Guia
 * as abas de resultado (Plano/Estatísticas) e as ações da toolbar (INSERTs,
 * Comparar…), para a UI não oferecer coisas que não existem naquele banco.
 *
 * Módulo puro (testável).
 */

import type { DriverKind } from "./types";
import { ENGINES } from "./engines";

export interface EngineCaps {
  /** Tem plano de execução → abas Plano e Estatísticas + botões Plano. */
  hasPlan: boolean;
  /** Exportar como INSERTs faz sentido (dados relacionais). */
  canInserts: boolean;
  /** Comparar este resultado com o de outra conexão faz sentido. */
  canCompare: boolean;
  /** O editor é SQL (botão Formatar, snippets SQL). Mongo/Kafka não são. */
  isSql: boolean;
  /** Tem transação manual (autocommit / commit / rollback). */
  hasTransactions: boolean;
  /**
   * Cancela a operação in-flight de verdade (server-side ou derrubando a
   * conexão), não um no-op. Só quando `true` a UI oferece o botão Cancelar —
   * jamais mentimos que dá pra cancelar.
   */
  canCancel: boolean;
}

/**
 * Família de compatibilidade de conexão: uma aba só deve reconectar em conexões
 * da mesma família (uma query de Kafka não pode rodar num SQL Server). MySQL e
 * Doris compartilham protocolo/dialeto; Postgres já cobre Cockroach/Redshift
 * (mesmo driver). Vem do registry (`engines.ts`).
 */
export function connFamily(driver: DriverKind): string {
  return ENGINES[driver].family;
}

export function sameFamily(a: DriverKind, b: DriverKind): boolean {
  return connFamily(a) === connFamily(b);
}

export function engineCaps(driver: DriverKind): EngineCaps {
  return ENGINES[driver].caps;
}
