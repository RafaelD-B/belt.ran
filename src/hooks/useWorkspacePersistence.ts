import { useEffect, useRef } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { keychainGet, keychainSet, readAppStore, writeAppStore } from "../api";
import { GATES_STORE } from "../gates";
import { notifyGatesChanged } from "./useGates";
import { migrateLegacyAgentAccess } from "../gatesmigrate";
import {
  restoreWorkspace,
  workspacePayload,
  migrateWorkspaces,
  currentWorkspace,
  saveIntoCurrent,
  type Workspace,
} from "../workspace";
import type { ConnectionProfile, QueryTab, TabGroup } from "../types";

// Lógica pura (serialização/restauração) mora em ../workspace, testada lá.
export { buildRestoredTab } from "../workspace";
export type { SavedTab } from "../workspace";

export const PROFILES_KEY = "beltran.profiles";
export const WORKSPACE_KEY = "beltran.workspace";
/** Arquivos duráveis (diretório de config do app) — conexões e abas sobrevivem
 *  a reinstalar o programa, diferente do localStorage do webview. */
const PROFILES_STORE = "profiles.json";
const WORKSPACE_STORE = "workspace.json";

interface Args {
  profiles: ConnectionProfile[];
  setProfiles: Dispatch<SetStateAction<ConnectionProfile[]>>;
  passwordsRef: MutableRefObject<Map<string, string>>;
  tabs: QueryTab[];
  setTabs: Dispatch<SetStateAction<QueryTab[]>>;
  activeTabId: string | null;
  setActiveTabId: Dispatch<SetStateAction<string | null>>;
  groups: TabGroup[];
  setGroups: Dispatch<SetStateAction<TabGroup[]>>;
  workspaces: Workspace[];
  currentWorkspaceId: string;
  setWorkspaces: Dispatch<SetStateAction<Workspace[]>>;
  setCurrentWorkspaceId: Dispatch<SetStateAction<string>>;
}

/**
 * Persiste perfis (sem senha) e o workspace (abas/grupos) — no localStorage E
 * num arquivo durável que sobrevive a reinstalar o app. Migra senhas antigas do
 * localStorage para o Keychain uma única vez.
 */
export function useWorkspacePersistence({
  profiles,
  setProfiles,
  passwordsRef,
  tabs,
  setTabs,
  activeTabId,
  setActiveTabId,
  groups,
  setGroups,
  workspaces,
  currentWorkspaceId,
  setWorkspaces,
  setCurrentWorkspaceId,
}: Args) {
  // Só grava os arquivos duráveis depois de tê-los LIDO no boot — senão o
  // localStorage vazio (pós-reinstalação) apagaria o que está no arquivo.
  const durableLoaded = useRef(false);

  // ---- Salvamento (localStorage + arquivo durável, quando liberado) ----
  useEffect(() => {
    const clean = JSON.stringify(profiles.map((p) => ({ ...p, password: "" })));
    localStorage.setItem(PROFILES_KEY, clean);
    if (durableLoaded.current) {
      void writeAppStore(PROFILES_STORE, clean).catch((e) =>
        console.warn("beltran: saving the connections store failed —", e),
      );
    }
  }, [profiles]);

  useEffect(() => {
    // Salva a COLEÇÃO v2 com as abas vivas do atual serializadas no seu workspace.
    const file = saveIntoCurrent(
      { version: 2, workspaces, currentId: currentWorkspaceId },
      workspacePayload(tabs, activeTabId, groups),
    );
    const payload = JSON.stringify(file);
    localStorage.setItem(WORKSPACE_KEY, payload);
    if (durableLoaded.current) {
      void writeAppStore(WORKSPACE_STORE, payload).catch((e) =>
        console.warn("beltran: saving the workspace failed —", e),
      );
    }
  }, [tabs, activeTabId, groups, workspaces, currentWorkspaceId]);

  // ---- Boot: arquivo durável é a fonte de verdade (recupera pós-reinstalação) ----
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        // 1) Conexões.
        const rawP = await readAppStore(PROFILES_STORE);
        if (cancelled) return;
        const fromFileP: ConnectionProfile[] = rawP ? JSON.parse(rawP) : [];
        let effectiveProfiles = profiles;
        if (Array.isArray(fromFileP) && fromFileP.length > 0) {
          effectiveProfiles = fromFileP.map((p) => ({ ...p, password: "" }));
          setProfiles(effectiveProfiles);
        } else if (profiles.length > 0) {
          await writeAppStore(
            PROFILES_STORE,
            JSON.stringify(profiles.map((p) => ({ ...p, password: "" }))),
          );
        }

        // 1b) Migração única: «Acesso para agentes» (campos agent* do perfil) → Gates.
        //     Só mexe nos perfis se o gates.json foi gravado; falha = tenta na próxima abertura.
        try {
          const m = await migrateLegacyAgentAccess(effectiveProfiles, {
            readGates: () => readAppStore(GATES_STORE),
            writeGates: async (raw) => {
              await writeAppStore(GATES_STORE, raw);
              notifyGatesChanged();
            },
            copySecret: async (from, to) => {
              const pw = await keychainGet(from);
              if (pw) await keychainSet(to, pw);
            },
          });
          if (m && !cancelled) {
            effectiveProfiles = m.profiles;
            await writeAppStore(PROFILES_STORE, JSON.stringify(m.profiles.map((p) => ({ ...p, password: "" }))));
            setProfiles(m.profiles);
          }
        } catch (e) {
          console.warn("beltran: migrating agent access to gates failed —", e);
        }

        // 2) Workspace. Só restaura do arquivo quando as abas atuais estão
        //    vazias (localStorage foi limpo); senão migra o atual para o arquivo.
        const rawW = await readAppStore(WORKSPACE_STORE);
        if (cancelled) return;
        const file = migrateWorkspaces(rawW ? JSON.parse(rawW) : null);
        const cur = currentWorkspace(file);
        if (tabs.length === 0) {
          // localStorage vazio (pós-reinstalação): o arquivo durável manda.
          setWorkspaces(file.workspaces);
          setCurrentWorkspaceId(file.currentId);
          const res = restoreWorkspace(cur, new Set(effectiveProfiles.map((p) => p.id)));
          if (res) {
            setTabs(res.tabs);
            setGroups(res.groups);
            setActiveTabId(res.activeTabId);
          }
        } else if (tabs.length > 0 && !cur.tabs?.length) {
          // Havia abas no localStorage mas o arquivo durável está vazio: migra.
          await writeAppStore(
            WORKSPACE_STORE,
            JSON.stringify(
              saveIntoCurrent(
                { version: 2, workspaces, currentId: currentWorkspaceId },
                workspacePayload(tabs, activeTabId, groups),
              ),
            ),
          );
        }
      } catch (e) {
        // Sem Tauri (dev web) ou store indisponível: segue só com localStorage.
        console.warn("beltran: durable store unavailable —", e);
      } finally {
        durableLoaded.current = true;
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Migração: perfis antigos guardavam a senha em localStorage — move para o
  // Keychain uma única vez e apaga do disco.
  useEffect(() => {
    for (const p of profiles) {
      if (p.password) {
        passwordsRef.current.set(p.id, p.password);
        void keychainSet(p.id, p.password).catch((e) =>
          console.warn("beltran: password migration failed —", e),
        );
      }
    }
    if (profiles.some((p) => p.password)) {
      setProfiles((prev) => prev.map((p) => ({ ...p, password: "" })));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
