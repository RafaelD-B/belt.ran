// Flags de features (liga/desliga sem remover código). Reverter é trocar aqui.

/** Copiloto SQL (IA). Desligado por hora — some da interface (botão, painel,
 *  paleta e atalho). Trocar para `true` traz tudo de volta. (2026-09) */
export const AI_ENABLED = false;

/** Teams (protótipo). Desligado: some da interface e o app fica idêntico ao
 *  Free. Em desenvolvimento (`npm run qa?teams=1`) liga por `localStorage`. */
export const TEAMS_ENABLED = false;

export function teamsEnabled(): boolean {
  if (TEAMS_ENABLED) return true;
  if (!import.meta.env.DEV) return false;
  try {
    return localStorage.getItem("beltran.teams.enabled") === "1";
  } catch {
    return false;
  }
}

/** Cadernos (notebooks md/sql/chart). Desligados em 2026-12: ninguém usava, e o painel lateral
 *  disputava espaço com o explorer. Somem da barra lateral, da paleta e da biblioteca; o código
 *  (NotebookView, useDocFiles…) continua no lugar e abas de caderno já abertas seguem funcionando. */
export const NOTEBOOKS_ENABLED = false;

/** Modo avançado (DBA): Insights contínuo, alertas e a Topologia de alta disponibilidade.
 *  Desligado para a 0.30 (em revisão de produto): some o interruptor das Configurações e o
 *  modo fica sempre desligado, mesmo que estivesse ligado antes. O código fica. */
export const DBA_ENABLED = false;

/** Licenciamento (chave BELT1-…, que libera a Topologia). Desligado junto com o modo DBA:
 *  some a seção «Licença» das Configurações. */
export const LICENSING_ENABLED = false;
