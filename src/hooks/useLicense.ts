import { useSyncExternalStore } from "react";
import { getLicense, subscribeLicense, type LicenseStatus } from "../license";

/** Estado da licença, compartilhado entre telas (ativar em Configurações libera o Monitor na hora). */
export function useLicense(): LicenseStatus {
  return useSyncExternalStore(subscribeLicense, getLicense);
}
