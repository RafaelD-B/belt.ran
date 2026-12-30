import { describe, it, expect } from "vitest";
import {
  blankGate, effectiveGateAccess, effectiveWrites, gateSecretKey, gateWritesOptions, grantFor, HOUR_MS, isExpired, parseGates,
  parseClients, parseLimit, remainingParts, serializeGates, validateGate,
} from "./gates";

describe("gates", () => {
  it("o Gate nasce somente-leitura e o segredo tem chave própria", () => {
    const g = blankGate("mysql");
    expect(g.writes).toBe("block");
    expect(g.port).toBe(3306);
    expect(gateSecretKey("abc")).toBe("gate:abc");
  });

  it("produção nunca oferece nem mantém escrita livre", () => {
    expect(gateWritesOptions("production")).toEqual(["block", "approve"]);
    expect(gateWritesOptions("dev")).toContain("allow");
    expect(effectiveWrites({ writes: "allow", environment: "production" })).toBe("block");
    expect(effectiveWrites({ writes: "approve", environment: "production" })).toBe("approve");
  });

  it("serializa sem senha e sem campos vazios; relê o que gravou", () => {
    const g = { ...blankGate(), name: " analista ", user: "ro", description: "  ", writes: "allow" as const, environment: "production" as const };
    const raw = serializeGates([g]);
    const j = JSON.parse(raw)[0];
    expect(j.password).toBe("");
    expect(j.name).toBe("analista");
    expect(j.writes).toBe("block");
    expect("description" in j).toBe(false);
    expect(parseGates(raw)).toHaveLength(1);
  });

  it("parse é tolerante: lixo, vazio e engine desconhecido", () => {
    expect(parseGates("")).toEqual([]);
    expect(parseGates("{")).toEqual([]);
    expect(parseGates('[{"id":"a","name":"x","driver":"oracle"},{"id":"b","name":"y","driver":"redis"}]').map((g) => g.id)).toEqual(["b"]);
  });

  it("valida nome (obrigatório, único sem caixa) e campos do engine", () => {
    const a = { ...blankGate(), name: "Leitura", user: "ro" };
    expect(validateGate(a, [])).toBeNull();
    expect(validateGate({ ...a, name: " " }, [])).toBe("gates.err.name");
    expect(validateGate({ ...a, id: "outro", name: "leitura" }, [a])).toBe("gates.err.nameTaken");
    expect(validateGate({ ...a, user: "" }, [])).toBe("gates.err.user");
    expect(validateGate({ ...a, host: "" }, [])).toBe("gates.err.host");
    expect(validateGate({ ...blankGate("sqlite"), name: "s", database: "" }, [])).toBe("gates.err.database");
  });
});

describe("prazo e limites", () => {
  const g = { ...blankGate(), name: "x", user: "u" };
  it("expirado = sem acesso, mesmo ligado; antes do prazo vale a política", () => {
    const comPrazo = { ...g, writes: "approve" as const, expiresAt: 1000 };
    expect(effectiveGateAccess(comPrazo, 999)).toEqual({ enabled: true, writes: "approve" });
    expect(effectiveGateAccess(comPrazo, 1000).enabled).toBe(false);
    expect(isExpired(comPrazo, 5000)).toBe(true);
    expect(isExpired(g, Date.now())).toBe(false);
  });
  it("grantFor liga o Gate e troca o prazo antigo", () => {
    const off = { ...g, enabled: false, expiresAt: 1 };
    expect(grantFor(off, HOUR_MS, 10_000)).toMatchObject({ enabled: undefined, expiresAt: 10_000 + HOUR_MS });
  });
  it("tempo restante legível: minutos (para cima), horas e dias", () => {
    expect(remainingParts(30_000)).toEqual({ key: "gates.in.min", n: 1, m: 0 });
    expect(remainingParts(42 * 60_000)).toMatchObject({ key: "gates.in.min", n: 42 });
    expect(remainingParts(190 * 60_000)).toEqual({ key: "gates.in.hour", n: 3, m: 10 });
    expect(remainingParts(3 * 24 * HOUR_MS)).toEqual({ key: "gates.in.day", n: 3, m: 0 });
  });
  it("limites: inteiro positivo ou nada", () => {
    expect(parseLimit("30")).toBe(30);
    expect(parseLimit(" 2.6 ")).toBe(3);
    for (const bad of ["", "  ", "0", "-5", "abc"]) expect(parseLimit(bad), bad).toBeUndefined();
  });
  it("o que vai para o gates.json inclui prazo e limites (o Rust os aplica)", () => {
    const j = JSON.parse(serializeGates([{ ...g, expiresAt: 123, maxQueriesPerHour: 30, maxRowsPerHour: 5000 }]))[0];
    expect(j).toMatchObject({ expiresAt: 123, maxQueriesPerHour: 30, maxRowsPerHour: 5000 });
  });
});

describe("restrição por agente", () => {
  it("parseClients: lista sem repetição; vazio = qualquer agente", () => {
    expect(parseClients("cursor, claude-code;cursor\n codex ")).toEqual(["cursor", "claude-code", "codex"]);
    expect(parseClients("  ,; ")).toBeUndefined();
    expect(parseClients("")).toBeUndefined();
  });
  it("vai para o gates.json (o Rust filtra pelo nome do cliente MCP)", () => {
    expect(JSON.parse(serializeGates([{ ...blankGate(), name: "x", user: "u", clients: ["cursor"] }]))[0].clients).toEqual(["cursor"]);
  });
});
