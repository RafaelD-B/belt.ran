import { useCallback, useEffect, useRef, useState } from "react";
import { gatesIntegrity, gatesTrust, keychainDelete, keychainSet, readAppStore, writeAppStore } from "../api";
import { GATES_STORE, gateSecretKey, grantFor, isExpired, parseGates, serializeGates, type Gate } from "../gates";

/** Disparado depois de gravar: as outras instâncias do hook (sidebar, aba) relêem o arquivo. */
export const GATES_CHANGED_EVENT = "beltran:gates-changed";
/** Avisa as instâncias do hook que o `gates.json` mudou (quem grava fora do hook também chama). */
export const notifyGatesChanged = () => window.dispatchEvent(new Event(GATES_CHANGED_EVENT));

/**
 * Gates do agente (`gates.json`). Só grava depois de ter LIDO o arquivo (um erro
 * de leitura não pode virar «lista vazia» e apagar tudo) e nunca grava sozinho:
 * só a ação do usuário (salvar/excluir) escreve. A senha vai ao Keychain
 * (`gate:<id>`), jamais ao arquivo.
 */
export function useGates() {
  const [gates, setGates] = useState<Gate[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** O `gates.json` foi alterado fora do belt.ran: os agentes ficam bloqueados até o usuário confiar nele. */
  const [tampered, setTampered] = useState(false);
  const ref = useRef<Gate[]>([]);

  const apply = useCallback((next: Gate[]) => {
    ref.current = next;
    setGates(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      readAppStore(GATES_STORE)
        .then(async (raw) => {
          if (cancelled) return;
          apply(parseGates(raw));
          setLoaded(true);
          try {
            let state = await gatesIntegrity();
            // Primeira abertura depois de o selo existir: adota o arquivo atual.
            if (state === "legacy") {
              await gatesTrust();
              state = "valid";
            }
            if (!cancelled) setTampered(state === "tampered");
          } catch {
            /* sem o comando (QA no navegador) ou cofre indisponível: não bloqueia a tela */
          }
        })
        .catch((e) => {
          if (!cancelled) setError(String(e));
        });
    void load();
    window.addEventListener(GATES_CHANGED_EVENT, load);
    return () => {
      cancelled = true;
      window.removeEventListener(GATES_CHANGED_EVENT, load);
    };
  }, [apply]);

  const persist = useCallback(
    async (next: Gate[]) => {
      if (!loaded) throw new Error("gates not loaded");
      await writeAppStore(GATES_STORE, serializeGates(next));
      apply(next);
      notifyGatesChanged();
    },
    [loaded, apply],
  );

  /** Cria ou atualiza. `password` vazio = mantém a senha já guardada. */
  const save = useCallback(
    async (gate: Gate, password = "") => {
      if (password) await keychainSet(gateSecretKey(gate.id), password);
      const cur = ref.current;
      await persist(cur.some((g) => g.id === gate.id) ? cur.map((g) => (g.id === gate.id ? gate : g)) : [...cur, gate]);
    },
    [persist],
  );

  const remove = useCallback(
    async (id: string) => {
      await persist(ref.current.filter((g) => g.id !== id));
      try {
        await keychainDelete(gateSecretKey(id));
      } catch {
        /* sem senha guardada: nada a apagar */
      }
    },
    [persist],
  );

  /** Liga/desliga um Gate (desligado: o agente deixa de enxergá-lo; a config fica). */
  const setEnabled = useCallback(
    (id: string, enabled: boolean) =>
      persist(
        ref.current.map((g) => {
          if (g.id !== id) return g;
          // Ligar um Gate com prazo vencido o liga de verdade: o prazo antigo cai.
          if (enabled) return { ...g, enabled: undefined, expiresAt: isExpired(g, Date.now()) ? undefined : g.expiresAt };
          return { ...g, enabled: false };
        }),
      ),
    [persist],
  );

  /** «Dar acesso por…»: liga o Gate e define o fim do acesso. */
  const grant = useCallback(
    (id: string, ms: number) => persist(ref.current.map((g) => (g.id === id ? grantFor(g, ms, Date.now()) : g))),
    [persist],
  );

  /** O usuário revisou a lista e confia no arquivo como está. */
  const trust = useCallback(async () => {
    await gatesTrust();
    setTampered(false);
    notifyGatesChanged();
  }, []);

  /** Substitui a lista inteira (botão vermelho: tudo desligado numa gravação só). */
  const replaceAll = useCallback((next: Gate[]) => persist(next), [persist]);

  return { gates, loaded, error, tampered, trust, save, remove, setEnabled, grant, replaceAll };
}
