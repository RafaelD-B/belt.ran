import type { Dispatch, SetStateAction } from "react";
import { AgentApprovals } from "./AgentApprovals";
import { AgentLive } from "./AgentLive";
import { keychainSet } from "../api";
import { ENGINES } from "../engines";
import { currentSql } from "../savedqueries";
import type { SavedQuery } from "../savedqueries";
import type { CompareResult } from "../compare";
import type { DbUser } from "../catalog";
import type { ConnectionProfile, DriverKind, QueryTab } from "../types";
import type { PaletteAction } from "./CommandPalette";
import type { MenuState, MenuItem } from "./ContextMenu";
import type { useQueryLibrary } from "../hooks/useQueryLibrary";
import { ContextMenu } from "./ContextMenu";
import { ObjectSearchModal } from "./ObjectSearchModal";
import { CommandPalette } from "./CommandPalette";
import { TabSwitcher } from "./TabSwitcher";
import { TableDesigner } from "./TableDesigner";
import { SnippetsModal } from "./SnippetsModal";
import { DataCompareModal } from "./DataCompareModal";
import { QueriesWindow } from "./QueriesWindow";
import type { QueriesTab } from "./QueriesWindow";
import type { HistoryEntry } from "../history";
import { SessionModal } from "./SessionModal";
import { DataDiffModal } from "./DataDiffModal";
import { SchemaDiffModal } from "./SchemaDiffModal";
import { UserPermsModal } from "./UserPermsModal";
import { ErDiagram } from "./ErDiagram";
import { ImportCsvModal } from "./ImportCsvModal";
import { BackupModal } from "./BackupModal";
import { ColumnProfileModal } from "./ColumnProfileModal";
import { McpRegistryModal } from "./McpRegistryModal";
import { ConnectionModal } from "./ConnectionModal";
import { TeamsHost, teamsPaletteActions } from "./TeamsHost";
import { t as tr } from "../i18n";

// Alvos dos modais (props em espera). Estruturalmente idênticos aos tipos inline
// dos `useState` no App — TS os aceita por tipagem estrutural, então o App não
// precisa mudar suas declarações.
export type NsTarget = { profile: ConnectionProfile; namespace: string };
export type CompareTarget = {
  result: CompareResult;
  leftName: string;
  rightName: string;
  keyColName: string;
};
export type DataDiffTarget = { profile: ConnectionProfile; namespace: string; table: string };
export type AlterTarget = {
  profile: ConnectionProfile;
  namespace: string;
  table: string;
  columns: Array<{ name: string; dataType: string; nullable: boolean }>;
};
export type PermsTarget = { profile: ConnectionProfile; user: DbUser; namespaces: string[] };
export type ColumnProfileTarget = {
  sessionId: string;
  driver: DriverKind;
  ns: string;
  table: string;
  column: string;
};

type LibraryApi = ReturnType<typeof useQueryLibrary>;

export interface AppModalsProps {
  // Dados / estado (leitura)
  menu: MenuState | null;
  profiles: ConnectionProfile[];
  paletteActions: PaletteAction[];
  tabs: QueryTab[];
  mru: string[];
  activeProfile: ConnectionProfile | null | undefined;
  activeTab: QueryTab | null | undefined;
  explorerSessions: Record<string, string>;
  nsByProfile: Record<string, string[]>;
  library: LibraryApi;
  editingProfile: ConnectionProfile | null;
  draftProfile: ConnectionProfile | null;
  // Abertura (booleanos)
  objSearchOpen: boolean;
  paletteOpen: boolean;
  switcherOpen: boolean;
  snippetsOpen: boolean;
  queriesTab: QueriesTab | null;
  history: HistoryEntry[];
  onOpenHistory: (h: HistoryEntry) => void;
  onExportHistory: () => void;
  onClearHistory: () => void;
  onPruneHistory: (days: number) => void;
  sessionModalOpen: boolean;
  diffOpen: boolean;
  showCatalog: boolean;
  showModal: boolean;
  // Alvos (props em espera)
  designTarget: NsTarget | null;
  compareTarget: CompareTarget | null;
  dataDiffTarget: DataDiffTarget | null;
  permsTarget: PermsTarget | null;
  alterTarget: AlterTarget | null;
  erTarget: NsTarget | null;
  importTarget: NsTarget | null;
  backupTarget: NsTarget | null;
  profileTarget: ColumnProfileTarget | null;
  // Setters (fechar / abrir)
  setMenu: Dispatch<SetStateAction<MenuState | null>>;
  setObjSearchOpen: Dispatch<SetStateAction<boolean>>;
  setPaletteOpen: Dispatch<SetStateAction<boolean>>;
  setSwitcherOpen: Dispatch<SetStateAction<boolean>>;
  setActiveTabId: (id: string) => void;
  setDesignTarget: Dispatch<SetStateAction<NsTarget | null>>;
  setSnippetsOpen: Dispatch<SetStateAction<boolean>>;
  setCompareTarget: Dispatch<SetStateAction<CompareTarget | null>>;
  setQueriesTab: Dispatch<SetStateAction<QueriesTab | null>>;
  setSessionModalOpen: Dispatch<SetStateAction<boolean>>;
  setDataDiffTarget: Dispatch<SetStateAction<DataDiffTarget | null>>;
  setDiffOpen: Dispatch<SetStateAction<boolean>>;
  setPermsTarget: Dispatch<SetStateAction<PermsTarget | null>>;
  setAlterTarget: Dispatch<SetStateAction<AlterTarget | null>>;
  setErTarget: Dispatch<SetStateAction<NsTarget | null>>;
  setImportTarget: Dispatch<SetStateAction<NsTarget | null>>;
  setBackupTarget: Dispatch<SetStateAction<NsTarget | null>>;
  setProfileTarget: Dispatch<SetStateAction<ColumnProfileTarget | null>>;
  setShowCatalog: Dispatch<SetStateAction<boolean>>;
  setShowModal: Dispatch<SetStateAction<boolean>>;
  setDraftProfile: Dispatch<SetStateAction<ConnectionProfile | null>>;
  setEditingProfile: Dispatch<SetStateAction<ConnectionProfile | null>>;
  setProfiles: Dispatch<SetStateAction<ConnectionProfile[]>>;
  // Callbacks
  openTable: (profile: ConnectionProfile, ns: string, table: string) => void | Promise<unknown>;
  newTab: (profile: ConnectionProfile, sql: string) => void | Promise<unknown>;
  openDoc: (profile: ConnectionProfile, q: SavedQuery) => void;
  showMenu: (e: React.MouseEvent, items: MenuItem[]) => void;
  askText: (
    title: string,
    initial: string,
    onConfirm: (value: string) => void,
    opts?: { placeholder?: string; confirmLabel?: string },
  ) => void;
  disconnectProfile: (id: string) => void;
  passwordsRef: React.MutableRefObject<Map<string, string>>;
}

/**
 * Parede de modais/overlays do app. Extraído de App.tsx (Shape A): puramente
 * apresentacional — todo o estado continua no App e chega por props. Não muda
 * comportamento; só isola ~190 linhas de fiação de modal do orquestrador.
 */
export function AppModals(p: AppModalsProps) {
  return (
    <>
      {/* Escritas do agente esperando aprovação (fila do beltran mcp). */}
      <AgentApprovals />
      {/* O que o agente está rodando agora, com Cancelar. */}
      <AgentLive />
      {/* Time (protótipo, atrás de flag): self-contained; o App não conhece. */}
      <TeamsHost profiles={p.profiles} setProfiles={p.setProfiles} passwordsRef={p.passwordsRef} />
      {p.menu && <ContextMenu menu={p.menu} onClose={() => p.setMenu(null)} />}
      {p.objSearchOpen && (
        <ObjectSearchModal
          profiles={p.profiles}
          onClose={() => p.setObjSearchOpen(false)}
          onPick={(hit) => {
            const realId = hit.id.includes("::") ? hit.id.slice(0, hit.id.indexOf("::")) : hit.id;
            const real = p.profiles.find((pr) => pr.id === realId);
            if (!real) return;
            if (hit.id.includes("::")) {
              const db = hit.id.slice(hit.id.indexOf("::") + 2);
              void p.openTable({ ...real, id: hit.id, database: db }, hit.ns, hit.table);
            } else {
              void p.openTable(real, hit.ns, hit.table);
            }
          }}
        />
      )}
      {p.paletteOpen && (
        <CommandPalette actions={[...p.paletteActions, ...teamsPaletteActions()]} onClose={() => p.setPaletteOpen(false)} />
      )}
      {p.switcherOpen && (
        <TabSwitcher
          tabs={p.tabs}
          mru={p.mru}
          connFor={(t) => p.profiles.find((pr) => pr.id === t.profileId)?.name ?? tr("toolbar.noConnection")}
          accentFor={(t) => {
            const pr = p.profiles.find((pp) => pp.id === t.profileId);
            return pr ? (pr.color ?? ENGINES[pr.driver].accent) : undefined;
          }}
          onPick={(id) => p.setActiveTabId(id)}
          onClose={() => p.setSwitcherOpen(false)}
        />
      )}
      {p.designTarget && (
        <TableDesigner
          profile={p.designTarget.profile}
          namespace={p.designTarget.namespace}
          onOpenSql={(sql) => void p.newTab(p.designTarget!.profile, `${sql}\n`)}
          onClose={() => p.setDesignTarget(null)}
        />
      )}
      {p.snippetsOpen && <SnippetsModal onClose={() => p.setSnippetsOpen(false)} />}
      {p.compareTarget && (
        <DataCompareModal
          result={p.compareTarget.result}
          leftName={p.compareTarget.leftName}
          rightName={p.compareTarget.rightName}
          keyColName={p.compareTarget.keyColName}
          onClose={() => p.setCompareTarget(null)}
        />
      )}
      {p.queriesTab && (
        <QueriesWindow
          tab={p.queriesTab}
          onTab={p.setQueriesTab}
          onClose={() => p.setQueriesTab(null)}
          library={p.library}
          history={p.history}
          profileIds={new Set(p.profiles.map((x) => x.id))}
          showMenu={p.showMenu}
          askText={p.askText}
          onOpenHistory={p.onOpenHistory}
          onExportHistory={p.onExportHistory}
          onClearHistory={p.onClearHistory}
          onPruneHistory={p.onPruneHistory}
          onSaveHistory={(h) =>
            p.askText(tr("library.saveTitle"), "", (name) => name.trim() && p.library.save(name, h.sql, p.profiles.find((x) => x.id === h.profileId)?.driver), {
              placeholder: tr("library.namePlaceholder"),
            })
          }
          onOpenQuery={(q) => {
            const pr = p.activeProfile ?? p.profiles[0];
            if (!pr) return;
            if (q.kind === "doc") p.openDoc(pr, q);
            else void p.newTab(pr, currentSql(q));
            p.setQueriesTab(null);
          }}
        />
      )}
      {p.sessionModalOpen && p.activeProfile && p.activeTab?.kind === "query" && p.activeTab.sessionId && (
        <SessionModal
          profile={p.activeProfile}
          sessionId={p.activeTab.sessionId}
          onClose={() => p.setSessionModalOpen(false)}
        />
      )}
      {p.dataDiffTarget && p.explorerSessions[p.dataDiffTarget.profile.id] && (
        <DataDiffModal
          profile={p.dataDiffTarget.profile}
          sessionId={p.explorerSessions[p.dataDiffTarget.profile.id]}
          namespace={p.dataDiffTarget.namespace}
          tableA={p.dataDiffTarget.table}
          onClose={() => p.setDataDiffTarget(null)}
        />
      )}
      {p.diffOpen && (
        <SchemaDiffModal
          profiles={p.profiles}
          explorerSessions={p.explorerSessions}
          namespacesByProfile={p.nsByProfile}
          onOpenSql={(pr, sql) => void p.newTab(pr, sql)}
          onClose={() => p.setDiffOpen(false)}
        />
      )}
      {p.permsTarget && (
        <UserPermsModal
          profile={p.permsTarget.profile}
          user={p.permsTarget.user}
          namespaces={p.permsTarget.namespaces}
          onOpenSql={(sql) => void p.newTab(p.permsTarget!.profile, sql)}
          onClose={() => p.setPermsTarget(null)}
        />
      )}
      {p.alterTarget && (
        <TableDesigner
          profile={p.alterTarget.profile}
          namespace={p.alterTarget.namespace}
          existing={{ table: p.alterTarget.table, columns: p.alterTarget.columns }}
          onOpenSql={(sql) => void p.newTab(p.alterTarget!.profile, `${sql}\n`)}
          onClose={() => p.setAlterTarget(null)}
        />
      )}
      {p.erTarget && p.explorerSessions[p.erTarget.profile.id] && (
        <ErDiagram
          profile={p.erTarget.profile}
          namespace={p.erTarget.namespace}
          sessionId={p.explorerSessions[p.erTarget.profile.id]}
          onOpenSql={(sql) => void p.newTab(p.erTarget!.profile, sql)}
          onClose={() => p.setErTarget(null)}
        />
      )}
      {p.importTarget && p.explorerSessions[p.importTarget.profile.id] && (
        <ImportCsvModal
          profile={p.importTarget.profile}
          namespace={p.importTarget.namespace}
          sessionId={p.explorerSessions[p.importTarget.profile.id]}
          onDone={(table) => {
            const { profile, namespace } = p.importTarget!;
            p.setImportTarget(null);
            void p.openTable(profile, namespace, table);
          }}
          onClose={() => p.setImportTarget(null)}
        />
      )}
      {p.backupTarget && p.explorerSessions[p.backupTarget.profile.id] && (
        <BackupModal
          profile={p.backupTarget.profile}
          namespace={p.backupTarget.namespace}
          sessionId={p.explorerSessions[p.backupTarget.profile.id]}
          onOpenTab={(sql) => void p.newTab(p.backupTarget!.profile, sql)}
          onClose={() => p.setBackupTarget(null)}
        />
      )}
      {p.profileTarget && (
        <ColumnProfileModal
          sessionId={p.profileTarget.sessionId}
          driver={p.profileTarget.driver}
          ns={p.profileTarget.ns}
          table={p.profileTarget.table}
          column={p.profileTarget.column}
          onClose={() => p.setProfileTarget(null)}
        />
      )}
      {p.showCatalog && (
        <McpRegistryModal
          onClose={() => p.setShowCatalog(false)}
          onPick={(draft) => {
            p.setDraftProfile(draft);
            p.setShowCatalog(false);
            p.setShowModal(true);
          }}
        />
      )}
      {p.showModal && (
        <ConnectionModal
          initial={p.editingProfile ?? p.draftProfile ?? undefined}
          onClose={() => {
            p.setShowModal(false);
            p.setEditingProfile(null);
            p.setDraftProfile(null);
          }}
          onSave={(profile) => {
            const isEdit = Boolean(p.editingProfile);
            // Em edição sem senha nova, preserva a que já está no Keychain.
            if (profile.password) {
              p.passwordsRef.current.set(profile.id, profile.password);
              void keychainSet(profile.id, profile.password).catch((e) => console.warn("beltran: background operation failed —", e));
            }
            const stored = { ...profile, password: "" };
            p.setProfiles((prev) =>
              isEdit
                ? prev.map((pr) => (pr.id === profile.id ? stored : pr))
                : [...prev, stored],
            );
            // Editar dados de conexão invalida a sessão atual: desconecta
            // para forçar reconexão com os novos parâmetros.
            if (isEdit) p.disconnectProfile(profile.id);
            p.setShowModal(false);
            p.setEditingProfile(null);
            p.setDraftProfile(null);
          }}
        />
      )}
    </>
  );
}
