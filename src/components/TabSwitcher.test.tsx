import { beforeAll, afterAll, describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent, cleanup, within } from "@testing-library/react";
import { TabSwitcher } from "./TabSwitcher";
import type { QueryTab } from "../types";
import { setLang } from "../i18n";

// Seletores conferidos em pt-BR (placeholder/aria-label).
beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));

afterEach(cleanup);

const tab = (id: string, title: string): QueryTab =>
  ({ id, title, kind: "query", profileId: "p", sessionId: null } as QueryTab);

// mru: C atual, A anterior, B mais antiga → ordem esperada: [A, C, B].
const tabs = [tab("A", "Alpha"), tab("B", "Bravo"), tab("C", "Charlie")];
const mru = ["C", "A", "B"];
const connFor = (t: QueryTab) => `conn-${t.id}`;

function setup() {
  const onPick = vi.fn();
  const onClose = vi.fn();
  const utils = render(
    <TabSwitcher tabs={tabs} mru={mru} connFor={connFor} onPick={onPick} onClose={onClose} />,
  );
  const input = utils.getByLabelText("Buscar aba") as HTMLInputElement;
  return { onPick, onClose, input, ...utils };
}

describe("TabSwitcher", () => {
  it("renderiza linhas com título, conexão e tipo, aba anterior no topo", () => {
    const { getByText, container } = setup();
    // título + conexão + tipo presentes
    expect(getByText("Alpha")).toBeTruthy();
    expect(getByText("conn-A")).toBeTruthy();
    expect(container.querySelector(".tsw-kind")?.textContent).toBe("sql");
    // ordem: primeira linha é a aba anterior (A)
    const firstRow = container.querySelector(".tsw-item");
    expect(within(firstRow as HTMLElement).getByText("Alpha")).toBeTruthy();
  });

  it("Enter ativa a aba destacada", () => {
    const { input, onPick, onClose } = setup();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith("A"); // topo = anterior
    expect(onClose).toHaveBeenCalled();
  });

  it("Esc fecha sem trocar", () => {
    const { input, onPick, onClose } = setup();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("navega com as setas", () => {
    const { input, onPick } = setup();
    fireEvent.keyDown(input, { key: "ArrowDown" }); // move para a 2ª linha (C)
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith("C");
  });
});
