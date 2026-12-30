// Teams (protótipo): «nuvem» SIMULADA em armazenamento local. Mesma forma da API
// prevista — quando o backend existir, só esta camada troca.
// NÃO é segurança: serve para validar o fluxo (criar time → convite → entrar →
// perfis sem segredo) antes de construir o servidor.

import {
  inviteProblem,
  makeInviteCode,
  POLITICA_PADRAO,
  SETE_DIAS_MS,
  type AgentPolicy,
  type Invite,
  type InviteProblem,
  type SharedGate,
  type SharedProfile,
  type TeamRole,
  type TeamUser,
} from "./teams";

export interface Team {
  id: string;
  name: string;
}
export interface Membership {
  teamId: string;
  userId: string;
  role: TeamRole;
}

interface Db {
  users: TeamUser[];
  teams: Team[];
  members: Membership[];
  invites: Invite[];
  profiles: Array<SharedProfile & { teamId: string }>;
  gates: Array<SharedGate & { teamId: string }>;
}

export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

export class TeamsError extends Error {
  constructor(
    public code: "not-found" | "forbidden" | InviteProblem | "already-member",
    message?: string,
  ) {
    super(message ?? code);
  }
}

export const DB_KEY = "beltran.teams.fakecloud";
export const ME_KEY = "beltran.teams.me";

const vazio = (): Db => ({ users: [], teams: [], members: [], invites: [], profiles: [], gates: [] });
const uid = (p: string) => `${p}_${Math.random().toString(36).slice(2, 10)}`;

export class FakeTeamsBackend {
  constructor(
    private kv: KV,
    private now: () => number = Date.now,
  ) {}

  private load(): Db {
    try {
      const raw = this.kv.getItem(DB_KEY);
      return raw ? { ...vazio(), ...(JSON.parse(raw) as Partial<Db>) } : vazio();
    } catch {
      return vazio();
    }
  }
  private save(db: Db) {
    this.kv.setItem(DB_KEY, JSON.stringify(db));
  }

  /** Identidade local (protótipo: sem OAuth). Cria na primeira chamada. */
  me(fallbackName = "Me"): TeamUser {
    const db = this.load();
    const id = this.kv.getItem(ME_KEY);
    const found = db.users.find((u) => u.id === id);
    if (found) return found;
    return this.newUser(fallbackName);
  }
  users(): TeamUser[] {
    return this.load().users;
  }
  newUser(name: string): TeamUser {
    const db = this.load();
    const u = { id: uid("u"), name };
    db.users.push(u);
    this.save(db);
    this.kv.setItem(ME_KEY, u.id);
    return u;
  }
  switchUser(id: string) {
    if (!this.load().users.some((u) => u.id === id)) throw new TeamsError("not-found");
    this.kv.setItem(ME_KEY, id);
  }

  teamOf(userId: string): { team: Team; role: TeamRole } | null {
    const db = this.load();
    const m = db.members.find((x) => x.userId === userId);
    const team = m && db.teams.find((t) => t.id === m.teamId);
    return m && team ? { team, role: m.role } : null;
  }
  members(teamId: string): Array<TeamUser & { role: TeamRole }> {
    const db = this.load();
    return db.members
      .filter((m) => m.teamId === teamId)
      .flatMap((m) => {
        const u = db.users.find((x) => x.id === m.userId);
        return u ? [{ ...u, role: m.role }] : [];
      });
  }

  createTeam(user: TeamUser, name: string): Team {
    const db = this.load();
    if (db.members.some((m) => m.userId === user.id)) throw new TeamsError("already-member");
    const team = { id: uid("t"), name: name.trim() || "Time" };
    db.teams.push(team);
    db.members.push({ teamId: team.id, userId: user.id, role: "owner" });
    this.save(db);
    return team;
  }

  private requireAdmin(db: Db, teamId: string, userId: string) {
    const m = db.members.find((x) => x.teamId === teamId && x.userId === userId);
    if (!m || m.role === "member") throw new TeamsError("forbidden");
  }

  createInvite(user: TeamUser, teamId: string, opts: { ttlMs?: number; maxUses?: number } = {}): Invite {
    const db = this.load();
    this.requireAdmin(db, teamId, user.id);
    const team = db.teams.find((t) => t.id === teamId);
    if (!team) throw new TeamsError("not-found");
    const inv: Invite = {
      code: makeInviteCode(team.name),
      teamId,
      createdBy: user.id,
      expiresAt: this.now() + (opts.ttlMs ?? SETE_DIAS_MS),
      maxUses: opts.maxUses ?? 5,
      uses: 0,
      revoked: false,
    };
    db.invites.push(inv);
    this.save(db);
    return inv;
  }
  invites(user: TeamUser, teamId: string): Invite[] {
    const db = this.load();
    this.requireAdmin(db, teamId, user.id);
    return db.invites.filter((i) => i.teamId === teamId);
  }
  revokeInvite(user: TeamUser, code: string) {
    const db = this.load();
    const inv = db.invites.find((i) => i.code === code);
    if (!inv) throw new TeamsError("not-found");
    this.requireAdmin(db, inv.teamId, user.id);
    inv.revoked = true;
    this.save(db);
  }

  /** Aceita um convite. Código desconhecido e convite inválido têm erros distintos. */
  acceptInvite(user: TeamUser, code: string): Team {
    const db = this.load();
    const inv = db.invites.find((i) => i.code === code);
    if (!inv) throw new TeamsError("not-found");
    if (db.members.some((m) => m.userId === user.id)) throw new TeamsError("already-member");
    const problem = inviteProblem(inv, this.now());
    if (problem) throw new TeamsError(problem);
    const team = db.teams.find((t) => t.id === inv.teamId);
    if (!team) throw new TeamsError("not-found");
    inv.uses += 1;
    db.members.push({ teamId: team.id, userId: user.id, role: "member" });
    this.save(db);
    return team;
  }

  leaveTeam(user: TeamUser) {
    const db = this.load();
    db.members = db.members.filter((m) => m.userId !== user.id);
    this.save(db);
  }

  sharedProfiles(teamId: string): SharedProfile[] {
    return this.load()
      .profiles.filter((p) => p.teamId === teamId)
      .map(({ teamId: _t, ...p }) => p);
  }
  /** Só admin/owner compartilha. Recebe o perfil JÁ sem segredo (`toSharedProfile`). */
  shareProfile(user: TeamUser, teamId: string, profile: SharedProfile) {
    const db = this.load();
    this.requireAdmin(db, teamId, user.id);
    db.profiles = db.profiles.filter((p) => !(p.teamId === teamId && p.id === profile.id));
    db.profiles.push({ ...profile, teamId });
    this.save(db);
  }

  sharedGates(teamId: string): SharedGate[] {
    return this.load()
      .gates.filter((g) => g.teamId === teamId)
      .map(({ teamId: _t, ...g }) => g);
  }
  /** Só admin/owner compartilha. Recebe o Gate JÁ sem segredo (`toSharedGate`). */
  shareGate(user: TeamUser, teamId: string, gate: SharedGate) {
    const db = this.load();
    this.requireAdmin(db, teamId, user.id);
    db.gates = db.gates.filter((g) => !(g.teamId === teamId && g.id === gate.id));
    db.gates.push({ ...gate, teamId });
    this.save(db);
  }
  setGatePolicy(user: TeamUser, teamId: string, gateId: string, policy: AgentPolicy) {
    const db = this.load();
    this.requireAdmin(db, teamId, user.id);
    const g = db.gates.find((x) => x.teamId === teamId && x.id === gateId);
    if (!g) throw new TeamsError("not-found");
    g.policy = { ...POLITICA_PADRAO, ...policy };
    this.save(db);
  }
}
