import { describe, it, expect } from "vitest";
import { highlightSql } from "./sqlhl";

describe("highlightSql", () => {
  it("realça palavras-chave, string, número e parâmetro", () => {
    const h = highlightSql("SELECT * FROM t WHERE a = 'x' AND b > 10 AND c = :id");
    expect(h).toContain('<span class="hl-kw">SELECT</span>');
    expect(h).toContain('<span class="hl-kw">FROM</span>');
    expect(h).toContain("<span class=\"hl-st\">'x'</span>");
    expect(h).toContain('<span class="hl-num">10</span>');
    expect(h).toContain('<span class="hl-pm">:id</span>');
  });

  it("não realça keyword dentro de string", () => {
    const h = highlightSql("SELECT 'FROM aqui'");
    expect(h).toContain("<span class=\"hl-st\">'FROM aqui'</span>");
    expect(h).not.toContain('FROM</span> aqui'); // FROM da string não vira kw
  });

  it("escapa HTML", () => {
    expect(highlightSql("a < b")).toContain("a &lt; b");
  });

  it("comentário de linha", () => {
    expect(highlightSql("-- nota\nSELECT 1")).toContain('<span class="hl-cm">-- nota</span>');
  });
});
