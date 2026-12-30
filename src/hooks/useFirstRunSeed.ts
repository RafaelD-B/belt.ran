import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { writeAppStore } from "../api";
import { GATES_STORE, serializeGates } from "../gates";
import { notifyGatesChanged } from "./useGates";
import { demoGate, demoProfile, demoSql, markDemoSeeded, shouldSeedDemo } from "../demoseed";
import type { ConnectionProfile, QueryTab } from "../types";

interface Args {
  profiles: ConnectionProfile[];
  setProfiles: (p: ConnectionProfile[]) => void;
  newTab: (
    profile: ConnectionProfile | null,
    initialSql?: string,
    kind?: QueryTab["kind"],
  ) => Promise<string | undefined> | unknown;
}

/**
 * Primeira execução: semeia a conexão Demo e abre duas abas — a consulta pronta e, por cima, a
 * «Atividade dos agentes» com o guia de 3 passos (o agente é a primeira tela). A demo é um
 * SQLite em arquivo criado pelo backend, aberto ao agente e com escritas sob aprovação; se o
 * backend não conseguir criar o arquivo, cai no `:memory:` (sem acesso de agente).
 *
 * Idempotente: a flag é gravada ANTES do trabalho assíncrono (nem o StrictMode duplica) e impede
 * que a demo volte se o usuário a apagar. Só roda na montagem.
 */
export function useFirstRunSeed({ profiles, setProfiles, newTab }: Args) {
  useEffect(() => {
    if (!shouldSeedDemo(profiles, localStorage)) return;
    markDemoSeeded(localStorage);
    void (async () => {
      let dbPath: string | undefined;
      try {
        dbPath = await invoke<string>("ensure_demo_database");
      } catch (e) {
        console.warn("beltran: demo file database unavailable, falling back to :memory: —", e);
      }
      const demo = demoProfile(dbPath);
      setProfiles([demo]);
      // O agente enxerga o Gate da demo (não a conexão do dev). Primeira execução: sem Gates ainda.
      if (dbPath) {
        await writeAppStore(GATES_STORE, serializeGates([demoGate(dbPath)])).then(notifyGatesChanged, (e) =>
          console.warn("beltran: saving the demo gate failed —", e),
        );
      }
      await newTab(demo, demoSql(!!dbPath), "query");
      // Com o demo aberto ao agente, o guia vem por cima (última aba criada = ativa).
      if (dbPath) await newTab(null, "", "agents");
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
