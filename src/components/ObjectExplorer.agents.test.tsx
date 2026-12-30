import { beforeAll, afterAll, describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";
import { ObjectExplorer } from "./ObjectExplorer";
import type { ConnectionProfile } from "../types";
import { setLang } from "../i18n";

beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));
afterEach(cleanup);

const profile: ConnectionProfile = {
  id: "p1",
  name: "Alpha",
  driver: "postgres",
  host: "localhost",
  port: 5432,
  user: "u",
  password: "",
  database: "loja",
  tls: "disable",
};

const noop = () => {};
const props = (over: Partial<Parameters<typeof ObjectExplorer>[0]>): Parameters<typeof ObjectExplorer>[0] =>
  ({
    profiles: [profile],
    explorerSessions: {},
    connFolders: [],
    showMenu: noop,
    onConnect: vi.fn().mockResolvedValue(undefined),
    onAddProfile: noop,
    onBrowseCatalog: noop,
    ...Object.fromEntries(
      [
        "onNewTab", "onNewQueryForDb", "onOpenTable", "onOpenDefinition", "onOpenMonitor", "onOpenCount",
        "onOpenSqlTab", "onManagePerms", "onBackup", "onImportCsv", "onErDiagram", "onDesignTable",
        "onAlterTable", "onGenerateData", "onDataDiff", "onOpenSqlFile", "onDisconnect", "onEditProfile",
        "onSetColor", "onSetFolder", "onNewFolder", "onCreateFolder", "onRenameFolder", "onDeleteFolder",
        "onNewSubfolder", "onMoveFolder", "onProfileColumn", "onDeleteProfile",
      ].map((k) => [k, noop]),
    ),
    ...over,
  }) as Parameters<typeof ObjectExplorer>[0];

describe("ObjectExplorer — botão «Atividade dos agentes» no cabeçalho", () => {
  it("abre a atividade de todas as conexões (sem filtrar por uma)", () => {
    const onOpenAgentActivity = vi.fn();
    const r = render(<ObjectExplorer {...props({ onOpenAgentActivity })} />);
    fireEvent.click(r.getByRole("button", { name: "Atividade dos agentes" }));
    expect(onOpenAgentActivity).toHaveBeenCalledTimes(1);
    expect(onOpenAgentActivity).toHaveBeenCalledWith(); // sem perfil: todas as conexões
  });

  it("sem o callback, o botão não aparece", () => {
    const r = render(<ObjectExplorer {...props({})} />);
    expect(r.queryByRole("button", { name: "Atividade dos agentes" })).toBeNull();
  });
});
