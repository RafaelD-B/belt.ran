import { describe, it, expect, vi } from "vitest";
import { gateFromProfile, migrateLegacyAgentAccess, stripLegacyAgentFields, type MigrateIO } from "./gatesmigrate";
import { parseGates } from "./gates";
import type { ConnectionProfile } from "./types";

const base = (over: Partial<ConnectionProfile>): ConnectionProfile => ({
  id: "p1", name: "prod-pg", driver: "postgres", host: "db", port: 5432, user: "app", password: "", database: "app", tls: "require", ...over,
});

const io = (gatesRaw = ""): MigrateIO & { written: string[] } => {
  const written: string[] = [];
  return {
    written,
    readGates: async () => gatesRaw,
    writeGates: async (r) => void written.push(r),
    copySecret: vi.fn(async () => {}),
  };
};

describe("migração agentAccess → Gate", () => {
  it("o Gate herda a política efetiva e o id do perfil", () => {
    const g = gateFromProfile(
      base({ environment: "production", agentWrites: "allow", agentDescription: " ERP ", agentTimeoutSecs: 10, agentMaskAuto: false, agentRunbookOnly: true, agentMaskColumns: ["cpf"] }),
      new Set(),
    );
    expect(g).toMatchObject({ id: "p1", name: "prod-pg", writes: "block", description: "ERP", timeoutSecs: 10, maskAuto: false, runbookOnly: true, maskColumns: ["cpf"], inheritedCredential: true });
    expect(gateFromProfile(base({ readOnly: true, agentWrites: "allow" }), new Set()).writes).toBe("block");
    expect(gateFromProfile(base({}), new Set()).writes).toBe("allow"); // padrão antigo fora de produção
  });

  it("migra só quem tinha acesso, tira os campos agent* de TODOS e copia a senha", async () => {
    const a = base({ id: "a", name: "A", agentAccess: true, agentWrites: "approve" });
    const b = base({ id: "b", name: "B", agentWrites: "block" });
    const i = io();
    const r = await migrateLegacyAgentAccess([a, b], i);
    expect(r!.migrated.map((g) => g.id)).toEqual(["a"]);
    expect(r!.profiles.some((p) => "agentAccess" in p || "agentWrites" in p)).toBe(false);
    expect(parseGates(i.written[0]).map((g) => g.id)).toEqual(["a"]);
    expect(i.copySecret).toHaveBeenCalledWith("a", "gate:a");
    expect(JSON.parse(i.written[0])[0].password).toBe("");
  });

  it("sem nada a migrar devolve null e não grava", async () => {
    const i = io();
    expect(await migrateLegacyAgentAccess([base({})], i)).toBeNull();
    expect(i.written).toEqual([]);
  });

  it("idempotente: Gate já existente não é duplicado nem sobrescrito", async () => {
    const existing = JSON.stringify([{ id: "a", name: "A", driver: "postgres", host: "x", port: 1, user: "u", tls: "disable", writes: "block" }]);
    const i = io(existing);
    const r = await migrateLegacyAgentAccess([base({ id: "a", name: "A", agentAccess: true })], i);
    expect(r!.migrated).toEqual([]);
    expect(i.written).toEqual([]);
    expect("agentAccess" in r!.profiles[0]).toBe(false);
  });

  it("nomes repetidos ganham sufixo", async () => {
    const i = io();
    const r = await migrateLegacyAgentAccess([base({ id: "a", name: "X", agentAccess: true }), base({ id: "b", name: "x", agentAccess: true })], i);
    expect(r!.migrated.map((g) => g.name)).toEqual(["X", "x (2)"]);
  });

  it("falha ao gravar lança: os perfis não são tocados (tenta de novo depois)", async () => {
    const i = io();
    i.writeGates = async () => {
      throw new Error("disco cheio");
    };
    await expect(migrateLegacyAgentAccess([base({ agentAccess: true })], i)).rejects.toThrow("disco cheio");
  });

  it("a falha da cópia da senha não derruba a migração", async () => {
    const i = io();
    i.copySecret = async () => {
      throw new Error("keychain negado");
    };
    const r = await migrateLegacyAgentAccess([base({ agentAccess: true })], i);
    expect(r!.migrated).toHaveLength(1);
    expect(stripLegacyAgentFields(base({ agentAccess: true })) as object).not.toHaveProperty("agentAccess");
  });
});
