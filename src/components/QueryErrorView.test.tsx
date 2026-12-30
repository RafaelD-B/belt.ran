import { describe, it, expect, afterEach, beforeAll, afterAll } from "vitest";
import { setLang } from "../i18n";

// Frases conferidas em pt-BR.
beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));
import { render, cleanup } from "@testing-library/react";
import { QueryErrorView } from "./QueryErrorView";

afterEach(cleanup);

describe("QueryErrorView — erro de conexão mostra causa e cru", () => {
  it("pg_hba: título sem TLS + mensagem crua do servidor no DOM", () => {
    const raw =
      'no pg_hba.conf entry for host "1.2.3.4", user "app", database "loja", no encryption';
    const { container } = render(<QueryErrorView error={raw} driver="postgres" />);
    const title = container.querySelector(".qerr-title")!.textContent ?? "";
    expect(title).toMatch(/regra de acesso|host/i);
    expect(title).not.toMatch(/TLS|SSL/i);
    // O cru do servidor continua visível.
    expect(container.textContent).toContain("no pg_hba.conf entry for host");
  });
});

describe("QueryErrorView — erro de query continua explicado", () => {
  it("coluna inexistente mantém o título de query (sem virar erro de conexão)", () => {
    const raw = 'column "nome" does not exist';
    const { container } = render(<QueryErrorView error={raw} driver="postgres" />);
    const title = container.querySelector(".qerr-title")!.textContent ?? "";
    expect(title).toMatch(/Coluna/i);
    expect(title).toMatch(/nome/);
  });
});
