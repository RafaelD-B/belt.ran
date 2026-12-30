import { useCallback, useMemo, useState } from "react";
import { FakeTeamsBackend, TeamsError, type Team } from "../teamsapi";
import {
  inviteLink,
  parseInvite,
  toSharedGate,
  toSharedProfile,
  type AgentPolicy,
  type Invite,
  type SharedGate,
  type SharedProfile,
  type TeamRole,
  type TeamUser,
} from "../teams";
import type { Gate } from "../gates";
import type { ConnectionProfile } from "../types";
import type { MessageKey } from "../locales/en";
import { t } from "../i18n";

export interface TeamState {
  me: TeamUser;
  users: TeamUser[];
  team: Team | null;
  role: TeamRole | null;
  members: Array<TeamUser & { role: TeamRole }>;
  invites: Invite[];
  shared: SharedProfile[];
  sharedGates: SharedGate[];
}

/** Mensagem (chave i18n) para um erro do backend de Teams. */
export function teamsErrorKey(e: unknown): MessageKey {
  const code = e instanceof TeamsError ? e.code : "";
  switch (code) {
    case "expired": return "teams.err.expired";
    case "revoked": return "teams.err.revoked";
    case "exhausted": return "teams.err.exhausted";
    case "already-member": return "teams.err.alreadyMember";
    case "forbidden": return "teams.err.forbidden";
    default: return "teams.err.notFound";
  }
}

/** Estado e ações do Teams. Protótipo: o «backend» é `FakeTeamsBackend` (localStorage). */
export function useTeam(backend?: FakeTeamsBackend) {
  const api = useMemo(() => backend ?? new FakeTeamsBackend(localStorage), [backend]);
  const read = useCallback((): TeamState => {
    const me = api.me(t("teams.me"));
    const membership = api.teamOf(me.id);
    const admin = membership && membership.role !== "member";
    return {
      me,
      users: api.users(),
      team: membership?.team ?? null,
      role: membership?.role ?? null,
      members: membership ? api.members(membership.team.id) : [],
      invites: membership && admin ? api.invites(me, membership.team.id) : [],
      shared: membership ? api.sharedProfiles(membership.team.id) : [],
      sharedGates: membership ? api.sharedGates(membership.team.id) : [],
    };
  }, [api]);
  const [state, setState] = useState<TeamState>(read);
  const [error, setError] = useState<MessageKey | null>(null);

  /** Executa uma ação, recarrega o estado e guarda o erro (se houver). */
  const run = useCallback(
    <T,>(fn: () => T): T | undefined => {
      try {
        const out = fn();
        setError(null);
        setState(read());
        return out;
      } catch (e) {
        setError(teamsErrorKey(e));
        setState(read());
        return undefined;
      }
    },
    [read],
  );

  return {
    state,
    error,
    clearError: () => setError(null),
    createTeam: (name: string) => run(() => api.createTeam(state.me, name)),
    join: (input: string) => {
      const code = parseInvite(input);
      if (!code) {
        setError("teams.err.invalidCode");
        return undefined;
      }
      return run(() => api.acceptInvite(state.me, code));
    },
    leave: () => run(() => api.leaveTeam(state.me)),
    newInvite: () => (state.team ? run(() => api.createInvite(state.me, state.team!.id)) : undefined),
    revokeInvite: (code: string) => run(() => api.revokeInvite(state.me, code)),
    shareProfile: (p: ConnectionProfile) =>
      state.team ? run(() => api.shareProfile(state.me, state.team!.id, toSharedProfile(p))) : undefined,
    shareGate: (g: Gate, policy?: AgentPolicy) =>
      state.team ? run(() => api.shareGate(state.me, state.team!.id, toSharedGate(g, policy))) : undefined,
    setGatePolicy: (gateId: string, policy: AgentPolicy) =>
      state.team ? run(() => api.setGatePolicy(state.me, state.team!.id, gateId, policy)) : undefined,
    // Protótipo: simula outras pessoas no mesmo navegador.
    newUser: (name: string) => run(() => api.newUser(name)),
    switchUser: (id: string) => run(() => api.switchUser(id)),
    linkFor: inviteLink,
  };
}
