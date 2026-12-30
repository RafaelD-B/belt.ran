import { describe, it, expect } from "vitest";
import { applyScript, appliesOneByOne, buildDml, matchCountQuery, transactionFor } from "./griddml";

const src = { namespace: "main", table: "customers" };
const upd = [{ pk: [{ col: "id", value: "2" }], set: [{ col: "name", value: "O'Neil" }] }];

describe("edição em linha: transação por engine", () => {
  it("SQLite abre com BEGIN (START TRANSACTION é erro de sintaxe no SQLite)", () => {
    expect(transactionFor("sqlite")).toEqual({ begin: "BEGIN;", commit: "COMMIT;" });
  });
  it("SQL Server usa BEGIN/COMMIT TRANSACTION", () => {
    expect(transactionFor("sqlserver")).toEqual({
      begin: "BEGIN TRANSACTION;",
      commit: "COMMIT TRANSACTION;",
    });
  });
  it("Postgres BEGIN; MySQL/Doris START TRANSACTION", () => {
    expect(transactionFor("postgres").begin).toBe("BEGIN;");
    expect(transactionFor("mysql").begin).toBe("START TRANSACTION;");
    expect(transactionFor("doris").begin).toBe("START TRANSACTION;");
  });
  it("o script do Aplicar envolve os statements", () => {
    expect(applyScript("sqlite", ["UPDATE x SET a = 1;"])).toBe("BEGIN;\nUPDATE x SET a = 1;\nCOMMIT;");
  });
});

describe("edição em linha: DML por dialeto", () => {
  it("SQL Server cita com [colchetes] (crase é inválida em T-SQL)", () => {
    expect(buildDml("sqlserver", { namespace: "dbo", table: "t" }, upd, [], [])).toEqual([
      "UPDATE [dbo].[t] SET [name] = 'O''Neil' WHERE [id] = '2';",
    ]);
  });
  it("Postgres usa aspas duplas; SQLite/MySQL crase", () => {
    expect(buildDml("postgres", src, upd, [], [])[0]).toBe(
      `UPDATE "main"."customers" SET "name" = 'O''Neil' WHERE "id" = '2';`,
    );
    expect(buildDml("sqlite", src, upd, [], [])[0]).toBe(
      "UPDATE `main`.`customers` SET `name` = 'O''Neil' WHERE `id` = '2';",
    );
  });
  it("escapa o delimitador embutido no nome da coluna", () => {
    const u = [{ pk: [{ col: "i]d", value: "1" }], set: [{ col: "a", value: null }] }];
    expect(buildDml("sqlserver", { namespace: "dbo", table: "t" }, u, [], [])[0]).toBe(
      "UPDATE [dbo].[t] SET [a] = NULL WHERE [i]]d] = '1';",
    );
  });
  it("INSERT, UPDATE e DELETE nessa ordem; chave NULL vira IS NULL", () => {
    const out = buildDml(
      "postgres",
      src,
      upd,
      [[{ col: "id", value: null }]],
      [[{ col: "name", value: "Zé" }]],
    );
    expect(out[0]).toMatch(/^INSERT INTO "main"\."customers" \("name"\) VALUES \('Zé'\);$/);
    expect(out[1]).toMatch(/^UPDATE /);
    expect(out[2]).toBe(`DELETE FROM "main"."customers" WHERE "id" IS NULL;`);
  });
});

describe("edição em linha: ClickHouse", () => {
  it("UPDATE vira mutação síncrona, DELETE leve, INSERT normal", () => {
    const out = buildDml(
      "clickhouse",
      { namespace: "analytics", table: "eventos" },
      [{ pk: [{ col: "id", value: "7" }, { col: "n", value: null }], set: [{ col: "name", value: "B2" }] }],
      [[{ col: "id", value: "8" }]],
      [[{ col: "id", value: "9" }, { col: "name", value: "Zé" }]],
    );
    expect(out).toEqual([
      "INSERT INTO `analytics`.`eventos` (`id`, `name`) VALUES ('9', 'Zé');",
      "ALTER TABLE `analytics`.`eventos` UPDATE `name` = 'B2' WHERE `id` = '7' AND `n` IS NULL SETTINGS mutations_sync = 2;",
      "DELETE FROM `analytics`.`eventos` WHERE `id` = '8';",
    ]);
  });

  it("aplica um a um e conta as linhas que a chave casa", () => {
    expect(appliesOneByOne("clickhouse")).toBe(true);
    expect(appliesOneByOne("postgres")).toBe(false);
    expect(
      matchCountQuery("clickhouse", { namespace: "default", table: "t" }, [
        { col: "id", value: "2" },
        { col: "n", value: null },
      ]),
    ).toBe("SELECT count() FROM `default`.`t` WHERE `id` = '2' AND `n` IS NULL");
  });
});
