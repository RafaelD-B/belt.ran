import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";

const agentAudit = vi.fn();
const readAppStore = vi.fn().mockResolvedValue("");
vi.mock("../api", () => ({
  agentAudit: (...a: unknown[]) => agentAudit(...a),
  readAppStore: (...a: unknown[]) => readAppStore(...a),
  writeAppStore: vi.fn(),
  keychainSet: vi.fn(),
  keychainDelete: vi.fn(),
  keychainGet: vi.fn(),
  testConnection: vi.fn(),
}));

import { AgentActivityView } from "./AgentActivityView";
import { setLang } from "../i18n";
import type { AgentAuditEntry } from "../agentaudit";

const entry = (over: Partial<AgentAuditEntry>): AgentAuditEntry => ({
  ts: 1_700_000_000_000,
  tool: "query",
  connection: "SQLServer",
  connection_id: "c1",
  driver: "sqlserver",
  query: "SELECT 1",
  status: "ok",
  elapsed_ms: 12,
  ...over,
});

beforeEach(() => {
  setLang("pt");
  agentAudit.mockReset();
});
afterEach(cleanup);

async function open(entries: AgentAuditEntry[]) {
  agentAudit.mockResolvedValue(entries);
  const r = render(<AgentActivityView />);
  await waitFor(() => expect(r.container.querySelector(".agent-row")).toBeTruthy());
  return r;
}

describe("AgentActivityView — realce da query", () => {
  it("SQL aparece colorido na linha e no detalhe expandido", async () => {
    const r = await open([entry({ query: "CREATE TABLE t (id INT);\nSELECT 'x' FROM t" })]);
    expect(r.container.querySelector(".agent-query code .hl-kw")?.textContent).toBe("CREATE");
    fireEvent.click(r.getByRole("button", { name: /detalhes|details/i }));
    const pre = r.container.querySelector(".agent-detail pre")!;
    expect(pre.querySelector(".hl-kw")).toBeTruthy();
    expect(pre.querySelector(".hl-st")?.textContent).toBe("'x'");
    expect(pre.textContent).toBe("CREATE TABLE t (id INT);\nSELECT 'x' FROM t"); // o texto não muda
  });

  it("engine de comando (Mongo) fica em texto puro", async () => {
    const r = await open([entry({ driver: "mongodb", query: "db.pedidos.find({ status: 'ok' })" })]);
    expect(r.container.querySelector(".agent-query code")?.innerHTML).not.toContain("hl-");
  });

  it("não deixa o conteúdo do log virar HTML", async () => {
    const r = await open([entry({ query: "SELECT '<img src=x onerror=alert(1)>' AS a" })]);
    expect(r.container.querySelector("img")).toBeNull();
    expect(r.container.querySelector(".agent-query code")?.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("sem nenhuma chamada, o guia inicial abre sozinho; com chamadas fica oculto e dá para alternar", async () => {
    agentAudit.mockResolvedValue([]);
    const vazio = render(<AgentActivityView />);
    await waitFor(() => expect(vazio.container.querySelector(".qs")).toBeTruthy());
    expect(vazio.container.querySelector(".agent-empty")).toBeNull(); // o guia já cobre o estado vazio
    fireEvent.click(vazio.getByRole("button", { name: /Ocultar guia|Hide guide/ }));
    expect(vazio.container.querySelector(".agent-empty")).toBeTruthy(); // sem o guia, volta o texto curto
    cleanup();

    const r = await open([entry({})]);
    expect(r.container.querySelector(".qs")).toBeNull();
    fireEvent.click(r.getByRole("button", { name: /Guia inicial|Setup guide/ }));
    expect(r.container.querySelector(".qs")).toBeTruthy();
    fireEvent.click(r.getByRole("button", { name: /Ocultar guia|Hide guide/ }));
    expect(r.container.querySelector(".qs")).toBeNull();
  });
});


describe("AgentActivityView — filtro por Gate", () => {
  it("lista todos os Gates (mesmo sem chamadas) e abre já filtrada pelo Gate escolhido", async () => {
    agentAudit.mockResolvedValue([entry({ connection: "ro", connection_id: "g1" })]);
    readAppStore.mockResolvedValue(
      JSON.stringify([
        { id: "g1", name: "ro", driver: "sqlite", host: "", port: 0, user: "", tls: "disable", writes: "block" },
        { id: "g2", name: "sem-chamadas", driver: "sqlite", host: "", port: 0, user: "", tls: "disable", writes: "block" },
      ]),
    );
    const r = render(<AgentActivityView initialConnectionId="g2" />);
    await waitFor(() => expect(r.getByRole("option", { name: "sem-chamadas" })).toBeTruthy());
    const sel = r.container.querySelector("select") as HTMLSelectElement;
    expect(sel.value).toBe("g2");
    expect(sel.options[sel.selectedIndex].text).toBe("sem-chamadas");
    readAppStore.mockResolvedValue("");
  });
});
