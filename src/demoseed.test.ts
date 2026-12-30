import { beforeEach, describe, expect, it } from "vitest";
import {
  DEMO_NAME,
  DEMO_SEEDED_KEY,
  demoGate,
  demoSql,
  demoProfile,
  markDemoSeeded,
  shouldSeedDemo,
} from "./demoseed";
import { setLang } from "./i18n";

beforeEach(() => localStorage.clear());

describe("demoProfile", () => {
  it("é um SQLite local em memória, sem host/senha", () => {
    const p = demoProfile();
    expect(p.driver).toBe("sqlite");
    expect(p.database).toBe(":memory:");
    expect(p.host).toBe("");
    expect(p.password).toBe("");
  });
});

describe("demoProfile com arquivo e demoGate", () => {
  it("o perfil do dev é SQLite em arquivo e NÃO carrega política de agente", () => {
    const p = demoProfile("/home/u/.config/com.beltran.app/demo.sqlite");
    expect(p.driver).toBe("sqlite");
    expect(p.database).toBe("/home/u/.config/com.beltran.app/demo.sqlite");
    expect(p.agentAccess).toBeUndefined();
    expect(p.agentWrites).toBeUndefined();
    expect(p.environment).toBeUndefined();
  });

  it("o Gate da demo aponta para o mesmo arquivo, com escritas sob aprovação", () => {
    const g = demoGate("/home/u/.config/com.beltran.app/demo.sqlite");
    expect(g.name).toBe(DEMO_NAME);
    expect(g.database).toBe("/home/u/.config/com.beltran.app/demo.sqlite");
    expect(g.writes).toBe("approve");
    expect(g.description).toMatch(/customers, orders and products/);
  });
});

describe("demoSql do banco em arquivo", () => {
  it("só consulta (o banco já vem populado) e usa as tabelas semeadas pelo backend", () => {
    setLang("en");
    const sql = demoSql(true);
    expect(sql).toMatch(/FROM customers c/);
    expect(sql).toMatch(/JOIN orders o/);
    expect(sql).not.toMatch(/CREATE TABLE|INSERT INTO|DELETE FROM/i);
    expect(sql).toMatch(/^-- Welcome to belt\.ran/);
    expect(sql).toMatch(/Agent activity/);
  });

  it("os comentários seguem o idioma; o SQL é o mesmo", () => {
    setLang("pt");
    const pt = demoSql(true);
    setLang("en");
    const en = demoSql(true);
    expect(pt).toMatch(/Bem-vindo ao belt\.ran/);
    expect(pt).toMatch(/Atividade dos agentes/);
    const body = (x: string) => x.split("\n").filter((l) => !l.startsWith("--")).join("\n");
    expect(body(pt)).toBe(body(en));
  });
});

describe("demoSql", () => {
  it("segue o idioma da UI (en por padrão; pt quando escolhido)", () => {
    setLang("en");
    expect(demoSql()).toMatch(/^-- Welcome to belt\.ran/);
    expect(demoSql()).toMatch(/CREATE TABLE IF NOT EXISTS orders/);
    setLang("pt");
    expect(demoSql()).toMatch(/^-- Bem-vindo ao belt\.ran/);
    setLang("en");
  });

  it("é autossuficiente: cria, popula e consulta", () => {
    expect(demoSql()).toMatch(/CREATE TABLE/i);
    expect(demoSql()).toMatch(/INSERT INTO/i);
    expect(demoSql()).toMatch(/SELECT/i);
  });
});

describe("shouldSeedDemo (first-run idempotente)", () => {
  it("semeia quando não há perfis e nunca foi semeado", () => {
    expect(shouldSeedDemo([], localStorage)).toBe(true);
  });

  it("não semeia se já existe algum perfil", () => {
    expect(shouldSeedDemo([{ id: "x" }], localStorage)).toBe(false);
  });

  it("não semeia de novo depois de marcado (usuário apagou a demo)", () => {
    markDemoSeeded(localStorage);
    expect(localStorage.getItem(DEMO_SEEDED_KEY)).toBe("1");
    expect(shouldSeedDemo([], localStorage)).toBe(false);
  });
});
