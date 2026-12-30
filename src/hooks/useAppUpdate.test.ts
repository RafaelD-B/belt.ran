import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const invoke = vi.fn();
const openUrl = vi.fn();
const relaunch = vi.fn();
const downloadAndInstall = vi.fn(async () => {});
const check = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: (...a: unknown[]) => openUrl(...a) }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: (...a: unknown[]) => relaunch(...a) }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: (...a: unknown[]) => check(...a) }));

import { DISMISSED_KEY, RELEASES_URL, useAppUpdate } from "./useAppUpdate";

const update = { version: "0.28.0", currentVersion: "0.27.0", body: "notas", downloadAndInstall };

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  invoke.mockReset();
  openUrl.mockReset();
  relaunch.mockReset();
  downloadAndInstall.mockClear();
  check.mockReset();
  check.mockResolvedValue(update);
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe("useAppUpdate — auto-update vs. instalado por pacote (Linux .deb/.rpm)", () => {
  it("app que se atualiza sozinho: baixa, instala e relança (não abre a página)", async () => {
    invoke.mockResolvedValue(true);
    const { result } = renderHook(() => useAppUpdate());
    await waitFor(() => expect(result.current.status).toBe("available"));
    expect(result.current.manual).toBe(false);
    await act(() => result.current.install());
    expect(downloadAndInstall).toHaveBeenCalledTimes(1);
    expect(relaunch).toHaveBeenCalledTimes(1);
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("instalado por pacote: `manual` e o botão abre a página de download, sem tentar trocar o binário", async () => {
    invoke.mockResolvedValue(false);
    const { result } = renderHook(() => useAppUpdate());
    await waitFor(() => expect(result.current.status).toBe("available"));
    await waitFor(() => expect(result.current.manual).toBe(true));
    await act(() => result.current.install());
    expect(openUrl).toHaveBeenCalledWith(RELEASES_URL);
    expect(downloadAndInstall).not.toHaveBeenCalled();
    expect(relaunch).not.toHaveBeenCalled();
    expect(result.current.status).toBe("available"); // segue disponível: o usuário ainda não atualizou
  });

  it("falha ao abrir a página: mostra o erro", async () => {
    invoke.mockResolvedValue(false);
    openUrl.mockRejectedValue(new Error("sem navegador"));
    const { result } = renderHook(() => useAppUpdate());
    await waitFor(() => expect(result.current.manual).toBe(true));
    await waitFor(() => expect(result.current.status).toBe("available"));
    await act(() => result.current.install());
    expect(result.current.status).toBe("error");
    expect(result.current.error).toContain("sem navegador");
  });

  it("sem o comando no backend (versão antiga) assume auto-update: comportamento de antes", async () => {
    invoke.mockRejectedValue(new Error("unknown command"));
    const { result } = renderHook(() => useAppUpdate());
    await waitFor(() => expect(result.current.status).toBe("available"));
    expect(result.current.manual).toBe(false);
  });
});

describe("useAppUpdate — «depois» é lembrado por versão", () => {
  it("dispensar grava a versão; na próxima abertura a mesma versão não avisa", async () => {
    invoke.mockResolvedValue(true);
    const first = renderHook(() => useAppUpdate());
    await waitFor(() => expect(first.result.current.status).toBe("available"));
    act(() => first.result.current.dismiss());
    expect(localStorage.getItem(DISMISSED_KEY)).toBe("0.28.0");
    first.unmount();

    const again = renderHook(() => useAppUpdate());
    await waitFor(() => expect(again.result.current.status).toBe("available"));
    expect(again.result.current.dismissed).toBe(true);
    expect(again.result.current.info?.version).toBe("0.28.0"); // o «Sobre» ainda oferece instalar
  });

  it("versão mais nova que a dispensada volta a avisar", async () => {
    invoke.mockResolvedValue(true);
    localStorage.setItem(DISMISSED_KEY, "0.27.5");
    const { result } = renderHook(() => useAppUpdate());
    await waitFor(() => expect(result.current.status).toBe("available"));
    expect(result.current.dismissed).toBe(false);
  });

  it("checagem manual ignora o «depois»", async () => {
    invoke.mockResolvedValue(true);
    localStorage.setItem(DISMISSED_KEY, "0.28.0");
    const { result } = renderHook(() => useAppUpdate());
    await waitFor(() => expect(result.current.dismissed).toBe(true));
    await act(() => result.current.check());
    expect(result.current.dismissed).toBe(false);
  });
});
