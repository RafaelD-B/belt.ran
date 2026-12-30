import { describe, expect, it } from "vitest";
import {
  effectivePolicy,
  fromSharedProfile,
  inviteLink,
  inviteProblem,
  makeInviteCode,
  parseInvite,
  POLITICA_PADRAO,
  slugify,
  toSharedGate,
  toSharedProfile,
  fromSharedGate,
  type Invite,
} from "./teams";
import { FakeTeamsBackend, TeamsError, type KV } from "./teamsapi";
import type { ConnectionProfile } from "./types";
import { DRIVERS } from "./engines";
import { effectiveGateAccess, type Gate } from "./gates";

const memKv = (): KV => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
};

const pg: ConnectionProfile = {
  id: "p1",
  name: "loja-prod",
  driver: "postgres",
  host: "db.interno",
  port: 5432,
  user: "ana",
  password: "s3gredo!",
  database: "loja",
  tls: "verifyfull",
  environment: "production",
  ssh: { host: "bastion", port: 22, user: "ana" },
  options: {},
  agentAccess: true,
};

describe("toSharedProfile — nada secreto sai", () => {
  it("remove usuário, senha e túnel SSH", () => {
    const s = toSharedProfile(pg);
    const json = JSON.stringify(s);
    expect(json).not.toContain("s3gredo!");
    expect(json).not.toContain("ana");
    expect(json).not.toContain("bastion");
    expect(s).not.toHaveProperty("user");
    expect(s).not.toHaveProperty("password");
    expect(s).not.toHaveProperty("ssh");
    expect(s.host).toBe("db.interno");
    expect(s.environment).toBe("production");
  });

  it("remove opções sensíveis (campos password do registry e nomes que denunciam segredo)", () => {
    const kafka: ConnectionProfile = {
      ...pg,
      driver: "kafka",
      options: { security: "SASL_SSL", saslMechanism: "PLAIN", schemaRegistryPassword: "x", apiToken: "y" },
    };
    const s = toSharedProfile(kafka);
    expect(s.options).toEqual({ security: "SASL_SSL", saslMechanism: "PLAIN" });
  });

  it("vale para TODOS os engines: nenhuma chave de opção marcada como password vaza", () => {
    for (const d of DRIVERS) {
      const p: ConnectionProfile = { ...pg, driver: d, options: { secretAccessKey: "k", password: "p" } };
      const s = toSharedProfile(p);
      expect(Object.keys(s.options), d).toEqual([]);
    }
  });

  it("o perfil compartilhado não carrega política de agente (isso é dos Gates)", () => {
    expect(toSharedProfile(pg)).not.toHaveProperty("policy");
    expect(POLITICA_PADRAO.agentAccess).toBe(false);
  });
});

describe("fromSharedProfile", () => {
  it("monta o perfil local com a credencial desta pessoa, sem campos de agente", () => {
    const local = fromSharedProfile(toSharedProfile(pg), { user: "bia", password: "outra" }, "novo-id");
    expect(local).toMatchObject({ id: "novo-id", user: "bia", password: "outra", host: "db.interno" });
    expect(local.agentAccess).toBeUndefined();
    expect(local.agentWrites).toBeUndefined();
  });
});

const gate: Gate = {
  id: "g1", name: "vendas-leitura", description: "relatórios", driver: "postgres", host: "db.interno", port: 5432,
  user: "claude_ro", database: "vendas", tls: "verifyfull", environment: "production",
  ssh: { host: "bastion", port: 22, user: "ana" }, options: { schemaRegistryPassword: "x", security: "SASL_SSL" },
  writes: "approve",
};

describe("Gates compartilhados", () => {
  it("toSharedGate: nada secreto sai (usuário, túnel, opção sensível) e a política é fechada por padrão", () => {
    const s = toSharedGate(gate);
    const json = JSON.stringify(s);
    for (const segredo of ["claude_ro", "bastion", "ana", "schemaRegistryPassword"]) expect(json).not.toContain(segredo);
    expect(s).not.toHaveProperty("user");
    expect(s).not.toHaveProperty("ssh");
    expect(s.options).toEqual({ security: "SASL_SSL" });
    expect(s.policy).toEqual(POLITICA_PADRAO);
    expect(s.host).toBe("db.interno");
  });

  it("fromSharedGate: login próprio, só-leitura por conta própria e preso à política do time", () => {
    const policy = { agentAccess: true, readOnly: false, writes: "approve" as const };
    const local = fromSharedGate(toSharedGate(gate, policy), "bia", "novo");
    expect(local).toMatchObject({ id: "novo", user: "bia", writes: "block", teamGateId: "g1", teamPolicy: policy });
    expect(JSON.stringify(local)).not.toContain("claude_ro");
  });

  it("effectiveGateAccess: o time é um teto — o dono endurece, nunca afrouxa", () => {
    const team = { agentAccess: true, readOnly: false, writes: "approve" as const };
    expect(effectiveGateAccess({ ...gate, environment: "dev", writes: "allow", teamPolicy: team })).toEqual({ enabled: true, writes: "approve" });
    expect(effectiveGateAccess({ ...gate, environment: "dev", writes: "block", teamPolicy: { ...team, writes: "allow" } })).toEqual({ enabled: true, writes: "block" });
    expect(effectiveGateAccess({ ...gate, teamPolicy: { ...team, readOnly: true, writes: "allow" } }).writes).toBe("block");
    expect(effectiveGateAccess({ ...gate, teamPolicy: { ...team, agentAccess: false } }).enabled).toBe(false);
    expect(effectiveGateAccess({ ...gate, enabled: false }).enabled).toBe(false);
    expect(effectiveGateAccess({ ...gate, environment: "dev", writes: "allow" })).toEqual({ enabled: true, writes: "allow" });
  });
});

describe("effectivePolicy — a mais restritiva vence", () => {
  const time = { agentAccess: true, readOnly: false, writes: "approve" as const };
  it("sem política local vale a do time", () => {
    expect(effectivePolicy(undefined, time)).toEqual(time);
  });
  it("o membro pode endurecer", () => {
    expect(effectivePolicy({ readOnly: true, writes: "block" }, time)).toEqual({
      agentAccess: true,
      readOnly: true,
      writes: "block",
    });
  });
  it("o membro não consegue afrouxar", () => {
    const fechado = { agentAccess: false, readOnly: true, writes: "block" as const };
    expect(effectivePolicy({ agentAccess: true, readOnly: false, writes: "allow" }, fechado)).toEqual(fechado);
  });
});

describe("convite", () => {
  it("código: slug do time + 6 caracteres sem ambíguos", () => {
    const c = makeInviteCode("Açaí & Cia");
    expect(c).toMatch(/^acai-cia-[a-z2-9]{6}$/);
    expect(c).not.toMatch(/[01ilo]{6}$/);
  });
  it("slugify", () => {
    expect(slugify("  Time Dados!! ")).toBe("time-dados");
    expect(slugify("???")).toBe("time");
  });
  it("parseInvite aceita código, deep link e https; rejeita lixo", () => {
    expect(parseInvite("acme-x7k2m9")).toBe("acme-x7k2m9");
    expect(parseInvite(" ACME-X7K2M9 ")).toBe("acme-x7k2m9");
    expect(parseInvite(inviteLink("acme-x7k2m9"))).toBe("acme-x7k2m9");
    expect(parseInvite("https://beltran.app/join/acme-x7k2m9?utm=1")).toBe("acme-x7k2m9");
    expect(parseInvite("")).toBeNull();
    expect(parseInvite("ab")).toBeNull();
    expect(parseInvite("http://evil.example/join/acme-x7k2m9")).toBeNull();
    expect(parseInvite("beltran://join/../../etc")).toBeNull();
    expect(parseInvite("drop table; --")).toBeNull();
  });
  it("inviteProblem: revogado, expirado, esgotado", () => {
    const inv: Invite = { code: "a-bcdef2", teamId: "t", createdBy: "u", expiresAt: 1000, maxUses: 2, uses: 0, revoked: false };
    expect(inviteProblem(inv, 500)).toBeNull();
    expect(inviteProblem(inv, 1000)).toBe("expired");
    expect(inviteProblem({ ...inv, uses: 2 }, 500)).toBe("exhausted");
    expect(inviteProblem({ ...inv, revoked: true }, 500)).toBe("revoked");
  });
});

describe("FakeTeamsBackend — fluxo de convite", () => {
  const setup = () => {
    let now = 1_000_000;
    const kv = memKv();
    const api = new FakeTeamsBackend(kv, () => now);
    const owner = api.newUser("Ana");
    const team = api.createTeam(owner, "Acme");
    return { api, owner, team, tick: (ms: number) => (now += ms) };
  };

  it("dono cria time, gera convite e outra pessoa entra como membro", () => {
    const { api, owner, team } = setup();
    const inv = api.createInvite(owner, team.id);
    const bia = api.newUser("Bia");
    expect(api.teamOf(bia.id)).toBeNull();
    api.acceptInvite(bia, inv.code);
    expect(api.teamOf(bia.id)?.role).toBe("member");
    expect(api.members(team.id).map((m) => m.name).sort()).toEqual(["Ana", "Bia"]);
  });

  it("convite expirado, revogado e esgotado são recusados com motivo", () => {
    const { api, owner, team, tick } = setup();
    const exp = api.createInvite(owner, team.id, { ttlMs: 1000 });
    tick(2000);
    expect(() => api.acceptInvite(api.newUser("X"), exp.code)).toThrow(expect.objectContaining({ code: "expired" }));

    const rev = api.createInvite(owner, team.id);
    api.revokeInvite(owner, rev.code);
    expect(() => api.acceptInvite(api.newUser("Y"), rev.code)).toThrow(expect.objectContaining({ code: "revoked" }));

    const one = api.createInvite(owner, team.id, { maxUses: 1 });
    api.acceptInvite(api.newUser("Z"), one.code);
    expect(() => api.acceptInvite(api.newUser("W"), one.code)).toThrow(expect.objectContaining({ code: "exhausted" }));
  });

  it("código inexistente → not-found; quem já está num time → already-member", () => {
    const { api, owner } = setup();
    expect(() => api.acceptInvite(api.newUser("Q"), "nao-existe")).toThrow(expect.objectContaining({ code: "not-found" }));
    const inv = api.createInvite(owner, api.teamOf(owner.id)!.team.id);
    expect(() => api.acceptInvite(owner, inv.code)).toThrow(TeamsError);
  });

  it("membro comum não gera convite nem compartilha perfil", () => {
    const { api, owner, team } = setup();
    const inv = api.createInvite(owner, team.id);
    const bia = api.newUser("Bia");
    api.acceptInvite(bia, inv.code);
    expect(() => api.createInvite(bia, team.id)).toThrow(expect.objectContaining({ code: "forbidden" }));
    expect(() => api.shareProfile(bia, team.id, toSharedProfile(pg))).toThrow(expect.objectContaining({ code: "forbidden" }));
  });

  it("o que fica guardado na «nuvem» não tem segredo", () => {
    const { api, owner, team } = setup();
    api.shareProfile(owner, team.id, toSharedProfile(pg));
    const bia = api.newUser("Bia");
    api.acceptInvite(bia, api.createInvite(owner, team.id).code);
    const visto = JSON.stringify(api.sharedProfiles(team.id));
    expect(visto).not.toContain("s3gredo!");
    expect(visto).toContain("db.interno");
  });

  it("Gates: só admin compartilha; membro vê o Gate sem segredo e o admin muda a política", () => {
    const { api, owner, team } = setup();
    const bia = api.newUser("Bia");
    api.acceptInvite(bia, api.createInvite(owner, team.id).code);
    expect(() => api.shareGate(bia, team.id, toSharedGate(gate))).toThrow(expect.objectContaining({ code: "forbidden" }));
    api.shareGate(owner, team.id, toSharedGate(gate));
    api.setGatePolicy(owner, team.id, "g1", { agentAccess: true, readOnly: false, writes: "approve" });
    expect(() => api.setGatePolicy(bia, team.id, "g1", POLITICA_PADRAO)).toThrow(expect.objectContaining({ code: "forbidden" }));
    const visto = JSON.stringify(api.sharedGates(team.id));
    expect(visto).not.toContain("claude_ro");
    expect(api.sharedGates(team.id)[0].policy.agentAccess).toBe(true);
  });

  it("sair do time remove a associação", () => {
    const { api, owner, team } = setup();
    const bia = api.newUser("Bia");
    api.acceptInvite(bia, api.createInvite(owner, team.id).code);
    api.leaveTeam(bia);
    expect(api.teamOf(bia.id)).toBeNull();
  });
});
