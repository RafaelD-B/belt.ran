import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { CardPicker, EnginePicker, ModalHead, Segmented, ToggleChip } from "./Form";
import { setLang } from "../../i18n";

beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));
afterEach(cleanup);

describe("Segmented", () => {
  const opts = [
    { value: "a", label: "A", tone: "ok" as const },
    { value: "b", label: "B", tone: "danger" as const },
  ];
  it("é um radiogroup: marca o selecionado e avisa a troca", () => {
    const onChange = vi.fn();
    const { getAllByRole, getByRole } = render(<Segmented label="Ambiente" value="a" onChange={onChange} options={opts} />);
    expect(getByRole("radiogroup").getAttribute("aria-label")).toBe("Ambiente");
    const [a, b] = getAllByRole("radio");
    expect(a.getAttribute("aria-checked")).toBe("true");
    expect(b.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(b);
    expect(onChange).toHaveBeenCalledWith("b");
  });
  it("`compact` e `tone` viram classes (a cor vem do CSS)", () => {
    const { container } = render(<Segmented compact label="x" value="b" onChange={() => {}} options={opts} />);
    expect(container.querySelector(".env-seg.compact")).toBeTruthy();
    expect(container.querySelector(".env-seg-btn.tone-danger.active")).toBeTruthy();
  });
});

describe("CardPicker", () => {
  it("título + explicação; desabilitado não dispara; o ativo fica marcado", () => {
    const onChange = vi.fn();
    const { getAllByRole } = render(
      <CardPicker
        label="Política"
        value="block"
        onChange={onChange}
        options={[
          { value: "block", label: "ler", hint: "só lê", tone: "ok" },
          { value: "allow", label: "escrever", hint: "livre", tone: "danger", disabled: true, title: "não em produção" },
        ]}
      />,
    );
    const [ler, escrever] = getAllByRole("radio") as HTMLButtonElement[];
    expect(ler.getAttribute("aria-checked")).toBe("true");
    expect(ler.textContent).toContain("só lê");
    expect(escrever.disabled).toBe(true);
    expect(escrever.getAttribute("title")).toBe("não em produção");
    fireEvent.click(escrever);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(ler);
    expect(onChange).toHaveBeenCalledWith("block");
  });
  it("com `icon` o cartão usa o layout com ícone (lista de conexões)", () => {
    const { container } = render(<CardPicker columns={2} label="c" value={null} onChange={() => {}} options={[{ value: "x", label: "X", icon: <i data-testid="ic" /> }]} />);
    expect(container.querySelector(".card-picker.cols-2 .pick-card.has-icon [data-testid=ic]")).toBeTruthy();
  });
});

describe("EnginePicker", () => {
  it("vitrine primeiro; em modo travado só o engine atual fica habilitado", () => {
    const onPick = vi.fn();
    const { container } = render(<EnginePicker value="mysql" onPick={onPick} locked lockedHint="não muda" />);
    const grids = container.querySelectorAll(".driver-grid");
    expect(grids.length).toBe(2);
    const enabled = [...container.querySelectorAll<HTMLButtonElement>(".driver-card")].filter((b) => !b.disabled).map((b) => b.textContent);
    expect(enabled).toEqual(["MySQL"]);
    const pg = [...container.querySelectorAll<HTMLButtonElement>(".driver-card")].find((b) => b.textContent === "PostgreSQL")!;
    expect(pg.getAttribute("title")).toBe("não muda");
    fireEvent.click(pg);
    expect(onPick).not.toHaveBeenCalled();
  });
  it("destravado: escolher um engine avisa", () => {
    const onPick = vi.fn();
    const { container } = render(<EnginePicker value="postgres" onPick={onPick} />);
    fireEvent.click([...container.querySelectorAll<HTMLButtonElement>(".driver-card")].find((b) => b.textContent === "ClickHouse")!);
    expect(onPick).toHaveBeenCalledWith("clickhouse");
  });
});

describe("ToggleChip e ModalHead", () => {
  it("chip é um switch", () => {
    const onClick = vi.fn();
    const { getByRole } = render(<ToggleChip on tone="warn" onClick={onClick}>PK</ToggleChip>);
    const b = getByRole("switch");
    expect(b.getAttribute("aria-checked")).toBe("true");
    expect(b.className).toContain("tone-warn");
    fireEvent.click(b);
    expect(onClick).toHaveBeenCalled();
  });
  it("cabeçalho com ícone, título e subtítulo opcional", () => {
    const { container, rerender } = render(<ModalHead icon={<b>i</b>} title="T" subtitle="sub" />);
    expect(container.querySelector(".form-head-ic")?.textContent).toBe("i");
    expect(container.querySelector("h2")?.textContent).toBe("T");
    expect(container.querySelector("p")?.textContent).toBe("sub");
    rerender(<ModalHead icon={<b>i</b>} title="T" />);
    expect(container.querySelector("p")).toBeNull();
  });
});
