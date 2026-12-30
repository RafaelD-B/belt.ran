import { beforeAll, afterAll, describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { ConnectionModal } from "./ConnectionModal";
import { testConnection } from "../api";
import type { ConnectionProfile } from "../types";
import { setLang } from "../i18n";

// Frases conferidas em pt-BR.
beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../api", () => ({ testConnection: vi.fn() }));

const mockTest = testConnection as unknown as ReturnType<typeof vi.fn>;

afterEach(cleanup);

const initial: ConnectionProfile = {
  id: "p1",
  name: "t",
  driver: "postgres",
  host: "localhost",
  port: 5432,
  user: "u",
  password: "",
  database: "loja",
  tls: "disable",
};

describe("ConnectionModal — testar conexão usa explicação estruturada", () => {
  it("pg_hba: título sem TLS e o cru do servidor visível", async () => {
    const raw =
      'no pg_hba.conf entry for host "1.2.3.4", user "u", database "loja", no encryption';
    mockTest.mockRejectedValue(new Error(raw));
    const { container, getByText } = render(
      <ConnectionModal initial={initial} onSave={() => {}} onClose={() => {}} />,
    );
    fireEvent.click(getByText("Testar conexão"));
    await waitFor(() => expect(container.querySelector(".test-fail")).toBeTruthy());
    const fail = container.querySelector(".test-fail")!;
    // Título correto (regra de acesso, não TLS) + o cru do servidor por baixo.
    expect(fail.textContent).not.toMatch(/TLS|SSL/i);
    expect(fail.textContent).toMatch(/regra de acesso|host/i);
    expect(fail.querySelector(".test-detail")?.textContent).toContain(
      "no pg_hba.conf entry for host",
    );
  });
});
