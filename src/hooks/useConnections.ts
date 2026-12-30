import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { closeSession, createSession, keychainGet, streamStop } from "../api";
import { completionCatalogFor, onCatalogChange, prefetchCompletionCatalog } from "../catalog";
import type { ConnectionProfile, DriverKind, QueryTab } from "../types";
import { t } from "../i18n";
import { isLinux, isWindows } from "../platform";

interface Args {
  setTabs: Dispatch<SetStateAction<QueryTab[]>>;
  /** Chamado quando o catálogo de autocomplete termina de carregar. */
  onCatalogReady: () => void;
}

/**
 * Gerência de conexão/sessão do explorador: resolução de senha (Keychain),
 * ciclo de vida das sessões de metadados e o prefetch do catálogo de
 * autocomplete. As sessões das ABAS ficam no App (cada aba tem a sua).
 */
export function useConnections({ setTabs, onCatalogReady }: Args) {
  const [explorerSessions, setExplorerSessions] = useState<Record<string, string>>({});
  // Espelho síncrono do estado para checar "já conectado?" sem esperar o React.
  const explorerSessionsRef = useRef(explorerSessions);
  explorerSessionsRef.current = explorerSessions;
  // Qualquer mudança no catálogo (carga, DDL, «Atualizar») revalida os editores.
  useEffect(() => onCatalogChange(onCatalogReady), [onCatalogReady]);
  const passwordsRef = useRef(new Map<string, string>());
  const lastProfileIdRef = useRef<string | null>(null);

  /** Preenche a senha a partir do cache em memória ou do Keychain. */
  const resolveProfile = useCallback(
    async (profile: ConnectionProfile): Promise<ConnectionProfile> => {
      if (profile.password) return profile;
      // Perfil derivado por banco (id "real::banco") busca a senha pelo id REAL.
      const realId = profile.id.includes("::") ? profile.id.split("::")[0] : profile.id;
      let password = passwordsRef.current.get(realId);
      if (password === undefined) {
        // Só cacheia no SUCESSO. Se o usuário NEGA o acesso ao Keychain, o get
        // falha — não cacheamos (senão a senha vazia ficava presa e toda tentativa
        // conectava sem senha → "db error") e sinalizamos claro; a próxima
        // tentativa volta a pedir o acesso.
        try {
          password = await keychainGet(realId);
        } catch {
          throw new Error(
            t(isLinux() ? "conn.keychainUnavailableLinux" : isWindows() ? "conn.keychainUnavailableWindows" : "conn.keychainDenied"),
          );
        }
        passwordsRef.current.set(realId, password);
      }
      return { ...profile, password };
    },
    [],
  );

  /**
   * Popula o catálogo de autocomplete e revalida os editores. `force` sempre
   * refaz; caso contrário só quando ainda não há catálogo em cache.
   */
  const ensureCatalog = useCallback(
    (sessionId: string, driver: DriverKind, profileId: string, force = false) => {
      if (!force && completionCatalogFor(profileId)) return;
      void prefetchCompletionCatalog(sessionId, driver, profileId, force).catch((e) =>
        console.warn("beltran: catalog prefetch failed —", e),
      );
    },
    [],
  );

  /** Conecta a sessão de metadados do explorador e dispara o prefetch. */
  const connectExplorer = useCallback(
    async (profile: ConnectionProfile) => {
      lastProfileIdRef.current = profile.id;
      const sessionId = await createSession(await resolveProfile(profile));
      setExplorerSessions((prev) => {
        // Já havia uma sessão do explorer p/ este perfil? Fecha antes de trocar,
        // senão a conexão anterior vaza (reconectar/conectar 2x deixava pendurada).
        const old = prev[profile.id];
        if (old && old !== sessionId) void closeSession(old);
        return { ...prev, [profile.id]: sessionId };
      });
      ensureCatalog(sessionId, profile.driver, profile.id, true);
      // Retorna o id: quem conectou não pode depender do estado (ainda não
      // propagado) para usar a sessão no mesmo clique.
      return sessionId;
    },
    [resolveProfile, ensureCatalog],
  );

  /**
   * Acende a conexão do explorador quando uma ABA conecta: se ainda não houver
   * sessão de metadados para o perfil, abre uma (dedicada, ciclo de vida próprio)
   * e a marca como ativa. NÃO força o catálogo — se a aba já populou, reaproveita.
   * Assim "conectar a aba" também deixa a conexão à esquerda ativa.
   */
  const syncExplorerForTab = useCallback(
    async (profile: ConnectionProfile) => {
      const existing = explorerSessionsRef.current[profile.id];
      if (existing) {
        // Já conectado: só garante o catálogo (no-op se já há cache ou carga rodando).
        ensureCatalog(existing, profile.driver, profile.id);
        return;
      }
      try {
        const sessionId = await createSession(await resolveProfile(profile));
        let raced = false;
        setExplorerSessions((prev) => {
          if (prev[profile.id]) {
            raced = true; // outra chamada conectou primeiro — não vaza a nova
            return prev;
          }
          return { ...prev, [profile.id]: sessionId };
        });
        if (raced) {
          void closeSession(sessionId);
          return;
        }
        ensureCatalog(sessionId, profile.driver, profile.id);
      } catch (e) {
        // Falha silenciosa: a aba já mostra o próprio erro de conexão.
        console.warn("beltran: sync do explorador falhou —", e);
      }
    },
    [resolveProfile, ensureCatalog],
  );

  /** Desconecta o perfil: sessão do explorador + sessões das abas (SQL fica). */
  const disconnectProfile = useCallback(
    (profileId: string) => {
      setExplorerSessions((prev) => {
        const next = { ...prev };
        // Fecha a sessão do perfil E as sessões derivadas por banco (id
        // "perfil::banco"), senão o browsing de bancos vazaria conexões.
        for (const [key, sessionId] of Object.entries(prev)) {
          if (key === profileId || key.startsWith(`${profileId}::`)) {
            if (sessionId) void closeSession(sessionId);
            delete next[key];
          }
        }
        return next;
      });
      setTabs((prev) =>
        prev.map((t) => {
          if (t.profileId !== profileId) return t;
          if (t.sessionId) void closeSession(t.sessionId);
          if (t.stream) void streamStop(t.stream.id);
          return { ...t, sessionId: null, stream: null, executing: false, txnActive: false };
        }),
      );
    },
    [setTabs],
  );

  return {
    explorerSessions,
    setExplorerSessions,
    passwordsRef,
    lastProfileIdRef,
    resolveProfile,
    ensureCatalog,
    connectExplorer,
    syncExplorerForTab,
    disconnectProfile,
  };
}
