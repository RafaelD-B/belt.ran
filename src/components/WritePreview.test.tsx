import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

const calls: string[] = [];
let sessions: Array<Record<string, unknown>> = [];
let closed: string[] = [];
let handler: (sql: string) => unknown[][] = () => [];

vi.mock("../api", () => ({
  readAppStore: vi.fn(async () => JSON.stringify([{ id: "g1", name: "suporte", driver: "postgres", host: "h", port: 1, user: "u", database: "loja", tls: "disable", writes: "approve" }])),
  keychainGet: vi.fn(async () => "pw"),
  createSession: vi.fn(async (p: Record<string, unknown>) => {
    sessions.push(p);
    return "s1";
  }),
  closeSession: vi.fn(async (s: string) => {
    closed.push(s);
  }),
  execute: vi.fn(async (_s: string, sql: string) => {
    calls.push(sql);
    const rows = handler(sql);
    return { result_sets: [{ columns: sql.startsWith("SELECT *") ? [{ name: "status", type_name: "" }] : [], rows, truncated: false }], elapsed_ms: 1, messages: [], reconnected: false };
  }),
}));

import { WritePreview } from "./WritePreview";
import { setLang } from "../i18n";
import type { AgentApprovalRequest } from "../agentaudit";

const req = (query: string, over: Partial<AgentApprovalRequest> = {}): AgentApprovalRequest => ({
  id: "r1", ts: 1, expires_at: 2, connection: "suporte", connection_id: "g1", driver: "postgres", query, ...over,
});

beforeEach(() => {
  setLang("pt");
  calls.length = 0;
  sessions = [];
  closed = [];
  handler = (sql) => (sql.startsWith("SELECT COUNT") ? [["3"]] : [["ativo"], ["ativo"]]);
});
afterEach(cleanup);

describe("WritePreview", () => {
  it("UPDATE simples: mostra quantas linhas atinge e o antes → depois", async () => {
    const { findByText, container } = render(<WritePreview req={req("UPDATE pedidos SET status = 'cancelado' WHERE cliente = 7")} />);
    expect(await findByText("Atinge 3 linhas agora.")).toBeTruthy();
    expect(container.textContent).toContain("ativo");
    expect(container.textContent).toContain("cancelado");
  });
  it("o diff fica numa caixa com rolagem própria (diff grande não empurra os botões)", async () => {
    handler = (sql) => (sql.startsWith("SELECT COUNT") ? [["500"]] : Array.from({ length: 20 }, () => ["ativo"]));
    const { findByText, container } = render(<WritePreview req={req("UPDATE pedidos SET status = 'cancelado' WHERE cliente = 7")} />);
    await findByText("Atinge 500 linhas agora.");
    const box = container.querySelector(".approval-diff-scroll");
    expect(box?.querySelector("table.approval-diff")).toBeTruthy();
    expect(box?.querySelectorAll("tr").length).toBe(20);
  });
  it("só roda SELECTs, numa sessão somente-leitura, e fecha a sessão", async () => {
    const { findByText } = render(<WritePreview req={req("DELETE FROM pedidos WHERE id < 5")} />);
    await findByText("Atinge 3 linhas agora.");
    expect(calls.every((c) => c.trimStart().toUpperCase().startsWith("SELECT"))).toBe(true);
    expect(sessions[0].readOnly).toBe(true);
    await waitFor(() => expect(closed).toEqual(["s1"]));
  });
  it("usa o banco que o agente escolheu", async () => {
    const { findByText } = render(<WritePreview req={req("DELETE FROM t WHERE id = 1", { database: "demo_rh" })} />);
    await findByText("Atinge 3 linhas agora.");
    expect(sessions[0].database).toBe("demo_rh");
  });
  it("sem banco escolhido usa o do Gate", async () => {
    const { findByText } = render(<WritePreview req={req("DELETE FROM t WHERE id = 1")} />);
    await findByText("Atinge 3 linhas agora.");
    expect(sessions[0].database).toBe("loja");
  });
  it("zero linhas", async () => {
    handler = (sql) => (sql.startsWith("SELECT COUNT") ? [["0"]] : []);
    const { findByText } = render(<WritePreview req={req("DELETE FROM t WHERE id = 999")} />);
    expect(await findByText("Não atinge nenhuma linha agora.")).toBeTruthy();
  });
  it("mais que o teto da contagem", async () => {
    handler = (sql) => (sql.startsWith("SELECT COUNT") ? [["10001"]] : []);
    const { findByText } = render(<WritePreview req={req("DELETE FROM t")} />);
    expect(await findByText("Atinge mais de 10 mil linhas agora.")).toBeTruthy();
  });
  it("INSERT, comando complexo e engine sem prévia: não mostra nada e não abre sessão", async () => {
    for (const r of [req("INSERT INTO t VALUES (1)"), req("UPDATE a SET x = 1 FROM b WHERE a.id = b.id"), req("DELETE FROM t", { driver: "sqlserver" })]) {
      const { container, unmount } = render(<WritePreview req={r} />);
      await new Promise((res) => setTimeout(res, 30));
      expect(container.textContent).toBe("");
      unmount();
    }
    expect(sessions).toHaveLength(0);
  });
  it("Gate que não existe mais: prévia indisponível (sem quebrar)", async () => {
    const { findByText } = render(<WritePreview req={req("DELETE FROM t", { connection_id: "outro" })} />);
    expect(await findByText("Prévia indisponível para este comando.")).toBeTruthy();
  });
});
