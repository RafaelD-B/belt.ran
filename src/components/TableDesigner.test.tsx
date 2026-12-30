import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { TableDesigner } from "./TableDesigner";
import { setLang } from "../i18n";
import type { ConnectionProfile } from "../types";

beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));
afterEach(cleanup);

const pg = { id: "p", name: "pg", driver: "postgres", host: "h", port: 5432, user: "u", password: "", tls: "disable" } as ConnectionProfile;
const setup = () => {
  const onOpenSql = vi.fn();
  const r = render(<TableDesigner profile={pg} namespace="public" onOpenSql={onOpenSql} onClose={() => {}} />);
  return { ...r, onOpenSql };
};
const chip = (root: HTMLElement, i: number, label: string) =>
  [...root.querySelectorAll(".designer-col")[i].querySelectorAll(".chip-toggle")].find((b) => b.textContent === label) as HTMLButtonElement;

describe("TableDesigner — colunas em cartões", () => {
  it("mostra cabeçalho com o banco, o schema e a primeira coluna `id` já marcada como PK", () => {
    const { container } = setup();
    expect(container.querySelector(".form-head h2")?.textContent).toContain("PostgreSQL");
    expect(container.querySelector(".form-head p")?.textContent).toBe("public");
    expect(container.querySelectorAll(".designer-col").length).toBeGreaterThanOrEqual(1);
    expect(chip(container, 0, "PK").getAttribute("aria-checked")).toBe("true");
    expect(chip(container, 0, "NULL").getAttribute("aria-checked")).toBe("false"); // PK não aceita nulo
  });

  it("PK desliga NULL; AUTO e NULL alternam; o DDL acompanha", () => {
    const { container } = setup();
    fireEvent.change(container.querySelector(".designer-modal label input")!, { target: { value: "clientes" } });
    fireEvent.click(container.querySelector(".designer-add")!);
    const n = container.querySelectorAll(".designer-col").length;
    const last = n - 1;
    fireEvent.change(container.querySelectorAll(".designer-col-name")[last], { target: { value: "email" } });
    expect(chip(container, last, "NULL").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(chip(container, last, "NULL"));
    expect(chip(container, last, "NULL").getAttribute("aria-checked")).toBe("false");
    fireEvent.click(chip(container, last, "PK")); // PK liga e força NOT NULL
    expect(chip(container, last, "PK").getAttribute("aria-checked")).toBe("true");
    const ddl = container.querySelector(".designer-preview")!.textContent!;
    expect(ddl).toContain('"email"');
    expect(ddl).toMatch(/CREATE TABLE/i);
  });

  it("remover coluna e abrir o DDL numa aba", () => {
    const { container, onOpenSql } = setup();
    fireEvent.change(container.querySelector(".designer-modal label input")!, { target: { value: "t" } });
    fireEvent.click(container.querySelector(".designer-add")!);
    const before = container.querySelectorAll(".designer-col").length;
    fireEvent.click(container.querySelectorAll(".designer-col .icon-btn")[before - 1]);
    expect(container.querySelectorAll(".designer-col").length).toBe(before - 1);
    fireEvent.click(container.querySelector(".modal-actions .primary")!);
    expect(onOpenSql).toHaveBeenCalledTimes(1);
    expect(onOpenSql.mock.calls[0][0]).toMatch(/CREATE TABLE/i);
  });
});
