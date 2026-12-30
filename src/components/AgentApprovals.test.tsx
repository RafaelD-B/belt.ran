import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
const setFocus = vi.fn(async () => {});
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setFocus }) }));
const notify = vi.fn(async () => {});
vi.mock("../notify", () => ({ notify: (...a: unknown[]) => notify(...(a as [])) }));

import { AgentApprovals, revealHidden, statementCount } from "./AgentApprovals";
import { setLang } from "../i18n";

afterEach(cleanup);
beforeEach(() => {
  setLang("pt");
  invoke.mockReset();
  notify.mockClear();
  setFocus.mockClear();
});

const req = {
  id: "r1",
  ts: Date.now(),
  expires_at: Date.now() + 90_000,
  client: "claude-code 2.1",
  connection: "loja-producao",
  connection_id: "p1",
  driver: "postgres",
  environment: "production",
  query: "DELETE FROM pedidos WHERE status = 'cancelado'",
};

describe("AgentApprovals", () => {
  it("sem pedidos não mostra nada", async () => {
    invoke.mockResolvedValue([]);
    const r = render(<AgentApprovals pollMs={50} />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("agent_approvals_pending"));
    expect(r.container.querySelector(".approval-modal")).toBeNull();
  });

  it("pedido novo: traz a janela, notifica e mostra conexão, cliente e SQL", async () => {
    invoke.mockResolvedValue([req]);
    const r = render(<AgentApprovals pollMs={10_000} />);
    await waitFor(() => expect(r.container.querySelector(".approval-modal")).toBeTruthy());
    expect(r.container.querySelector(".approval-who")?.textContent).toContain("claude-code 2.1 quer rodar em «loja-producao»");
    expect(r.container.querySelector(".approval-env")).toBeTruthy();
    expect(r.container.querySelector(".approval-sql")?.textContent).toBe(req.query);
    expect(setFocus).toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("Agente pede aprovação", "Uma escrita em «loja-producao» espera você no belt.ran.");
  });

  it("aprovar e recusar gravam a decisão; erro (expirou) aparece", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "agent_approvals_pending" ? [req] : undefined));
    const r = render(<AgentApprovals pollMs={10_000} />);
    await waitFor(() => expect((r.getByText("Aprovar e executar") as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 });
    fireEvent.click(r.getByText("Aprovar e executar"));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("agent_approval_decide", { id: "r1", approve: true }));
    cleanup();

    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "agent_approvals_pending") return [req];
      throw "this request expired";
    });
    const r2 = render(<AgentApprovals pollMs={10_000} />);
    await waitFor(() => expect((r2.getByText("Recusar") as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 });
    fireEvent.click(r2.getByText("Recusar"));
    await waitFor(() => expect(r2.container.querySelector(".approval-error")?.textContent).toBe("this request expired"));
    expect(invoke).toHaveBeenCalledWith("agent_approval_decide", { id: "r1", approve: false });
  });

  it("Esc e clique fora não decidem", async () => {
    invoke.mockResolvedValue([req]);
    const r = render(<AgentApprovals pollMs={10_000} />);
    await waitFor(() => expect(r.container.querySelector(".approval-modal")).toBeTruthy());
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.mouseDown(r.container.querySelector(".modal-backdrop")!);
    expect(r.container.querySelector(".approval-modal")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith("agent_approval_decide", expect.anything());
  });
});

describe("AgentApprovals — o que se aprova é o que se vê", () => {
  it("botões travados logo que o pedido aparece", async () => {
    invoke.mockResolvedValue([req]);
    const r = render(<AgentApprovals pollMs={10_000} />);
    await waitFor(() => expect(r.container.querySelector(".approval-modal")).toBeTruthy());
    expect((r.getByText("Aprovar e executar") as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect((r.getByText("Aprovar e executar") as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 });
  });

  it("invisíveis, linhas em branco e vários comandos ficam evidentes", () => {
    expect(revealHidden("UPDATE t SET a=1 \u202eWHERE id=5")).toBe("UPDATE t SET a=1 ⟨RLO⟩WHERE id=5");
    expect(revealHidden("a\u200bb")).toBe("a⟨ZWSP⟩b");
    expect(revealHidden("UPDATE t SET a=1" + "\n".repeat(300) + "; DROP TABLE users")).toContain("⟨300 linhas em branco⟩");
    expect(statementCount("UPDATE t SET a=1; DROP TABLE users")).toBe(2);
    expect(statementCount("UPDATE t SET a=';'")).toBe(1);
  });

  it("vários comandos mostram o aviso", async () => {
    invoke.mockResolvedValue([{ ...req, query: "UPDATE t SET a=1; DROP TABLE users" }]);
    const r = render(<AgentApprovals pollMs={10_000} />);
    await waitFor(() => expect(r.container.querySelector(".approval-warn")?.textContent).toBe("Atenção: são 2 comandos — todos rodam se você aprovar."));
  });
});
