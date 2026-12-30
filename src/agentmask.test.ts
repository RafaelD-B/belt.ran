import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AUTO_EXACT, AUTO_PARTS, isMasked, maskRulesOf } from "./agentmask";

const auto = { auto: true, columns: [] as string[] };

describe("isMasked — espelho do mascaramento do Rust", () => {
  it.each(["email", "user_email", "EMAIL_ADDRESS", "cpf", "CNPJ", "phone", "telefone_fixo", "senha", "password_hash", "api_key", "token", "card_number", "salario_base", "data_nascimento", "iban"])(
    "sensível por nome: %s",
    (c) => expect(isMasked(auto, c)).toBe(true),
  );
  it.each(["id", "name", "nome", "total", "status", "created_at", "descricao", "quantidade"])("não sensível: %s", (c) => expect(isMasked(auto, c)).toBe(false));
  it.each(["rg", "pis", "cvv", "pin"])("nome curto só exato: %s", (c) => expect(isMasked(auto, c)).toBe(true));
  it.each(["origin", "spinning", "pistol", "digital"])("nome curto NÃO casa por subcadeia: %s", (c) => expect(isMasked(auto, c)).toBe(false));
  it("ignora aspas, colchetes e qualificador", () => {
    expect(isMasked(auto, '"public"."users"."email"')).toBe(true);
    expect(isMasked(auto, "`email`")).toBe(true);
    expect(isMasked(auto, "[email]")).toBe(true);
    expect(isMasked(auto, "t.cpf")).toBe(true);
  });
  it("coluna extra informada pela pessoa (exata, sem caixa)", () => {
    const r = { auto: false, columns: ["Observacao"] };
    expect(isMasked(r, "observacao")).toBe(true);
    expect(isMasked(r, "observacao_extra")).toBe(false);
  });
  it("automático desligado não mascara por nome", () => expect(isMasked({ auto: false, columns: [] }, "email")).toBe(false));
  it("a coluna extra vale mesmo com o automático desligado", () => expect(isMasked({ auto: false, columns: ["email"] }, "email")).toBe(true));
});

describe("maskRulesOf", () => {
  it("padrão: automático ligado e sem extras", () => expect(maskRulesOf({})).toEqual({ auto: true, columns: [] }));
  it("maskAuto false desliga", () => expect(maskRulesOf({ maskAuto: false }).auto).toBe(false));
  it("carrega as colunas extras", () => expect(maskRulesOf({ maskColumns: ["a", "b"] }).columns).toEqual(["a", "b"]));
});

describe("paridade com src-tauri/src/agent/mask.rs", () => {
  const rs = readFileSync(resolve(__dirname, "../src-tauri/src/agent/mask.rs"), "utf8");
  const list = (name: string) => {
    const body = rs.slice(rs.indexOf(`const ${name}`), rs.indexOf("];", rs.indexOf(`const ${name}`)));
    return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  };
  it("as subcadeias sensíveis são as mesmas", () => expect([...AUTO_PARTS].sort()).toEqual(list("AUTO_PARTS").sort()));
  it("os nomes exatos são os mesmos", () => expect([...AUTO_EXACT].sort()).toEqual(list("AUTO_EXACT").sort()));
});
