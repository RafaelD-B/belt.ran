import { beforeAll, afterAll, describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { ConnectionModal } from "./ConnectionModal";
import { setLang } from "../i18n";

beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));
afterEach(cleanup);

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../api", () => ({ testConnection: vi.fn(), agentMcpCommand: vi.fn().mockResolvedValue("") }));

const names = (root: Element) => [...root.querySelectorAll(".driver-card")].map((b) => b.textContent?.trim());

describe("ConnectionModal — engines de vitrine primeiro, depois «Mais engines»", () => {
  it("os quatro de vitrine abrem o seletor e os demais vêm sob o rótulo", () => {
    const { container } = render(<ConnectionModal onSave={() => {}} onClose={() => {}} />);
    const grids = container.querySelectorAll(".driver-grid");
    expect(grids.length).toBe(2);
    expect(names(grids[0])).toEqual(["PostgreSQL", "MySQL", "SQL Server", "ClickHouse"]);
    // todos os outros (menos os ocultos) ficam no 2º grupo, na ordem do registry
    expect(names(grids[1])).toEqual(expect.arrayContaining(["SQLite", "MongoDB", "Redis", "DynamoDB"]));
    expect(names(grids[1])).not.toContain("PostgreSQL");
    // o rótulo fica entre os dois grupos e explica o nível «suportado» no tooltip
    const label = container.querySelector(".driver-tier-label")!;
    expect(label.textContent).toBe("Mais engines");
    expect(label.getAttribute("title")).toMatch(/Suportados/);
    expect(grids[0].compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(label.compareDocumentPosition(grids[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("editar uma conexão de engine «suportado» continua mostrando-o selecionado", () => {
    const { container } = render(
      <ConnectionModal
        initial={{ id: "r1", name: "cache", driver: "redis", host: "h", port: 6379, user: "", password: "", database: "", tls: "disable" }}
        onSave={() => {}}
        onClose={() => {}}
      />,
    );
    expect(container.querySelector(".driver-card.active")?.textContent?.trim()).toBe("Redis");
  });
});
