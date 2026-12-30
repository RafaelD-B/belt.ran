import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { AgentLive } from "./AgentLive";
import { setLang } from "../i18n";

afterEach(cleanup);
beforeEach(() => {
  setLang("pt");
  invoke.mockReset();
});

const run = {
  id: "l1",
  ts: Date.now() - 12_000,
  deadline: Date.now() + 60_000,
  client: "claude-code 2.1",
  tool: "query",
  connection: "loja-producao",
  connection_id: "p1",
  driver: "postgres",
  environment: "production",
  query: "select *\n  from pedidos p join itens i on i.pedido = p.id",
};

describe("AgentLive", () => {
  it("sem nada rodando não aparece", async () => {
    invoke.mockResolvedValue([]);
    const r = render(<AgentLive pollMs={10_000} />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("agent_live"));
    expect(r.container.querySelector(".agent-live")).toBeNull();
  });

  it("mostra conexão, tempo, SQL e cancela pelo id", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "agent_live" ? [run] : undefined));
    const r = render(<AgentLive pollMs={10_000} />);
    await waitFor(() => expect(r.container.querySelector(".agent-live")).toBeTruthy());
    expect(r.container.querySelector(".agent-live-conn")?.textContent).toContain("loja-producao");
    expect(r.container.querySelector(".agent-live-time")?.textContent).toMatch(/^1[12]s$/);
    expect(r.container.querySelector(".agent-live-sql")?.textContent).toBe("select * from pedidos p join itens i on i.pedido = p.id");
    fireEvent.click(r.getByText("Cancelar"));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("agent_live_cancel", { id: "l1" }));
    expect(r.getByText("Cancelando…")).toBeTruthy();
  });
});
