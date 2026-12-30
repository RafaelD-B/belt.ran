import { afterEach, describe, expect, it } from "vitest";
import { useState } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { modalA11y } from "./modala11y";

afterEach(cleanup);

const tick = () => act(() => new Promise((r) => setTimeout(r, 0)));

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>abrir</button>
      {open && (
        <div className="modal" ref={modalA11y}>
          <h2>Título</h2>
          <input aria-label="a" />
          <button onClick={() => setOpen(false)}>fechar</button>
        </div>
      )}
    </>
  );
}

describe("modalA11y — dialog acessível", () => {
  it("marca role/aria-modal e nomeia pelo título", async () => {
    const { getByText, container } = render(<Harness />);
    fireEvent.click(getByText("abrir"));
    const modal = container.querySelector(".modal")!;
    expect(modal.getAttribute("role")).toBe("dialog");
    expect(modal.getAttribute("aria-modal")).toBe("true");
    const id = modal.getAttribute("aria-labelledby")!;
    expect(document.getElementById(id)?.textContent).toBe("Título");
    await tick();
  });

  it("foca o 1º campo, prende o Tab e devolve o foco a quem abriu", async () => {
    const { getByText, getByLabelText } = render(<Harness />);
    const opener = getByText("abrir");
    opener.focus();
    fireEvent.click(opener);
    await tick();
    const input = getByLabelText("a");
    const close = getByText("fechar");
    expect(document.activeElement).toBe(input);
    close.focus();
    fireEvent.keyDown(close, { key: "Tab" });
    expect(document.activeElement).toBe(input); // último → primeiro
    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(close); // primeiro → último
    fireEvent.click(close);
    expect(document.activeElement).toBe(opener);
  });

  it("respeita role já declarado (alertdialog)", () => {
    const { container } = render(
      <div ref={modalA11y} role="alertdialog" aria-label="x">
        <button>ok</button>
      </div>,
    );
    const el = container.firstElementChild!;
    expect(el.getAttribute("role")).toBe("alertdialog");
    expect(el.hasAttribute("aria-labelledby")).toBe(false);
  });
});
