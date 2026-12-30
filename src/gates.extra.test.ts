import { describe, expect, it } from "vitest";
import {
  blankGate, DB_CHOICE_ENGINES, effectiveGateAccess, gateAsProfile, grantFor, HOUR_MS, isExpired, parseClients, parseDatabases, parseGates,
  parseLimit, remainingParts, serializeGates, validateGate,
} from "./gates";

const gate = (o: Partial<ReturnType<typeof blankGate>> = {}) => ({ ...blankGate(), name: "g", user: "ro", ...o });

describe("parseDatabases", () => {
  it("separa por vírgula, ponto e vírgula e quebra de linha", () => expect(parseDatabases("a, b;c\nd")).toEqual(["a", "b", "c", "d"]));
  it("remove repetidos e espaços", () => expect(parseDatabases(" a , a ,b ")).toEqual(["a", "b"]));
  it("vazio vira undefined", () => {
    expect(parseDatabases("")).toBeUndefined();
    expect(parseDatabases(" , ; ")).toBeUndefined();
  });
  it("um só", () => expect(parseDatabases("vendas")).toEqual(["vendas"]));
  it("mantém maiúsculas (bancos diferenciam)", () => expect(parseDatabases("Vendas,vendas")).toEqual(["Vendas", "vendas"]));
});

describe("DB_CHOICE_ENGINES", () => {
  it("só engines de servidor com vários bancos", () => {
    expect(DB_CHOICE_ENGINES).toContain("postgres");
    expect(DB_CHOICE_ENGINES).not.toContain("sqlite");
    expect(DB_CHOICE_ENGINES).not.toContain("redis");
  });
});

describe("parseClients e parseLimit", () => {
  it("clients: separa e deduplica", () => expect(parseClients("cursor, claude-code, cursor")).toEqual(["cursor", "claude-code"]));
  it("clients: vazio = qualquer agente", () => expect(parseClients("  ")).toBeUndefined());
  it.each([["10", 10], ["1.6", 2], [" 5 ", 5]])("limite %s → %s", (raw, n) => expect(parseLimit(raw)).toBe(n));
  it.each(["", "  ", "0", "-3", "abc", "NaN"])("limite inválido %j → sem teto", (raw) => expect(parseLimit(raw)).toBeUndefined());
});

describe("remainingParts", () => {
  it("menos de um minuto arredonda para 1 min", () => expect(remainingParts(1_000)).toEqual({ key: "gates.in.min", n: 1, m: 0 }));
  it("59 min", () => expect(remainingParts(59 * 60_000)).toEqual({ key: "gates.in.min", n: 59, m: 0 }));
  it("1 h exata", () => expect(remainingParts(HOUR_MS)).toEqual({ key: "gates.in.hour", n: 1, m: 0 }));
  it("1 h 30", () => expect(remainingParts(90 * 60_000)).toEqual({ key: "gates.in.hour", n: 1, m: 30 }));
  it("47 h ainda em horas", () => expect(remainingParts(47 * HOUR_MS).key).toBe("gates.in.hour"));
  it("48 h vira dias", () => expect(remainingParts(48 * HOUR_MS)).toEqual({ key: "gates.in.day", n: 2, m: 0 }));
  it("7 dias", () => expect(remainingParts(7 * 24 * HOUR_MS).n).toBe(7));
  it("zero ou negativo não vai abaixo de 1 min", () => expect(remainingParts(-5).n).toBe(1));
});

describe("prazo e acesso", () => {
  it("sem prazo nunca expira", () => expect(isExpired({}, 9e15)).toBe(false));
  it("expira exatamente no instante", () => {
    expect(isExpired({ expiresAt: 100 }, 99)).toBe(false);
    expect(isExpired({ expiresAt: 100 }, 100)).toBe(true);
  });
  it("grantFor liga o Gate e define o prazo", () => {
    const g = grantFor(gate({ enabled: false, expiresAt: 5 }), HOUR_MS, 1000);
    expect(g.enabled).toBeUndefined();
    expect(g.expiresAt).toBe(1000 + HOUR_MS);
  });
  it("Gate desligado não dá acesso", () => expect(effectiveGateAccess(gate({ enabled: false })).enabled).toBe(false));
  it("Gate expirado não dá acesso", () => expect(effectiveGateAccess(gate({ expiresAt: 10 }), 20).enabled).toBe(false));
  it("Gate dentro do prazo dá acesso", () => expect(effectiveGateAccess(gate({ expiresAt: 100 }), 20).enabled).toBe(true));
  it("política do time endurece a do Gate", () => {
    const g = gate({ writes: "allow", teamPolicy: { agentAccess: true, readOnly: true, writes: "allow" } as never });
    expect(effectiveGateAccess(g).writes).toBe("block");
  });
  it("time pode desligar o acesso", () => {
    const g = gate({ teamPolicy: { agentAccess: false, readOnly: false, writes: "allow" } as never });
    expect(effectiveGateAccess(g).enabled).toBe(false);
  });
  it("produção com allow vira block", () => expect(effectiveGateAccess(gate({ environment: "production", writes: "allow" })).writes).toBe("block"));
});

describe("validateGate", () => {
  it("nome obrigatório", () => expect(validateGate(gate({ name: "  " }), [])).toBe("gates.err.name"));
  it("nome repetido (sem diferenciar maiúsculas)", () => {
    expect(validateGate(gate({ name: "Loja" }), [gate({ name: "loja" })])).toBe("gates.err.nameTaken");
  });
  it("o próprio Gate não conta como repetido", () => {
    const g = gate({ name: "x" });
    expect(validateGate(g, [g])).toBeNull();
  });
  it("sqlite exige o arquivo", () => {
    expect(validateGate(gate({ driver: "sqlite", name: "s", database: "" }), [])).toBe("gates.err.database");
    expect(validateGate(gate({ driver: "sqlite", name: "s", database: "/x.db" }), [])).toBeNull();
  });
  it("host obrigatório nos engines de rede", () => expect(validateGate(gate({ host: " " }), [])).toBe("gates.err.host"));
});

describe("persistência de gates.json", () => {
  it("databases sobrevive ao ciclo gravar/ler", () => {
    const g = gate({ databases: ["demo_rh", "demo_financeiro"] });
    expect(parseGates(serializeGates([g]))[0].databases).toEqual(["demo_rh", "demo_financeiro"]);
  });
  it("não grava senha", () => expect(JSON.parse(serializeGates([gate()]))[0].password).toBe(""));
  it("JSON inválido ou não-lista vira vazio", () => {
    expect(parseGates("{")).toEqual([]);
    expect(parseGates('{"a":1}')).toEqual([]);
    expect(parseGates("  ")).toEqual([]);
  });
  it("descarta itens sem id/nome ou de engine desconhecido", () => {
    const raw = JSON.stringify([{ id: "1", name: "a", driver: "postgres" }, { id: "2", name: "b", driver: "nope" }, { name: "c", driver: "mysql" }, null]);
    expect(parseGates(raw).map((g) => g.id)).toEqual(["1"]);
  });
  it("produção grava a política efetiva", () => {
    expect(JSON.parse(serializeGates([gate({ environment: "production", writes: "allow" })]))[0].writes).toBe("block");
  });
});

describe("gateAsProfile", () => {
  it("copia o destino e usa a senha informada", () => {
    const p = gateAsProfile(gate({ host: "h", port: 1, database: "d", user: "u" }), "pw");
    expect([p.host, p.port, p.database, p.user, p.password]).toEqual(["h", 1, "d", "u", "pw"]);
  });
  it("sem nome, usa o usuário", () => expect(gateAsProfile(gate({ name: "" }), "").name).toBe("ro"));
  it("ssh ausente vira null", () => expect(gateAsProfile(gate(), "").ssh).toBeNull());
});

describe("proteções do Gate (injeção, objetos, isca)", () => {
  it("parseNameList separa por vírgula/linha e tira repetição", async () => {
    const { parseNameList, parseCellCap } = await import("./gates");
    expect(parseNameList("pedidos, vendas.*\n tmp_* ,pedidos")).toEqual(["pedidos", "vendas.*", "tmp_*"]);
    expect(parseNameList("  ")).toBeUndefined();
    expect(parseCellCap("")).toBeUndefined();
    expect(parseCellCap("0")).toBe(0);
    expect(parseCellCap("500")).toBe(500);
    expect(parseCellCap("-3")).toBeUndefined();
  });
  it("serializa só o que foi configurado (vazio e padrão saem)", async () => {
    const { blankGate, serializeGates, parseGates } = await import("./gates");
    const g = { ...blankGate("postgres"), name: "x", allowObjects: [], decoys: [], injection: "flag" as const };
    const plain = JSON.parse(serializeGates([g]))[0];
    expect("allowObjects" in plain || "decoys" in plain || "injection" in plain).toBe(false);
    const full = { ...g, allowObjects: ["pedidos"], decoys: ["zz_isca"], injection: "redact" as const, reads: "approve" as const, maxCellChars: 0 };
    const back = parseGates(serializeGates([full]))[0];
    expect(back).toMatchObject({ allowObjects: ["pedidos"], decoys: ["zz_isca"], injection: "redact", reads: "approve", maxCellChars: 0 });
  });
});
