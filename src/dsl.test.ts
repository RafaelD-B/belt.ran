import { describe, expect, it } from "vitest";
import { parseDsl, translateDsl } from "./dsl";

describe("parseDsl — reconhece só find/count", () => {
  it("SQL normal passa direto (null)", () => {
    expect(parseDsl("SELECT * FROM pedidos")).toBeNull();
    expect(parseDsl("count(*) as n")).toBeNull(); // count( sem espaço não é DSL
    expect(parseDsl("update x set a=1")).toBeNull();
  });
  it("find simples", () => {
    const p = parseDsl("find pedidos")!;
    expect(p.verb).toBe("find");
    expect(p.table).toBe("pedidos");
    expect(p.conds).toEqual([]);
  });
});

describe("translateDsl → SQL", () => {
  it("find com where/order/limit (Postgres)", () => {
    expect(translateDsl("find pedidos where status = pago order by criado_em desc limit 20", "postgres")).toBe(
      "SELECT * FROM pedidos WHERE status = 'pago' ORDER BY criado_em DESC LIMIT 20;",
    );
  });
  it("bareword vira string, número fica número, and encadeia", () => {
    expect(translateDsl("find users where age >= 30 and active = true", "mysql")).toBe(
      "SELECT * FROM users WHERE age >= 30 AND active = true;",
    );
  });
  it("SQL Server usa TOP em vez de LIMIT", () => {
    expect(translateDsl("find pedidos where total > 100 limit 5", "sqlserver")).toBe(
      "SELECT TOP 5 * FROM pedidos WHERE total > 100;",
    );
  });
  it("like vira LIKE %…% e in vira lista", () => {
    expect(translateDsl("find clientes where nome like joao", "postgres")).toBe(
      "SELECT * FROM clientes WHERE nome LIKE '%joao%';",
    );
    expect(translateDsl("find pedidos where status in (pago, enviado)", "postgres")).toBe(
      "SELECT * FROM pedidos WHERE status IN ('pago', 'enviado');",
    );
  });
  it("count vira COUNT(*)", () => {
    expect(translateDsl("count pedidos where status = pago", "postgres")).toBe(
      "SELECT COUNT(*) AS total FROM pedidos WHERE status = 'pago';",
    );
  });
  it("!= vira <> e aspas explícitas são respeitadas", () => {
    expect(translateDsl("find x where nome != 'a b'", "postgres")).toBe(
      "SELECT * FROM x WHERE nome <> 'a b';",
    );
  });
  it("escapa aspas simples no valor", () => {
    expect(translateDsl("find x where nome = O'Brien", "postgres")).toBe(
      "SELECT * FROM x WHERE nome = 'O''Brien';",
    );
  });
});

describe("translateDsl → MongoDB", () => {
  it("find vira db.coll.find(...).sort().limit()", () => {
    expect(translateDsl("find pedidos where status = pago order by criado_em desc limit 20", "mongodb")).toBe(
      'db.pedidos.find({"status":"pago"}).sort({"criado_em":-1}).limit(20)',
    );
  });
  it("operadores viram $gt/$in/$regex", () => {
    expect(translateDsl("find users where age > 30 and role in (admin, dev)", "mongodb")).toBe(
      'db.users.find({"age":{"$gt":30},"role":{"$in":["admin","dev"]}})',
    );
    expect(translateDsl("find c where nome like ana", "mongodb")).toBe(
      'db.c.find({"nome":{"$regex":"ana","$options":"i"}})',
    );
  });
  it("count vira countDocuments", () => {
    expect(translateDsl("count pedidos where status = pago", "mongodb")).toBe(
      'db.pedidos.countDocuments({"status":"pago"})',
    );
  });
});

describe("translateDsl — passa direto quando não aplica", () => {
  it("Kafka tem DSL própria → null", () => {
    expect(translateDsl("find pedidos", "kafka")).toBeNull();
  });
  it("não-DSL → null (roda o SQL original)", () => {
    expect(translateDsl("SELECT 1", "postgres")).toBeNull();
  });
});
