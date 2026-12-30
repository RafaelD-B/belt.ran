// Licença do belt.ran: estado verificado no backend (Ed25519 offline, ver
// src-tauri/src/license.rs). Aqui ficam só a ponte com o backend, um store
// compartilhado (Configurações e Monitor enxergam a mesma ativação) e a lógica
// pura de leitura do estado.

import { invoke } from "@tauri-apps/api/core";

/** Recursos licenciáveis. `dba` = topologia de alta disponibilidade no modo DBA. */
export type LicenseFeature = "dba";

export interface LicensePayload {
  id: string;
  sub: string;
  features: string[];
  iat: number;
  exp: number | null;
}

export interface LicenseStatus {
  state: "none" | "valid" | "expired" | "invalid";
  license: LicensePayload | null;
  reason: string | null;
}

export const NO_LICENSE: LicenseStatus = { state: "none", license: null, reason: null };

/** A licença libera o recurso? Só uma licença válida (assinada e no prazo) conta. */
export function licenseHas(status: LicenseStatus, feature: LicenseFeature): boolean {
  return status.state === "valid" && !!status.license?.features.includes(feature);
}

/** Validade legível: "perpétua" (null) ou a data de expiração (YYYY-MM-DD). */
export function licenseExpiry(lic: LicensePayload): string | null {
  return lic.exp == null ? null : new Date(lic.exp * 1000).toISOString().slice(0, 10);
}

// ---- store compartilhado (useSyncExternalStore em hooks/useLicense.ts) ----

let current: LicenseStatus = NO_LICENSE;
let loaded = false;
const listeners = new Set<() => void>();

function set(next: LicenseStatus): LicenseStatus {
  current = next;
  loaded = true;
  listeners.forEach((l) => l());
  return next;
}

export function getLicense(): LicenseStatus {
  return current;
}

export function subscribeLicense(listener: () => void): () => void {
  listeners.add(listener);
  if (!loaded) void refreshLicense();
  return () => listeners.delete(listener);
}

export async function refreshLicense(): Promise<LicenseStatus> {
  try {
    return set(await invoke<LicenseStatus>("license_status"));
  } catch {
    return set(NO_LICENSE);
  }
}

/** Ativa a chave colada. Erro (formato/assinatura/expirada) sobe como exceção com o motivo. */
export async function activateLicense(key: string): Promise<LicenseStatus> {
  return set(await invoke<LicenseStatus>("license_activate", { key }));
}

export async function removeLicense(): Promise<LicenseStatus> {
  return set(await invoke<LicenseStatus>("license_remove"));
}
