import { describe, expect, it } from "vitest";
import { afterValue, diffRows, parseSimpleWrite, previewQueries } from "./writepreview";

describe("parseSimpleWrite — UPDATE", () => {
  it("update com where", () => {
    expect(parseSimpleWrite("UPDATE users SET name = 'Ana' WHERE id = 1")).toEqual({
      kind: "update", table: "users", where: "id = 1", sets: [{ col: "name", expr: "'Ana'" }],
    });
  });
  it("update sem where atinge a tabela toda", () => {
    expect(parseSimpleWrite("update t set a = 1")!.where).toBeUndefined();
  });
  it("várias colunas, com vírgula dentro de função e de texto", () => {
    const w = parseSimpleWrite("update t set a = coalesce(b, 0), c = 'x,y' where id = 2")!;
    expect(w.sets).toEqual([{ col: "a", expr: "coalesce(b, 0)" }, { col: "c", expr: "'x,y'" }]);
  });
  it("tabela qualificada e entre aspas", () => {
    expect(parseSimpleWrite('update "public"."users" set a = 1 where id = 1')!.table).toBe('"public"."users"');
    expect(parseSimpleWrite("update `db`.`t` set a = 1")!.table).toBe("`db`.`t`");
  });
  it("ponto e vírgula final é aceito", () => expect(parseSimpleWrite("update t set a = 1 where id = 1;")).not.toBeNull());
  it("where com subconsulta que tem FROM dentro de parênteses é aceito", () => {
    expect(parseSimpleWrite("update t set a = 1 where id in (select id from u where x = 1)")!.where).toContain("select id from u");
  });
  it.each([
    "update t set a = 1 from u where t.id = u.id",
    "update t set a = 1 where id = 1 returning *",
    "update t set a = 1 order by id limit 3",
    "update t join u on t.id = u.id set t.a = 1",
    "update t set a = 1 where",
  ])("forma complexa vira null: %s", (sql) => expect(parseSimpleWrite(sql)).toBeNull());
});

describe("parseSimpleWrite — DELETE e INSERT", () => {
  it("delete com where", () => expect(parseSimpleWrite("delete from t where id < 10")).toEqual({ kind: "delete", table: "t", where: "id < 10" }));
  it("delete sem where", () => expect(parseSimpleWrite("DELETE FROM public.t")).toEqual({ kind: "delete", table: "public.t" }));
  it.each(["delete from t using u where t.id = u.id", "delete from t where id = 1 returning id", "delete from t limit 5", "delete from t order by id"])(
    "delete complexo vira null: %s",
    (sql) => expect(parseSimpleWrite(sql)).toBeNull(),
  );
  it("insert reconhece a tabela", () => expect(parseSimpleWrite("insert into audit (a) values (1)")).toEqual({ kind: "insert", table: "audit" }));
  it("mais de um statement vira null", () => {
    expect(parseSimpleWrite("update t set a = 1; delete from t")).toBeNull();
    expect(parseSimpleWrite("delete from a; delete from b;")).toBeNull();
  });
  it("ponto e vírgula dentro de texto não conta como outro statement", () => {
    expect(parseSimpleWrite("update t set a = 'x;y' where id = 1")).not.toBeNull();
  });
  it("outras instruções e texto vazio", () => {
    expect(parseSimpleWrite("drop table t")).toBeNull();
    expect(parseSimpleWrite("select * from t")).toBeNull();
    expect(parseSimpleWrite("")).toBeNull();
  });
});

describe("previewQueries", () => {
  const w = parseSimpleWrite("update orders set status = 'x' where id = 5")!;
  it("conta com teto e amostra de 5 linhas", () => {
    const q = previewQueries("postgres", w)!;
    expect(q.count).toBe("SELECT COUNT(*) FROM (SELECT 1 FROM orders WHERE id = 5 LIMIT 10001) AS belt_preview");
    expect(q.sample).toBe("SELECT * FROM orders WHERE id = 5 LIMIT 5");
  });
  it("sem where, sem a cláusula", () => {
    expect(previewQueries("mysql", parseSimpleWrite("delete from t")!)!.sample).toBe("SELECT * FROM t LIMIT 5");
  });
  it("INSERT não tem prévia", () => expect(previewQueries("postgres", parseSimpleWrite("insert into t values (1)")!)).toBeNull());
  it("engines sem sessão somente-leitura no banco não têm prévia", () => {
    expect(previewQueries("sqlserver", w)).toBeNull();
    expect(previewQueries("doris", w)).toBeNull();
    expect(previewQueries("mongodb", w)).toBeNull();
  });
  it("sqlite e clickhouse têm", () => {
    expect(previewQueries("sqlite", w)).not.toBeNull();
    expect(previewQueries("clickhouse", w)).not.toBeNull();
  });
  it("o where do agente entra apenas dentro de SELECT (nunca como escrita)", () => {
    const q = previewQueries("postgres", parseSimpleWrite("delete from t where id = 1")!)!;
    for (const s of [q.count, q.sample]) expect(s.trimStart().toUpperCase().startsWith("SELECT")).toBe(true);
  });
});

describe("afterValue", () => {
  it.each([["NULL", "NULL", false], ["true", "true", false], ["42", "42", false], ["-3.5", "-3.5", false], ["'Ana'", "Ana", false], ["'d''água'", "d'água", false]])(
    "literal %s",
    (e, text, isExpr) => expect(afterValue(e)).toEqual({ text, isExpr }),
  );
  it("expressão fica como está", () => expect(afterValue("price * 1.1")).toEqual({ text: "price * 1.1", isExpr: true }));
  it("função é expressão", () => expect(afterValue("now()").isExpr).toBe(true));
});

describe("diffRows", () => {
  const w = parseSimpleWrite("update users set status = 'inactive', score = score + 1 where active")!;
  it("antes → depois só das colunas atribuídas", () => {
    const d = diffRows(w, ["id", "status", "score"], [["1", "active", "5"], ["2", null, "7"]]);
    expect(d[0]).toEqual([
      { col: "status", before: "active", after: "inactive", isExpr: false },
      { col: "score", before: "5", after: "score + 1", isExpr: true },
    ]);
    expect(d[1][0].before).toBeNull();
  });
  it("casa nomes de coluna sem aspas e sem caixa", () => {
    const d = diffRows(parseSimpleWrite('update t set "Name" = \'x\' where id = 1')!, ["name"], [["a"]]);
    expect(d[0][0].before).toBe("a");
  });
  it("coluna ausente da amostra é omitida", () => {
    expect(diffRows(w, ["id"], [["1"]])[0]).toEqual([]);
  });
  it("DELETE e INSERT não têm diff", () => {
    expect(diffRows(parseSimpleWrite("delete from t where id = 1")!, ["id"], [["1"]])).toEqual([]);
  });
});
