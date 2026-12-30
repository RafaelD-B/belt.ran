import { renderHook } from "@testing-library/react";
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Mocka a fronteira com o backend (Tauri): nada de invoke real nos testes.
vi.mock("../api", () => ({
  execute: vi.fn().mockResolvedValue({
    result_sets: [{ columns: [], rows: [["0"]], affected_rows: null }],
    elapsed_ms: 1,
    messages: [],
    reconnected: false,
  }),
  streamStart: vi.fn().mockResolvedValue({ stream_id: "sx" }),
  streamNext: vi.fn().mockResolvedValue({ columns: [], rows: [], done: true }),
  streamStop: vi.fn(),
  cancelQuery: vi.fn(),
}));

import * as api from "../api";
import { useQueryRunner } from "./useQueryRunner";
import type { ConnectionProfile, QueryTab } from "../types";
import { setLang } from "../i18n";

// Frases conferidas em pt-BR.
beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));

const executeMock = api.execute as unknown as ReturnType<typeof vi.fn>;
const streamStartMock = api.streamStart as unknown as ReturnType<typeof vi.fn>;

/** Monta o hook com uma aba conectada + perfil, expondo os espiões das guardas. */
function setup(sql: string, profileOver: Partial<ConnectionProfile>, askConfirmResult = true, tabOver: Partial<QueryTab> = {}) {
  const profile = {
    id: "p1",
    name: "conn",
    driver: "postgres",
    host: "h",
    port: 5432,
    user: "u",
    readOnly: false,
    environment: "dev",
    ...profileOver,
  } as unknown as ConnectionProfile;
  const tab = {
    id: "t1",
    kind: "query",
    profileId: "p1",
    sessionId: "s1",
    sql,
    executing: false,
    autocommit: true,
    txnActive: false,
    maxRows: 100,
    activeResultSet: 0,
    runSeq: 0,
    ...tabOver,
  } as unknown as QueryTab;

  const patchTab = vi.fn();
  const askConfirm = vi.fn().mockResolvedValue(askConfirmResult);
  const { result } = renderHook(() =>
    useQueryRunner({
      tabs: [tab],
      activeTabId: "t1",
      profiles: [profile],
      editorRef: { current: null },
      detachedTabsRef: { current: new Set() },
      patchTab,
      setHistory: vi.fn(),
      askConfirm,
      askTextAsync: vi.fn(),
      resolveProfile: vi.fn().mockImplementation(async (p) => p),
    }),
  );
  return { run: result.current.runActiveTab, patchTab, askConfirm };
}

// Escrita executa via `execute`; leitura (SELECT único) vai por `streamStart`.
const ranWrite = (sql: string) => executeMock.mock.calls.some((c) => c[1] === sql);
const streamed = (sql: string) => streamStartMock.mock.calls.some((c) => c[1] === sql);

beforeEach(() => {
  executeMock.mockClear();
  streamStartMock.mockClear();
});

describe("useQueryRunner — guardas de escrita", () => {
  it("somente-leitura BLOQUEIA escrita (não executa, marca erro)", async () => {
    const del = "DELETE FROM pedidos WHERE id = 1";
    const { run, patchTab } = setup(del, { readOnly: true });
    await run();
    expect(ranWrite(del)).toBe(false);
    expect(executeMock).not.toHaveBeenCalled(); // nem a sonda roda
    expect(patchTab).toHaveBeenCalledWith("t1", expect.objectContaining({ error: expect.stringMatching(/somente-leitura/i) }));
  });

  it("somente-leitura PERMITE leitura (SELECT roda, via streaming)", async () => {
    const sel = "SELECT * FROM pedidos";
    const { run, askConfirm } = setup(sel, { readOnly: true });
    await run();
    expect(streamed(sel)).toBe(true);
    expect(askConfirm).not.toHaveBeenCalled();
  });

  it("PRODUÇÃO pede confirmação; cancelar ABORTA a escrita", async () => {
    const upd = "UPDATE pedidos SET pago = true WHERE id = 1";
    const { run, askConfirm } = setup(upd, { environment: "production" }, false);
    await run();
    expect(askConfirm).toHaveBeenCalled();
    expect(ranWrite(upd)).toBe(false);
  });

  it("PRODUÇÃO com confirmação → executa", async () => {
    const upd = "UPDATE pedidos SET pago = true WHERE id = 1";
    const { run, askConfirm } = setup(upd, { environment: "production" }, true);
    await run();
    expect(askConfirm).toHaveBeenCalled();
    expect(ranWrite(upd)).toBe(true);
  });

  it("DELETE sem WHERE (destrutivo) pede confirmação mesmo em dev", async () => {
    const del = "DELETE FROM pedidos";
    const { run, askConfirm } = setup(del, { environment: "dev" }, false);
    await run();
    expect(askConfirm).toHaveBeenCalled();
    expect(ranWrite(del)).toBe(false);
  });

  it("SELECT em dev não pede confirmação e roda", async () => {
    const sel = "SELECT 1";
    const { run, askConfirm } = setup(sel, { environment: "dev" });
    await run();
    expect(askConfirm).not.toHaveBeenCalled();
    expect(streamed(sel)).toBe(true);
  });

  it("DSL `find` é traduzida para SQL antes de rodar", async () => {
    const { run } = setup("find pedidos where status = pago limit 5", { environment: "dev" });
    await run();
    expect(streamed("SELECT * FROM pedidos WHERE status = 'pago' LIMIT 5;")).toBe(true);
  });
});

describe("useQueryRunner — banco da aba", () => {
  // Regressão: o SELECT vai por stream, que abre conexão própria. Ela ia ao banco do PERFIL e
  // ignorava o banco escolhido no seletor da aba: trocar de banco «não funcionava» no PostgreSQL.
  it("o stream do SELECT conecta no banco trocado da aba, não no do perfil", async () => {
    const sel = "SELECT * FROM pedidos";
    const { run } = setup(sel, { database: "postgres" }, true, { database: "demo_rh" });
    await run();
    expect(streamStartMock).toHaveBeenCalledWith(expect.objectContaining({ id: "p1", database: "demo_rh" }), sel, expect.any(Number));
  });

  it("aba sem banco próprio usa o banco do perfil", async () => {
    const sel = "SELECT 1";
    const { run } = setup(sel, { database: "loja" });
    await run();
    expect(streamStartMock).toHaveBeenCalledWith(expect.objectContaining({ database: "loja" }), sel, expect.any(Number));
  });
});

describe("useQueryRunner — guardas do MongoDB", () => {
  const ranCmd = (needle: string) => executeMock.mock.calls.some((c) => String(c[1]).includes(needle));

  it("somente-leitura bloqueia escrita no Mongo", async () => {
    const { run, patchTab } = setup('db.pedidos.deleteOne({ status: "x" })', {
      driver: "mongodb",
      database: "app",
      readOnly: true,
    });
    await run();
    expect(ranCmd("deleteOne")).toBe(false);
    expect(patchTab).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ error: expect.stringMatching(/somente-leitura/i) }),
    );
  });

  it("deleteMany sem filtro (coleção inteira) confirma; cancelar aborta", async () => {
    const { run, askConfirm } = setup("db.pedidos.deleteMany({})", { driver: "mongodb", database: "app" }, false);
    await run();
    expect(askConfirm).toHaveBeenCalled();
    expect(ranCmd("deleteMany")).toBe(false); // só a sonda countDocuments rodou
  });

  it("find (leitura) não pede confirmação", async () => {
    const { run, askConfirm } = setup("db.pedidos.find({})", { driver: "mongodb", database: "app" });
    await run();
    expect(askConfirm).not.toHaveBeenCalled();
  });
});
