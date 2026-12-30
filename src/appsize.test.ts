import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Trava de dívida: o App.tsx é um God component e não pode mais crescer.
// Feature nova entra num hook (`src/hooks/`) ou componente próprio; ao extrair
// código do App.tsx, BAIXE este teto para o novo tamanho (a catraca só desce).
const TETO_APP_TSX = 2872;

describe("App.tsx congelado", () => {
  it(`não passa de ${TETO_APP_TSX} linhas`, () => {
    const linhas = readFileSync(resolve(__dirname, "App.tsx"), "utf8").trimEnd().split("\n").length;
    expect(
      linhas,
      `App.tsx tem ${linhas} linhas (teto ${TETO_APP_TSX}). Extraia para um hook/componente em vez de crescer o App.`,
    ).toBeLessThanOrEqual(TETO_APP_TSX);
  });
});
