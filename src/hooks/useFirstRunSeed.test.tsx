import { StrictMode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { useFirstRunSeed } from "./useFirstRunSeed";
import { DEMO_SEEDED_KEY } from "../demoseed";
import { setLang } from "../i18n";

beforeEach(() => {
  localStorage.clear();
  invoke.mockReset();
  setLang("en");
});

const setup = (profiles: Array<{ id: string }> = [], strict = false) => {
  const setProfiles = vi.fn();
  const newTab = vi.fn().mockResolvedValue("tab-id");
  renderHook(() => useFirstRunSeed({ profiles: profiles as never, setProfiles, newTab }), {
    wrapper: strict ? StrictMode : undefined,
  });
  return { setProfiles, newTab };
};

describe("useFirstRunSeed — o agente é a primeira tela", () => {
  it("1ª execução: demo em arquivo aberta ao agente, aba de consulta e, por cima, a aba de agentes", async () => {
    invoke.mockResolvedValue("/cfg/com.beltran.app/demo.sqlite");
    const { setProfiles, newTab } = setup();
    await waitFor(() => expect(newTab).toHaveBeenCalledTimes(2));

    expect(invoke).toHaveBeenCalledWith("ensure_demo_database");
    const demo = setProfiles.mock.calls[0][0][0];
    expect(demo).toMatchObject({ database: "/cfg/com.beltran.app/demo.sqlite" });
    expect(demo.agentAccess).toBeUndefined(); // o agente enxerga o Gate, não a conexão do dev
    const gatesWrite = invoke.mock.calls.find((c) => c[0] === "write_app_store");
    expect(gatesWrite?.[1].name).toBe("gates.json");
    const [gate] = JSON.parse(gatesWrite![1].content);
    expect(gate).toMatchObject({ name: "Demo (local)", database: "/cfg/com.beltran.app/demo.sqlite", writes: "approve", password: "" });
    // 1ª aba: consulta pronta (só lê); 2ª (a ativa no fim): atividade dos agentes
    expect(newTab.mock.calls[0][2]).toBe("query");
    expect(newTab.mock.calls[0][1]).toMatch(/FROM customers c/);
    expect(newTab.mock.calls[1][2]).toBe("agents");
    expect(localStorage.getItem(DEMO_SEEDED_KEY)).toBe("1");
  });

  it("se o backend não cria o arquivo, cai no :memory: (autossuficiente) e não abre o guia de agentes", async () => {
    invoke.mockRejectedValue(new Error("sem permissão"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { setProfiles, newTab } = setup();
    await waitFor(() => expect(newTab).toHaveBeenCalledTimes(1));

    const demo = setProfiles.mock.calls[0][0][0];
    expect(demo.database).toBe(":memory:");
    expect(invoke.mock.calls.some((c) => c[0] === "write_app_store")).toBe(false); // sem arquivo, sem Gate
    expect(newTab.mock.calls[0][1]).toMatch(/CREATE TABLE/i); // o script que cria e popula
    expect(newTab.mock.calls[0][2]).toBe("query");
    warn.mockRestore();
  });

  it("não semeia quando já há conexão salva, nem quando a demo já foi semeada e apagada", async () => {
    const a = setup([{ id: "x" }]);
    localStorage.setItem(DEMO_SEEDED_KEY, "1");
    const b = setup([]);
    await new Promise((r) => setTimeout(r, 20));
    expect(a.newTab).not.toHaveBeenCalled();
    expect(b.newTab).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("StrictMode (efeito rodado duas vezes) semeia uma vez só: a flag é gravada antes do await", async () => {
    invoke.mockResolvedValue("/cfg/demo.sqlite");
    const { setProfiles, newTab } = setup([], true);
    await waitFor(() => expect(newTab).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 30));
    expect(setProfiles).toHaveBeenCalledTimes(1);
    expect(newTab).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls.filter((c) => c[0] === "ensure_demo_database")).toHaveLength(1);
    expect(invoke.mock.calls.filter((c) => c[0] === "write_app_store")).toHaveLength(1);
  });
});
