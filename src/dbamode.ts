// "Modo avançado (DBA)": porteia recursos de operador (Insights/alertas agora, e
// depois a Topologia DBA). Persistido em localStorage. Desligado por padrão para
// manter a UI padrão simples. Leitura/escrita defensivas (localStorage pode falhar).

import { DBA_ENABLED } from "./features";

const KEY = "beltran.dbamode";

export function loadDbaMode(): boolean {
  if (!DBA_ENABLED) return false; // recurso desligado (features.ts): ignora o que estava salvo
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function saveDbaMode(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* storage indisponível: silencioso, volta ao default na próxima leitura */
  }
}
