import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { AgentQuickstart } from "./AgentQuickstart";
import type { AgentAuditEntry } from "../agentaudit";
import { setLang } from "../i18n";

const clients = (state: string) => [
  { kind: "claude-code", state, config_path: "/x" },
  { kind: "cursor", state: "not-installed", config_path: null },
];
const call = (over: Partial<AgentAuditEntry> = {}): AgentAuditEntry => ({
  ts: 1, tool: "query", connection: "Demo (local)", connection_id: "d", driver: "sqlite",
  query: "SELECT 1", status: "ok", elapsed_ms: 1, ...over,
});

beforeEach(() => {
  setLang("en");
  invoke.mockReset();
});
afterEach(cleanup);

const stepsOf = (c: Element) => [...c.querySelectorAll(".qs-step")].map((s) => ({
  done: s.classList.contains("done"), current: s.classList.contains("current"),
}));

describe("AgentQuickstart", () => {
  it("do zero: nenhum passo feito e o 1º em destaque", async () => {
    invoke.mockResolvedValue(clients("not-connected"));
    const r = render(<AgentQuickstart entries={[]} />);
    await waitFor(() => expect(r.container.querySelector(".agent-client")).toBeTruthy());
    expect(stepsOf(r.container)).toEqual([
      { done: false, current: true }, { done: false, current: false }, { done: false, current: false },
    ]);
  });

  it("cliente conectado marca o passo 1 e passa o destaque ao 2", async () => {
    invoke.mockResolvedValue(clients("connected"));
    const r = render(<AgentQuickstart entries={[]} />);
    await waitFor(() => expect(stepsOf(r.container)[0].done).toBe(true));
    expect(stepsOf(r.container)[1]).toEqual({ done: false, current: true });
  });

  it("qualquer chamada no log marca o passo 2; só uma escrita que passou pela aprovação marca o 3", async () => {
    invoke.mockResolvedValue(clients("connected"));
    const a = render(<AgentQuickstart entries={[call()]} />);
    await waitFor(() => expect(stepsOf(a.container)[0].done).toBe(true));
    expect(stepsOf(a.container).map((s) => s.done)).toEqual([true, true, false]);
    expect(stepsOf(a.container)[2].current).toBe(true);
    a.unmount();

    const b = render(<AgentQuickstart entries={[call(), call({ approval: "approved" })]} />);
    await waitFor(() => expect(stepsOf(b.container)[0].done).toBe(true));
    expect(stepsOf(b.container).every((s) => s.done)).toBe(true);
    expect(stepsOf(b.container).some((s) => s.current)).toBe(false);
  });

  it("aprovação negada ou expirada também conta: o usuário viu o diálogo", async () => {
    invoke.mockResolvedValue(clients("connected"));
    const r = render(<AgentQuickstart entries={[call({ approval: "denied" })]} />);
    await waitFor(() => expect(stepsOf(r.container)[0].done).toBe(true));
    expect(stepsOf(r.container)[2].done).toBe(true);
  });

  it("os prompts citam a conexão demo e o botão copia o texto exato", async () => {
    invoke.mockResolvedValue(clients("connected"));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const r = render(<AgentQuickstart entries={[]} connection="Demo (local)" />);
    const prompts = [...r.container.querySelectorAll(".qs-prompt code")].map((c) => c.textContent);
    expect(prompts[0]).toBe("Using the belt.ran MCP server, list the tables in the «Demo (local)» connection and show the 3 customers who spent the most.");
    expect(prompts[1]).toMatch(/Ada Lovelace \(ada@example\.com\).*«Demo \(local\)»/);
    fireEvent.click(r.container.querySelectorAll(".qs-prompt button")[0]);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(prompts[0]));
    await waitFor(() => expect(r.container.querySelector(".qs-prompt button")?.textContent).toBe("Copied ✓"));
  });

  it("segue o idioma da UI", async () => {
    invoke.mockResolvedValue(clients("not-connected"));
    setLang("pt");
    const r = render(<AgentQuickstart entries={[]} />);
    expect(r.container.querySelector("h3")?.textContent).toBe("Comece aqui: seu primeiro agente em três passos");
    expect(r.container.querySelectorAll(".qs-prompt code")[0].textContent).toMatch(/Usando o servidor MCP do belt\.ran/);
    setLang("en");
  });
});
