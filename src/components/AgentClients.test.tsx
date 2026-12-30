import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { AgentClients } from "./AgentClients";
import { setLang } from "../i18n";

afterEach(cleanup);
beforeEach(() => {
  setLang("pt");
  invoke.mockReset();
});

const list = [
  { kind: "claude-code", state: "outdated", config_path: "/u/.claude.json" },
  { kind: "claude-desktop", state: "not-connected", config_path: "/u/c.json" },
  { kind: "cursor", state: "not-installed", config_path: "/u/.cursor/mcp.json" },
  { kind: "codex", state: "connected", config_path: "/u/.codex/config.toml" },
];

describe("AgentClients", () => {
  it("lista os clientes com o estado e a ação certa de cada um", async () => {
    invoke.mockResolvedValueOnce(list);
    const r = render(<AgentClients />);
    await waitFor(() => expect(r.container.querySelectorAll(".agent-client").length).toBe(4));
    const row = (name: string) =>
      [...r.container.querySelectorAll(".agent-client")].find((li) => li.textContent?.startsWith(name))!;
    expect(row("Claude Code").textContent).toContain("aponta para outro belt.ran");
    expect(row("Claude Code").querySelector("button")?.textContent).toBe("Reconectar");
    expect(row("Claude Desktop").querySelector("button")?.textContent).toBe("Conectar");
    expect(row("Cursor").textContent).toContain("não instalado");
    expect(row("Cursor").querySelector("button")).toBeNull();
    expect(row("Codex").querySelector("button")?.textContent).toBe("Desconectar");
  });

  it("conectar chama o backend e atualiza a linha; erro aparece na linha", async () => {
    invoke.mockResolvedValueOnce(list);
    const r = render(<AgentClients />);
    await waitFor(() => expect(r.container.querySelectorAll(".agent-client").length).toBe(4));
    const desktop = () => [...r.container.querySelectorAll(".agent-client")].find((li) => li.textContent?.startsWith("Claude Desktop"))!;
    invoke.mockResolvedValueOnce({ kind: "claude-desktop", state: "connected", config_path: "/u/c.json" });
    fireEvent.click(desktop().querySelector("button")!);
    await waitFor(() => expect(desktop().textContent).toContain("conectado"));
    expect(invoke).toHaveBeenLastCalledWith("agent_client_connect", { kind: "claude-desktop" });

    const code = () => [...r.container.querySelectorAll(".agent-client")].find((li) => li.textContent?.startsWith("Claude Code"))!;
    invoke.mockRejectedValueOnce("Claude Code CLI not found. Run in a terminal: claude mcp add …");
    fireEvent.click(code().querySelector("button")!);
    await waitFor(() => expect(code().querySelector(".agent-client-error")?.textContent).toContain("CLI not found"));
  });
});
