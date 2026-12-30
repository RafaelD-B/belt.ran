import { describe, expect, it } from "vitest";
import { schemaChanges } from "./schemachange";

describe("schemaChanges", () => {
  it("CREATE TABLE simples e qualificado", () => {
    expect(schemaChanges("create table clientes (id int)")).toEqual([
      { op: "create", kind: "table", name: "clientes" },
    ]);
    expect(schemaChanges('CREATE TABLE IF NOT EXISTS "vendas"."pedidos" (id int)')).toEqual([
      { op: "create", kind: "table", ns: "vendas", name: "pedidos" },
    ]);
  });

  it("SQL Server: [db].[schema].[tabela] usa o schema como namespace", () => {
    expect(schemaChanges("CREATE TABLE [erp].[dbo].[nota] (id int)")).toEqual([
      { op: "create", kind: "table", ns: "dbo", name: "nota" },
    ]);
  });

  it("view, materialized view e OR REPLACE", () => {
    expect(schemaChanges("create or replace view v_x as select 1")).toEqual([
      { op: "create", kind: "view", name: "v_x" },
    ]);
    expect(schemaChanges("CREATE MATERIALIZED VIEW s.mv AS SELECT 1")).toEqual([
      { op: "create", kind: "view", ns: "s", name: "mv" },
    ]);
  });

  it("DROP com IF EXISTS e lista de tabelas", () => {
    expect(schemaChanges("drop table if exists a, s.b")).toEqual([
      { op: "drop", kind: "table", name: "a" },
      { op: "drop", kind: "table", ns: "s", name: "b" },
    ]);
  });

  it("schema e database viram kind schema", () => {
    expect(schemaChanges("create schema nova")).toEqual([{ op: "create", kind: "schema", name: "nova" }]);
    expect(schemaChanges("DROP DATABASE antigo")).toEqual([{ op: "drop", kind: "schema", name: "antigo" }]);
  });

  it("ALTER TABLE e RENAME TABLE", () => {
    expect(schemaChanges("alter table s.t add column c int")).toEqual([
      { op: "alter", kind: "table", ns: "s", name: "t" },
    ]);
    expect(schemaChanges("RENAME TABLE a TO b")).toEqual([
      { op: "drop", kind: "table", name: "a" },
      { op: "create", kind: "table", name: "b" },
    ]);
  });

  it("vários statements, ignorando comentários e literais", () => {
    const sql = `
      -- create table fantasma (x int);
      /* drop table outra; */
      select 'create table dentro_de_string' as x;
      create table real1 (id int);
      alter table real1 add c int;`;
    expect(schemaChanges(sql)).toEqual([
      { op: "create", kind: "table", name: "real1" },
      { op: "alter", kind: "table", name: "real1" },
    ]);
  });

  it("temporárias e comandos que não mudam o catálogo são ignorados", () => {
    expect(schemaChanges("create temp table t (id int)")).toEqual([]);
    expect(schemaChanges("CREATE TEMPORARY TABLE t (id int)")).toEqual([]);
    expect(schemaChanges("create table #tmp (id int)")).toEqual([]);
    expect(schemaChanges("select * from clientes")).toEqual([]);
    expect(schemaChanges("create index ix on t (c)")).toEqual([]);
    expect(schemaChanges("insert into t values (1)")).toEqual([]);
  });

  it("não confunde ponto e vírgula dentro de identificador entre aspas", () => {
    expect(schemaChanges('create table "a;b" (id int); drop table x')).toEqual([
      { op: "create", kind: "table", name: "a;b" },
      { op: "drop", kind: "table", name: "x" },
    ]);
  });
});
