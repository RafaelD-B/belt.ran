import { describe, it, expect, vi } from "vitest";
import { revokeAllAgents, enabledGates, type KillIO } from "./killswitch";
import { cleanupStatements, dropManagedRole, type RoleIO } from "./gaterole";
import type { Gate } from "./gates";
import type { ConnectionProfile, QueryOutcome } from "./types";

const out: QueryOutcome = { result_sets: [], elapsed_ms: 1, messages: [], reconnected: false };
const gate = (id: string, over: Partial<Gate> = {}): Gate => ({
  id, name: id, driver: "postgres", host: "h", port: 5432, user: "u", tls: "disable", writes: "block", ...over,
});
const admin: ConnectionProfile = { id: "adm", name: "admin", driver: "postgres", host: "h", port: 5432, user: "root", password: "", database: "d", tls: "disable" };

const mkIO = (over: Partial<KillIO> = {}) => {
  const ran: string[] = [];
  const role: RoleIO = {
    getSecret: async () => "adminpw",
    openSession: vi.fn(async () => "s"),
    closeSession: vi.fn(async () => {}),
    exec: vi.fn(async (_s: string, sql: string) => (ran.push(sql), out)),
    saveGate: vi.fn(),
    test: vi.fn(),
  };
  const saved: Gate[][] = [];
  const io: KillIO = {
    saveAll: async (g) => void saved.push(g),
    forget: vi.fn(async () => {}),
    live: async () => [{ id: "r1" }, { id: "r2" }],
    cancel: vi.fn(async () => {}),
    pending: async () => [{ id: "a1" }],
    deny: vi.fn(async () => {}),
    role,
    ...over,
  };
  return { io, ran, saved };
};

describe("revokeAllAgents", () => {
  it("desliga todos os Gates, cancela o que roda e nega as aprovações pendentes", async () => {
    const { io, saved } = mkIO();
    const gs = [gate("a"), gate("b", { enabled: false }), gate("c")];
    const r = await revokeAllAgents(gs, [], { dropDbUsers: false }, io);
    expect(r).toMatchObject({ disabled: 2, cancelled: 2, denied: 1, dropped: [] });
    expect(saved).toHaveLength(1);
    expect(saved[0].every((g) => g.enabled === false)).toBe(true);
    expect(saved[0].map((g) => g.id)).toEqual(["a", "b", "c"]); // nada é apagado
    expect(io.deny).toHaveBeenCalledWith("a1");
  });

  it("o desligamento vem primeiro e uma falha depois NÃO o desfaz", async () => {
    const order: string[] = [];
    const { io } = mkIO({
      saveAll: async () => void order.push("save"),
      live: async () => { order.push("live"); throw new Error("sem painel"); },
      pending: async () => { order.push("pending"); throw new Error("sem fila"); },
    });
    const r = await revokeAllAgents([gate("a")], [], { dropDbUsers: false }, io);
    expect(order[0]).toBe("save");
    expect(r).toMatchObject({ disabled: 1, cancelled: 0, denied: 0 });
  });

  it("um cancelamento que falha não conta como cancelado", async () => {
    const { io } = mkIO({ cancel: vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValueOnce(undefined) });
    expect((await revokeAllAgents([gate("a")], [], { dropDbUsers: false }, io)).cancelled).toBe(1);
  });

  it("só remove usuários do banco quando pedido, pela conexão de admin, e tira esses Gates da lista", async () => {
    const managed = gate("m", { managed: { adminProfileId: "adm", role: "belt_ro_x" } });
    const manual = gate("n");
    const a = mkIO();
    await revokeAllAgents([managed, manual], [admin], { dropDbUsers: false }, a.io);
    expect(a.ran).toEqual([]); // padrão: reversível, nada some do banco

    const b = mkIO();
    const r = await revokeAllAgents([managed, manual], [admin], { dropDbUsers: true }, b.io);
    expect(r.dropped).toEqual(["belt_ro_x"]);
    expect(b.ran).toEqual(cleanupStatements("postgres", "belt_ro_x"));
    expect(b.saved[b.saved.length - 1].map((g) => g.id)).toEqual(["n"]); // o Gate do usuário removido sai
    expect(b.io.forget).toHaveBeenCalledWith("m");
  });

  it("conexão de admin ausente ou erro do banco: relata e mantém o Gate (desligado)", async () => {
    const managed = gate("m", { managed: { adminProfileId: "sumiu", role: "belt_ro_x" } });
    const a = mkIO();
    const r = await revokeAllAgents([managed], [], { dropDbUsers: true }, a.io);
    expect(r.dropped).toEqual([]);
    expect(r.dropFailed[0].role).toBe("belt_ro_x");
    expect(a.saved[a.saved.length - 1].map((g) => g.id)).toEqual(["m"]);

    const b = mkIO();
    b.io.role.exec = vi.fn(async () => { throw new Error("permission denied"); });
    const r2 = await revokeAllAgents([managed], [{ ...admin, id: "sumiu" }], { dropDbUsers: true }, b.io);
    expect(r2.dropFailed[0].error).toContain("permission denied");
    expect(b.io.role.closeSession).toHaveBeenCalled();
  });

  it("enabledGates ignora os já desligados", () => {
    expect(enabledGates([gate("a"), gate("b", { enabled: false })]).map((g) => g.id)).toEqual(["a"]);
  });
});

describe("cleanupStatements / dropManagedRole", () => {
  it("SQL de remoção por engine; Gate sem usuário gerenciado não faz nada", async () => {
    expect(cleanupStatements("mysql", "r", "10.0.0.%")).toEqual(["DROP USER IF EXISTS 'r'@'10.0.0.%'"]);
    const { io } = mkIO();
    await dropManagedRole(gate("x"), admin, io.role);
    expect(io.role.openSession).not.toHaveBeenCalled();
  });
});
