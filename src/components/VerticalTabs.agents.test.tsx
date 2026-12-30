import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { VerticalTabs } from "./VerticalTabs";
import { t } from "../i18n";
import type { ConnectionProfile, QueryTab } from "../types";

afterEach(cleanup);

const pg = { id: "pg", name: "Postgres-dev", driver: "postgres" } as ConnectionProfile;
const tab = (over: Partial<QueryTab>) => ({ id: "t", title: "T", profileId: "", kind: "query", ...over }) as QueryTab;

describe("VerticalTabs — aba de agentes", () => {
  it("não aparece sob nenhuma conexão: grupo próprio, sem o nome do perfil", () => {
    const fn = vi.fn();
    const { container } = render(
      <VerticalTabs
        tabs={[tab({ id: "a", kind: "agents", title: "Agentes" })]}
        groups={[]}
        profiles={[pg]}
        activeTabId="a"
        setActiveTabId={fn}
        patchTab={fn}
        closeTab={fn}
        duplicateTab={fn}
        togglePin={fn}
        closeOtherTabs={fn}
        closeAllTabs={fn}
        showMenu={fn}
        onNewTab={fn}
        onToggleOrientation={fn}
        aiOpen={false}
        setAiOpen={fn}
        width={220}
        collapsed={false}
        onToggleCollapsed={fn}
        dragTabId={null}
        dropIndex={null}
        onTabPointerDown={fn}
      />,
    );
    expect(container.querySelector(".vlink-name")?.textContent).toBe(t("tab.agents"));
    expect(container.textContent).not.toContain("Postgres-dev");
  });
});
