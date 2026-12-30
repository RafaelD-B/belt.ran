import { useEffect, useRef } from "react";
import { closeSession } from "../api";
import { loadTopology, sessionDeps, topoErrorText } from "../topoload";
import { errorSnapshot, snapshotOf } from "../hawatch";
import { getHaState, haOpenSession, recordSnapshot, setChecking, subscribeHa } from "../hastore";
import { TOPOLOGY, type Notice } from "../topology";
import type { ConnectionProfile } from "../types";

/** Intervalo entre checagens de cada cluster vigiado. */
export const WATCH_SECS = 30;
/** Backups mudam devagar e a consulta ao msdb pode pesar: a cada 5 min basta. */
const BACKUP_EVERY_MS = 5 * 60 * 1000;

/**
 * Vigia em segundo plano (modo DBA, licenciado): cada cluster vigiado ganha uma conexão
 * própria (não disputa a das abas) e é checado a cada 30 s, com a aba fechada ou não.
 * Mudanças viram eventos e notificações do sistema (hastore → hawatch).
 */
export function useHaWatcher(profiles: ConnectionProfile[], active: boolean) {
  const sessions = useRef(new Map<string, string>());
  const busy = useRef(new Set<string>());
  const backups = useRef(new Map<string, { at: number; notices: Notice[] }>());
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;

  useEffect(() => {
    const drop = (id: string) => {
      const sid = sessions.current.get(id);
      sessions.current.delete(id);
      if (sid) void closeSession(sid).catch(() => {});
    };
    if (!active) {
      for (const id of [...sessions.current.keys()]) drop(id);
      return;
    }

    let stopped = false;
    const check = async (profile: ConnectionProfile) => {
      if (busy.current.has(profile.id)) return;
      busy.current.add(profile.id);
      setChecking(profile.id, true);
      const at = Date.now();
      try {
        let sid = sessions.current.get(profile.id);
        if (!sid) {
          sid = await haOpenSession(profile);
          if (stopped || !getHaState().config.watched.includes(profile.id)) {
            void closeSession(sid).catch(() => {});
            return;
          }
          sessions.current.set(profile.id, sid);
        }
        const cached = backups.current.get(profile.id);
        const backupsDue = !cached || at - cached.at > BACKUP_EVERY_MS;
        const topo = await loadTopology(profile, sessionDeps(sid, backupsDue));
        if (backupsDue) {
          backups.current.set(profile.id, { at, notices: topo.notices.filter((n) => n.source === "backup") });
        } else {
          topo.notices.push(...cached.notices);
        }
        if (!stopped) recordSnapshot(profile, snapshotOf(topo, at), { events: true });
      } catch (e) {
        // Conexão perdida/recusada: fecha e reabre na próxima rodada.
        drop(profile.id);
        if (!stopped) recordSnapshot(profile, errorSnapshot(topoErrorText(e), at), { events: true });
      } finally {
        busy.current.delete(profile.id);
        if (getHaState().status[profile.id]?.checking) setChecking(profile.id, false);
      }
    };

    const tick = () => {
      const { config, loaded } = getHaState();
      if (!loaded) return;
      const watched = new Set(config.watched);
      for (const id of [...sessions.current.keys()]) if (!watched.has(id)) drop(id);
      for (const id of watched) {
        const p = profilesRef.current.find((x) => x.id === id);
        if (p && TOPOLOGY[p.driver]) void check(p);
      }
    };

    tick();
    const timer = setInterval(tick, WATCH_SECS * 1000);
    // Cluster recém-marcado para vigiar: checa na hora, sem esperar a próxima rodada.
    let watchedKey = getHaState().config.watched.join("|");
    const unsub = subscribeHa(() => {
      const key = getHaState().config.watched.join("|");
      if (key !== watchedKey) {
        watchedKey = key;
        tick();
      }
    });
    return () => {
      stopped = true;
      clearInterval(timer);
      unsub();
    };
  }, [active]);

  // Ao desmontar (fechar o app), libera as conexões do vigia.
  useEffect(
    () => () => {
      for (const sid of sessions.current.values()) void closeSession(sid).catch(() => {});
      sessions.current.clear();
    },
    [],
  );
}
