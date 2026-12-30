import { describe, it, expect } from "vitest";
import { detectEditTarget, detectSingleTable, selectResultSetPatch } from "./sqltable";

describe("detectSingleTable", () => {
  it("SELECT simples → tabela", () => {
    expect(detectSingleTable("SELECT * FROM users")).toEqual({ table: "users" });
    expect(detectSingleTable("select id, name from public.users u where id > 10")).toEqual({
      schema: "public",
      table: "users",
    });
  });

  it("ignora alias, aspas e cláusulas", () => {
    expect(detectSingleTable(`SELECT * FROM "public"."orders" AS o ORDER BY id`)).toEqual({
      schema: "public",
      table: "orders",
    });
    expect(detectSingleTable("SELECT * FROM `db`.`t1` LIMIT 100")).toEqual({
      schema: "db",
      table: "t1",
    });
  });

  it("recusa JOIN / múltiplas tabelas / subquery / UNION", () => {
    expect(detectSingleTable("SELECT * FROM a JOIN b ON a.id = b.id")).toBeNull();
    expect(detectSingleTable("SELECT * FROM a, b")).toBeNull();
    expect(detectSingleTable("SELECT * FROM (SELECT 1) t")).toBeNull();
    expect(detectSingleTable("SELECT 1 UNION SELECT 2")).toBeNull();
  });

  it("recusa não-SELECT", () => {
    expect(detectSingleTable("UPDATE users SET x = 1")).toBeNull();
    expect(detectSingleTable("SELECT now()")).toBeNull();
  });

  it("ignora comentários", () => {
    expect(detectSingleTable("-- comentário\nSELECT * FROM users -- inline")).toEqual({
      table: "users",
    });
  });
});

describe("detectSingleTable — subconsultas não confundem o nível de cima", () => {
  it("subconsulta na lista de colunas ou no WHERE: a tabela é a do FROM de cima", () => {
    expect(detectSingleTable("SELECT (SELECT max(x) FROM outra) AS m, c FROM clientes")).toEqual({ table: "clientes" });
    expect(detectSingleTable("SELECT * FROM a WHERE id IN (SELECT id FROM b UNION SELECT id FROM c)")).toEqual({ table: "a" });
    expect(detectSingleTable("SELECT * FROM pedidos WHERE nota = 'veio de FROM x JOIN y'")).toEqual({ table: "pedidos" });
  });
  it("continua recusando o que não é tabela única no nível de cima", () => {
    expect(detectSingleTable("SELECT * FROM (SELECT 1) t")).toBeNull();
    expect(detectSingleTable("SELECT * FROM a JOIN b ON a.id = b.id WHERE x IN (SELECT 1)")).toBeNull();
    expect(detectSingleTable("SELECT 1 FROM a UNION SELECT 2 FROM b")).toBeNull();
  });
});

describe("detectEditTarget — vários comandos no texto", () => {
  const two = "SELECT * FROM clientes;\nSELECT * FROM pedidos;";

  it("o relato: dois SELECTs, o resultado ativo é o 2º → edita `pedidos`, não `clientes`", () => {
    const r = detectEditTarget(two, 1, [3, 4]);
    expect(r).toMatchObject({ ok: true, detected: { table: "pedidos" }, statement: "SELECT * FROM pedidos" });
    expect(detectEditTarget(two, 0, [3, 4])).toMatchObject({ ok: true, detected: { table: "clientes" } });
  });

  it("três SELECTs, sem `;` entre eles", () => {
    const sql = "select * from a\nselect * from b\nselect * from c";
    expect([0, 1, 2].map((i) => (detectEditTarget(sql, i, [1, 1, 1]) as { detected: { table: string } }).detected.table)).toEqual(["a", "b", "c"]);
  });

  it("comando que só rodou um (F5 no cursor): o SQL executado é um só", () => {
    expect(detectEditTarget("SELECT * FROM pedidos", 0, [4])).toMatchObject({ ok: true, detected: { table: "pedidos" } });
  });

  it("INSERT entre os SELECTs: um resultado por comando, na ordem", () => {
    const sql = "SELECT * FROM a; INSERT INTO log VALUES (1); SELECT * FROM c;";
    expect(detectEditTarget(sql, 2, [2, 0, 5])).toMatchObject({ ok: true, detected: { table: "c" } });
    // e a aba do INSERT (sem colunas) não vira alvo de edição de outro SELECT
    expect(detectEditTarget(sql, 1, [2, 0, 5])).toMatchObject({ ok: false, reason: "unsupported" });
  });

  it("o servidor não devolveu resultado para o INSERT: casa só entre os que devolvem linhas", () => {
    const sql = "SELECT * FROM a; INSERT INTO log VALUES (1); SELECT * FROM c;";
    expect(detectEditTarget(sql, 1, [2, 5])).toMatchObject({ ok: true, detected: { table: "c" } });
    expect(detectEditTarget(sql, 0, [2, 5])).toMatchObject({ ok: true, detected: { table: "a" } });
  });

  it("não dá para casar resultado e comando: recusa em vez de editar a tabela errada", () => {
    expect(detectEditTarget("SELECT * FROM a; SELECT * FROM b; SELECT * FROM c;", 0, [1])).toEqual({ ok: false, reason: "ambiguous" });
  });

  it("comando do resultado ativo não é tabela única (JOIN): recusa, mesmo com outro SELECT simples no texto", () => {
    const sql = "SELECT * FROM a; SELECT * FROM b JOIN c ON b.id = c.id;";
    expect(detectEditTarget(sql, 0, [1, 1])).toMatchObject({ ok: true, detected: { table: "a" } });
    expect(detectEditTarget(sql, 1, [1, 1])).toEqual({ ok: false, reason: "unsupported" });
  });

  it("`;` dentro de texto e comentários não racha o comando", () => {
    const sql = "-- x; y\nSELECT 'a;b' AS t FROM clientes;\nSELECT * FROM pedidos";
    expect(detectEditTarget(sql, 0, [1, 1])).toMatchObject({ ok: true, detected: { table: "clientes" } });
    expect(detectEditTarget(sql, 1, [1, 1])).toMatchObject({ ok: true, detected: { table: "pedidos" } });
  });

  it("texto vazio ou só comentário", () => {
    expect(detectEditTarget("  ", 0, [])).toEqual({ ok: false, reason: "unsupported" });
    expect(detectEditTarget("-- nada", 0, [])).toEqual({ ok: false, reason: "unsupported" });
  });
});

describe("selectResultSetPatch", () => {
  it("trocar de resultado desliga a edição do OUTRO resultado; o mesmo ou a aba do explorer ficam", () => {
    expect(selectResultSetPatch({ source: { resultSet: 0 } }, 1)).toEqual({ activeResultSet: 1, source: null });
    expect(selectResultSetPatch({ source: { resultSet: 1 } }, 1)).toEqual({ activeResultSet: 1 });
    expect(selectResultSetPatch({ source: {} }, 2)).toEqual({ activeResultSet: 2 });
    expect(selectResultSetPatch({ source: null }, 2)).toEqual({ activeResultSet: 2 });
  });
});

import { sourceAfterRun } from "./sqltable";

describe("sourceAfterRun — a tabela do modo edição não sobrevive a outro SELECT", () => {
  const explorer = { namespace: "public", table: "pedidos", pk: ["id"] };

  it("o relato: aba do explorer reescrita com JOIN perde a edição (antes gerava UPDATE em `pedidos` com colunas de `clientes`)", () => {
    expect(sourceAfterRun(explorer, "SELECT p.id, c.nome FROM pedidos p JOIN clientes c ON c.id = p.cliente_id")).toBeNull();
  });

  it("mesma tabela com filtro/ordem: a edição continua", () => {
    expect(sourceAfterRun(explorer, "SELECT * FROM public.pedidos WHERE total > 10 ORDER BY id")).toBe(explorer);
  });

  it("outra tabela: desliga", () => {
    expect(sourceAfterRun(explorer, "SELECT * FROM clientes")).toBeNull();
  });

  it("edição com mapa de colunas (JOIN): só o MESMO comando a mantém", () => {
    const sql = "SELECT p.id, c.nome FROM pedidos p JOIN clientes c ON c.id = p.cliente_id";
    const joined = { ...explorer, columns: ["id", null], joined: true, sql, resultSet: 0 };
    expect(sourceAfterRun(joined, `${sql};`)).toBe(joined);
    expect(sourceAfterRun(joined, "SELECT p.id, c.email FROM pedidos p JOIN clientes c ON c.id = p.cliente_id")).toBeNull();
  });

  it("sem edição ligada: nada a fazer", () => {
    expect(sourceAfterRun(null, "SELECT 1")).toBeNull();
  });
});
