import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ResultsGrid, type GridEditing } from "./ResultsGrid";
import { setLang, t } from "../i18n";

// SELECT p.id, c.id, p.total, c.nome FROM pedidos p JOIN clientes c … — alvo: pedidos.
const resultSet = {
  columns: [
    { name: "id", type_name: "int4" },
    { name: "id", type_name: "int4" },
    { name: "valor", type_name: "numeric" },
    { name: "nome", type_name: "text" },
  ],
  rows: [["10", "7", "99.90", "Ana"]],
  truncated: false,
  affected_rows: null,
};

function setup() {
  const onScript = vi.fn();
  const editing: GridEditing = {
    pk: ["id"],
    columns: ["id", null, "total", null],
    updateOnly: true,
    targetLabel: "public.pedidos",
    onApply: vi.fn(),
    onScript,
  };
  render(<ResultsGrid resultSet={resultSet} showMenu={vi.fn()} onExport={vi.fn()} onCopyAll={vi.fn()} editing={editing} />);
  return { onScript };
}

const cell = (text: string) => screen.getAllByText(text).find((el) => el.closest("td"))!.closest("td")!;

beforeEach(() => setLang("pt"));
afterEach(cleanup);

describe("ResultsGrid — edição de SELECT com JOIN", () => {
  it("UPDATE usa a coluna DA TABELA (total, não o rótulo `valor`) e a PK de pedidos (id=10, não o id de clientes)", () => {
    const { onScript } = setup();
    fireEvent.doubleClick(cell("99.90"));
    const input = document.querySelector("input.cell-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "120.00" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(screen.getByText(t("grid.script")));
    expect(onScript).toHaveBeenCalledWith(
      [{ pk: [{ col: "id", value: "10" }], set: [{ col: "total", value: "120.00" }] }],
      [],
      [],
    );
  });

  it("coluna de outra tabela (clientes.nome) não abre edição e fica marcada como só leitura", () => {
    setup();
    fireEvent.doubleClick(cell("Ana"));
    expect(document.querySelector("input.cell-input")).toBeNull();
    expect(cell("7").className).toContain("col-readonly");
  });

  it("só UPDATE: sem «Nova linha», com o aviso da tabela-alvo", () => {
    setup();
    expect(screen.queryByText(t("grid.newRow"))).toBeNull();
    expect(screen.getByText(t("grid.editingTarget", { table: "public.pedidos" }))).toBeTruthy();
  });
});
