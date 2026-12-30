import { describe, it, expect } from "vitest";
import { paramChanges, paramError, paramsFromConfig, paramsPatch, patroniUrlGuesses, restartOrder, type PgSetting } from "./pgparams";

const setting = (name: string, vartype: string, extra: Partial<PgSetting> = {}): PgSetting => ({
  name,
  setting: null,
  unit: null,
  context: "user",
  vartype,
  enumvals: null,
  min_val: null,
  max_val: null,
  pending_restart: "false",
  short_desc: null,
  ...extra,
});
const settings = new Map(
  [
    setting("work_mem", "integer", { unit: "kB", min_val: "64", max_val: "2147483647" }),
    setting("max_connections", "integer", { context: "postmaster", min_val: "1", max_val: "262143" }),
    setting("log_min_duration_statement", "integer", { unit: "ms", min_val: "-1", max_val: "2147483647" }),
    setting("wal_compression", "enum", { enumvals: "pglz,lz4,zstd,on,off" }),
    setting("jit", "bool"),
    setting("port", "integer"),
  ].map((s) => [s.name, s]),
);

describe("validação de parâmetro", () => {
  it("aceita valores bons (com unidade, enum, bool, extensão com ponto)", () => {
    expect(paramError("work_mem", "8MB", settings)).toBeNull();
    expect(paramError("max_connections", "200", settings)).toBeNull();
    expect(paramError("wal_compression", "LZ4", settings)).toBeNull();
    expect(paramError("jit", "off", settings)).toBeNull();
    expect(paramError("pg_stat_statements.max", "10000", settings)).toBeNull();
  });

  it("recusa desconhecido, gerenciado pelo Patroni, tipo errado e fora do intervalo", () => {
    expect(paramError("work_meme", "8MB", settings)).toBeTruthy();
    expect(paramError("port", "5433", settings)).toBeTruthy();
    expect(paramError("jit", "talvez", settings)).toBeTruthy();
    expect(paramError("wal_compression", "gzip", settings)).toBeTruthy();
    expect(paramError("max_connections", "0", settings)).toBeTruthy();
    expect(paramError("work_mem", "oito", settings)).toBeTruthy();
    expect(paramError("work_mem", "", settings)).toBeTruthy();
    expect(paramError("a;b", "1", settings)).toBeTruthy();
  });
});

describe("mudanças e PATCH", () => {
  it("só o que mudou; removido vira null", () => {
    const before = paramsFromConfig({ max_connections: 100, work_mem: "4MB", jit: false, wal_level: "replica" });
    expect(before).toEqual({ max_connections: "100", work_mem: "4MB", jit: "off", wal_level: "replica" });
    const changes = paramChanges(before, [
      { name: "max_connections", value: "200" },
      { name: "work_mem", value: "4MB" },
      { name: "wal_level", value: "replica" },
      { name: "log_min_duration_statement", value: "500ms" },
      { name: " ", value: "" },
    ]);
    expect(changes).toEqual([
      { name: "jit", before: "off", after: null },
      { name: "log_min_duration_statement", before: null, after: "500ms" },
      { name: "max_connections", before: "100", after: "200" },
    ]);
    expect(paramsPatch(changes)).toEqual({ jit: null, log_min_duration_statement: "500ms", max_connections: "200" });
  });
});

describe("restart nó a nó", () => {
  const m = (name: string, leader: boolean, old = "100", next = "200") => ({ name, leader, apiUrl: null, params: [{ name: "max_connections", old, new: next }] });

  it("subindo: réplicas primeiro, líder por último; descendo: líder primeiro", () => {
    expect(restartOrder([m("pg3", true), m("pg2", false), m("pg1", false)]).map((x) => x.name)).toEqual(["pg1", "pg2", "pg3"]);
    expect(restartOrder([m("pg2", false, "200", "100"), m("pg3", true, "200", "100")]).map((x) => x.name)).toEqual(["pg3", "pg2"]);
  });

  it("endereços da API de cada nó: lembrado, anunciado, configurado e portas vizinhas (com o login da configurada)", () => {
    expect(patroniUrlGuesses("http://127.0.0.1:28008", "http://pg2:8008/patroni", undefined).slice(0, 4)).toEqual([
      "http://pg2:8008",
      "http://127.0.0.1:28008",
      "http://127.0.0.1:28009",
      "http://127.0.0.1:28007",
    ]);
    expect(patroniUrlGuesses("http://admin:x@10.0.0.1:8008", "http://pg2:8008/patroni", "http://10.0.0.2:8008")).toEqual([
      "http://admin:x@10.0.0.2:8008",
      "http://admin:x@pg2:8008",
      "http://admin:x@10.0.0.1:8008",
    ]);
  });
});
