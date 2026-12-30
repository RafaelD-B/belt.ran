// E/S real (Tauri) do «gate a partir da conexão» e do botão vermelho — uma só definição.
import { closeSession, createSession, execute, keychainGet, testConnection } from "./api";
import type { RoleIO } from "./gaterole";
import type { Gate } from "./gates";

export const realRoleIO = (saveGate: (g: Gate, password: string) => Promise<void>): RoleIO => ({
  getSecret: (id) => keychainGet(id),
  openSession: (p) => createSession(p),
  closeSession: (s) => closeSession(s),
  exec: (s, sql) => execute(s, sql, 100),
  saveGate,
  test: (p) => testConnection(p),
});
