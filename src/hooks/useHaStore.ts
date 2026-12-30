import { useSyncExternalStore } from "react";
import { getHaState, subscribeHa, type HaState } from "../hastore";

/** Estado do vigia de alta disponibilidade (compartilhado entre Topologia, painel e barra de status). */
export function useHaStore(): HaState {
  return useSyncExternalStore(subscribeHa, getHaState);
}
