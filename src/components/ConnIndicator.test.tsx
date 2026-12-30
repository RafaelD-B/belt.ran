import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { ConnIndicator } from "./ConnIndicator";

afterEach(cleanup);

describe("ConnIndicator", () => {
  it("reflete a conexão ativa (texto e cor mudam com a aba)", () => {
    const a = render(
      <ConnIndicator conn="postgres@localhost" database="loja" connected color="#4d9fff" />,
    );
    const elA = a.container.querySelector(".conn-indicator") as HTMLElement;
    expect(elA.textContent).toBe("postgres@localhost ▸ loja");
    expect(elA.style.getPropertyValue("--conn")).toBe("#4d9fff");
    cleanup();

    const b = render(
      <ConnIndicator conn="mysql@prod" database="vendas" connected color="#e05c5c" />,
    );
    const elB = b.container.querySelector(".conn-indicator") as HTMLElement;
    expect(elB.textContent).toBe("mysql@prod ▸ vendas");
    expect(elB.style.getPropertyValue("--conn")).toBe("#e05c5c");
    cleanup();

    const c = render(<ConnIndicator conn="mysql@prod" database="vendas" connected={false} />);
    expect((c.container.querySelector(".conn-indicator") as HTMLElement).textContent).toBe(
      "desconectada",
    );
  });
});
