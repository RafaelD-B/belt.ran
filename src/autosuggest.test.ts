import { describe, expect, it } from "vitest";
import { redactSecrets, suggestCompletion } from "./autosuggest";

describe("redactSecrets — ofusca senhas de criação de login", () => {
  it("PostgreSQL CREATE ROLE … PASSWORD '…'", () => {
    expect(redactSecrets("CREATE ROLE app LOGIN PASSWORD 's3nh4-secreta'")).toBe(
      "CREATE ROLE app LOGIN PASSWORD '••••••'",
    );
  });
  it("MySQL/Doris IDENTIFIED BY '…'", () => {
    expect(redactSecrets("CREATE USER 'app'@'%' IDENTIFIED BY 'hunter2'")).toBe(
      "CREATE USER 'app'@'%' IDENTIFIED BY '••••••'",
    );
  });
  it("ClickHouse IDENTIFIED WITH plugin BY '…'", () => {
    expect(redactSecrets("CREATE USER app IDENTIFIED WITH sha256_password BY 'abc'")).toBe(
      "CREATE USER app IDENTIFIED WITH sha256_password BY '••••••'",
    );
  });
  it("SQL Server WITH PASSWORD = '…'", () => {
    expect(redactSecrets("CREATE LOGIN app WITH PASSWORD = 'Str0ng!'")).toBe(
      "CREATE LOGIN app WITH PASSWORD = '••••••'",
    );
  });
  it("mongosh db.createUser pwd: \"…\"", () => {
    expect(redactSecrets('db.createUser({ user: "app", pwd: "top-secret" })')).toBe(
      'db.createUser({ user: "app", pwd: "••••••" })',
    );
  });
  it("não mexe onde não há senha", () => {
    expect(redactSecrets("SELECT * FROM pedidos WHERE status = 'pago'")).toBe(
      "SELECT * FROM pedidos WHERE status = 'pago'",
    );
  });
});

describe("suggestCompletion — fantasma a partir do histórico", () => {
  const history = [
    "SELECT * FROM pedidos WHERE status = 'pago' ORDER BY criado_em DESC",
    "CREATE ROLE app LOGIN PASSWORD 'sup3rsecreto'",
  ];

  it("completa o resto da consulta mais recente que casa", () => {
    expect(suggestCompletion("SELECT * FROM ped", history)).toBe(
      "idos WHERE status = 'pago' ORDER BY criado_em DESC",
    );
  });

  it("ofusca a senha mesmo com a keyword já digitada", () => {
    // keyword PASSWORD ficou no prefixo; só o valor seria sugerido.
    expect(suggestCompletion("CREATE ROLE app LOGIN PASSWORD ", history)).toBe("'••••••'");
  });

  it("ofusca quando o comando inteiro é sugerido", () => {
    expect(suggestCompletion("CREATE ROLE app", history)).toBe(" LOGIN PASSWORD '••••••'");
  });

  it("não sugere dentro de uma string aberta", () => {
    expect(suggestCompletion("SELECT * FROM pedidos WHERE status = '", history)).toBeNull();
  });

  it("prefixo curto ou sem match → null", () => {
    expect(suggestCompletion("S", history)).toBeNull();
    expect(suggestCompletion("DROP TABLE zzz", history)).toBeNull();
  });

  it("prioriza a entrada mais recente (history[0])", () => {
    const h = ["SELECT 1 -- novo", "SELECT 1 -- velho"];
    expect(suggestCompletion("SELECT 1", h)).toBe(" -- novo");
  });
});
