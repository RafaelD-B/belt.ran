import { useEffect, useState } from "react";
import { keychainSet } from "../api";
import { teamsEnabled } from "../features";
import { useGates } from "../hooks/useGates";
import type { Gate } from "../gates";
import type { ConnectionProfile } from "../types";
import type { PaletteAction } from "./CommandPalette";
import { TeamModal } from "./TeamModal";
import { t } from "../i18n";

/** Evento global que abre o modal de Time (a paleta dispara; o App não precisa saber). */
export const TEAMS_OPEN_EVENT = "beltran:teams-open";

/** Ação da paleta de comandos; vazia com o Teams desligado (app idêntico ao Free). */
export function teamsPaletteActions(): PaletteAction[] {
  if (!teamsEnabled()) return [];
  return [
    {
      id: "teams",
      label: t("teams.palette"),
      category: "app" as const,
      keywords: "team time equipo convite invite join entrar compartilhar share",
      run: () => window.dispatchEvent(new Event(TEAMS_OPEN_EVENT)),
    },
  ];
}

interface Props {
  profiles: ConnectionProfile[];
  setProfiles: (fn: (prev: ConnectionProfile[]) => ConnectionProfile[]) => void;
  passwordsRef: React.MutableRefObject<Map<string, string>>;
}

/** Dono do estado aberto/fechado do modal de Time; montado dentro de `AppModals`. */
export function TeamsHost({ profiles, setProfiles, passwordsRef }: Props) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!teamsEnabled()) return;
    const on = () => setOpen(true);
    window.addEventListener(TEAMS_OPEN_EVENT, on);
    return () => window.removeEventListener(TEAMS_OPEN_EVENT, on);
  }, []);
  if (!open) return null;
  return (
    <TeamModalWithGates
      profiles={profiles}
      onClose={() => setOpen(false)}
      onAddProfile={(p) => {
        // Mesmo caminho do ConnectionModal: senha só no Keychain, nunca no perfil guardado.
        if (p.password) {
          passwordsRef.current.set(p.id, p.password);
          void keychainSet(p.id, p.password).catch((e) => console.warn("beltran: background operation failed —", e));
        }
        setProfiles((prev) => [...prev, { ...p, password: "" }]);
      }}
    />
  );
}

/** Só montado com o modal aberto: o app com o Teams fechado não lê `gates.json` à toa. */
function TeamModalWithGates(props: Omit<React.ComponentProps<typeof TeamModal>, "gates" | "onAddGate" | "onUpdateGate">) {
  const { gates, save } = useGates();
  return (
    <TeamModal
      {...props}
      gates={gates}
      onAddGate={(g: Gate, pw: string) => save(g, pw)}
      onUpdateGate={(g: Gate) => save(g)}
    />
  );
}
