import { describe, expect, it } from "vitest";
import { placeTip, takeTip } from "./tooltips";

const rect = (left: number, top: number, width: number, height: number) => ({
  left, top, width, height, right: left + width, bottom: top + height,
});

describe("dicas ao passar o mouse", () => {
  it("abaixo e centrada; acima quando não cabe; nunca sai da janela", () => {
    expect(placeTip(rect(100, 10, 20, 20), { width: 60, height: 20 }, 800, 600)).toEqual({ left: 80, top: 36 });
    expect(placeTip(rect(100, 570, 20, 20), { width: 60, height: 20 }, 800, 600)).toEqual({ left: 80, top: 544 });
    expect(placeTip(rect(0, 10, 20, 20), { width: 200, height: 20 }, 800, 600).left).toBe(6);
    expect(placeTip(rect(790, 10, 10, 20), { width: 200, height: 20 }, 800, 600).left).toBe(594);
  });

  it("move title → data-tip e preserva o nome acessível de botão só com ícone", () => {
    const b = document.createElement("button");
    b.title = "Nova conexão";
    expect(takeTip(b)).toBe("Nova conexão");
    expect(b.hasAttribute("title")).toBe(false);
    expect(b.getAttribute("aria-label")).toBe("Nova conexão");
    // React pode recolocar o title com texto novo
    b.title = "Outra";
    expect(takeTip(b)).toBe("Outra");
    const t = document.createElement("button");
    t.textContent = "Salvar";
    t.title = "Salvar (⌘S)";
    takeTip(t);
    expect(t.hasAttribute("aria-label")).toBe(false);
  });
});
