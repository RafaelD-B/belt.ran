import { beforeAll, afterAll, describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { ObjectExplorer } from "./ObjectExplorer";
import type { ConnectionProfile } from "../types";
import { setLang } from "../i18n";

// Seletores e frases conferidos em pt-BR (ex.: button[title="Conectar"]).
beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));

afterEach(cleanup);

const profile = (id: string, name: string): ConnectionProfile => ({
  id,
  name,
  driver: "postgres",
  host: "localhost",
  port: 5432,
  user: "u",
  password: "",
  database: "loja",
  tls: "disable",
});

const noop = () => {};
const baseProps = (
  over: Partial<Parameters<typeof ObjectExplorer>[0]>,
): Parameters<typeof ObjectExplorer>[0] => ({
  profiles: [profile("p1", "Alpha")],
  explorerSessions: {},
  onConnect: vi.fn().mockResolvedValue(undefined),
  onNewTab: noop,
  onNewQueryForDb: noop,
  onOpenTable: noop,
  onOpenDefinition: noop,
  onOpenMonitor: noop,
  onOpenCount: noop,
  onOpenSqlTab: noop,
  onManagePerms: noop,
  onBackup: noop,
  onImportCsv: noop,
  onErDiagram: noop,
  onDesignTable: noop,
  onAlterTable: noop,
  onGenerateData: noop,
  onDataDiff: noop,
  onOpenSqlFile: noop,
  onDisconnect: noop,
  onEditProfile: noop,
  onSetColor: noop,
  onSetFolder: noop,
  onNewFolder: noop,
  connFolders: [],
  onCreateFolder: noop,
  onRenameFolder: noop,
  onDeleteFolder: noop,
  onNewSubfolder: noop,
  onMoveFolder: noop,
  onAddProfile: noop,
  onBrowseCatalog: noop,
  onProfileColumn: noop,
  onDeleteProfile: noop,
  showMenu: noop,
  ...over,
});

describe("ObjectExplorer — falha de conexão abre o box", () => {
  it("conectar pelo explorer que falha chama onConnError com o cru do servidor", async () => {
    const raw = 'no pg_hba.conf entry for host "1.2.3.4", user "app", database "loja"';
    const onConnect = vi.fn().mockRejectedValue(new Error(raw));
    const onConnError = vi.fn();
    const { container } = render(
      <ObjectExplorer {...baseProps({ onConnect, onConnError })} />,
    );
    const connectBtn = container.querySelector<HTMLButtonElement>('button[title="Conectar"]')!;
    fireEvent.click(connectBtn);
    await waitFor(() => expect(onConnError).toHaveBeenCalled());
    expect(String(onConnError.mock.calls[0][0])).toContain("no pg_hba.conf entry for host");
  });
});
