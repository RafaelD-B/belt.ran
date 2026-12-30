import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";

export type UpdateStatus = "idle" | "checking" | "uptodate" | "available" | "downloading" | "installing" | "error";

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes?: string;
}

/** Objeto Update do plugin — tipado de leve para não depender do import no browser. */
interface UpdateHandle {
  version: string;
  currentVersion: string;
  body?: string;
  downloadAndInstall: (
    onEvent: (e: { event: string; data?: { contentLength?: number; chunkLength?: number } }) => void,
  ) => Promise<void>;
}

/** Onde baixar a versão nova quando o app não pode se atualizar sozinho (repositório público de distribuição). */
export const RELEASES_URL = "https://github.com/RafaelD-B/belt.ran-dist/releases/latest";

const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Versão que o usuário dispensou («depois»): a checagem automática não volta a avisar dela. */
export const DISMISSED_KEY = "beltran.update.dismissedVersion";

function readDismissed(): string | null {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

function writeDismissed(version: string) {
  try {
    localStorage.setItem(DISMISSED_KEY, version);
  } catch {
    /* sem storage: o aviso só some nesta sessão */
  }
}

/** `tauri dev` roda a versão do branch, quase sempre atrás da publicada: avisar ali é ruído. */
const autoCheckEnabled = () => !(import.meta.env.DEV && import.meta.env.MODE !== "test");

/**
 * Auto-update: no boot (só no app nativo) checa o feed de releases; se houver
 * versão nova, expõe os dados e um `install()` que baixa, instala e relança.
 * No browser/dev não faz nada (sem IPC do Tauri).
 */
export function useAppUpdate() {
  const [status, setStatus] = useState<UpdateStatus>("idle");
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [progress, setProgress] = useState(0); // 0..1
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [handle, setHandle] = useState<UpdateHandle | null>(null);
  // Linux instalado por .deb/.rpm: quem atualiza é o gerenciador de pacotes, não o updater (só o AppImage se troca).
  const [selfUpdate, setSelfUpdate] = useState(true);
  useEffect(() => {
    if (!isTauri()) return;
    invoke<boolean>("can_self_update").then(setSelfUpdate, () => {});
  }, []);

  /** Checa o feed de releases. `manual` sinaliza um clique do usuário — aí mostramos
   *  o estado "checando/atualizado", em vez do silêncio da checagem automática. */
  const check = useCallback(async (manual = false) => {
    if (!isTauri()) return;
    if (manual) {
      setStatus("checking");
      setError(null);
    }
    try {
      const { check: doCheck } = await import("@tauri-apps/plugin-updater");
      const update = (await doCheck()) as UpdateHandle | null;
      if (update) {
        setHandle(update);
        setInfo({
          version: update.version,
          currentVersion: update.currentVersion,
          notes: update.body,
        });
        // Automática: respeita o «depois» dado a esta versão (o aviso volta quando sair outra).
        // Manual: o usuário pediu, mostra sempre.
        setDismissed(!manual && readDismissed() === update.version);
        setStatus("available");
      } else if (manual) {
        setStatus("uptodate");
      }
    } catch (e) {
      if (manual) {
        setError(String(e));
        setStatus("error");
      }
      // checagem automática falha em silêncio (sem rede/feed): não incomoda.
    }
  }, []);

  // Checagem automática no boot (silenciosa).
  useEffect(() => {
    if (!autoCheckEnabled()) return;
    void check(false);
  }, [check]);

  const install = useCallback(async () => {
    if (!handle) return;
    if (!selfUpdate) {
      // Sem auto-update: abre a página de download em vez de tentar trocar um binário que não é nosso.
      try {
        const { openUrl } = await import("@tauri-apps/plugin-opener");
        await openUrl(RELEASES_URL);
      } catch (e) {
        setError(String(e));
        setStatus("error");
      }
      return;
    }
    try {
      setStatus("downloading");
      setError(null);
      let total = 0;
      let got = 0;
      await handle.downloadAndInstall((ev) => {
        if (ev.event === "Started") total = ev.data?.contentLength ?? 0;
        else if (ev.event === "Progress") {
          got += ev.data?.chunkLength ?? 0;
          if (total > 0) setProgress(got / total);
        } else if (ev.event === "Finished") {
          setStatus("installing");
        }
      });
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (e) {
      setError(String(e));
      setStatus("error");
    }
  }, [handle, selfUpdate]);

  return {
    status,
    info,
    progress,
    error,
    dismissed,
    /** true = o app não se atualiza sozinho (Linux .deb/.rpm): «instalar» vira «baixar». */
    manual: !selfUpdate,
    install,
    check: () => check(true),
    dismiss: () => {
      if (info) writeDismissed(info.version);
      setDismissed(true);
    },
  };
}
