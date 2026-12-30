import { describe, expect, it } from "vitest";
import { countProbe } from "./blastradius";

describe("countProbe (raio de impacto)", () => {
  it("DELETE com WHERE → count com o mesmo filtro", () => {
    const p = countProbe("DELETE FROM users WHERE id = 5");
    expect(p).toMatchObject({
      kind: "delete",
      table: "users",
      countSql: "SELECT count(*) FROM users WHERE id = 5",
      scoped: true,
      exact: true,
    });
  });

  it("DELETE sem WHERE → conta a tabela inteira, scoped=false", () => {
    const p = countProbe("delete from logs");
    expect(p).toMatchObject({
      table: "logs",
      countSql: "SELECT count(*) FROM logs",
      scoped: false,
      exact: true,
    });
  });

  it("UPDATE com WHERE → count do alvo, ignora o SET", () => {
    const p = countProbe("UPDATE t SET a = 1, b = 'x' WHERE status = 'off'");
    expect(p?.countSql).toBe("SELECT count(*) FROM t WHERE status = 'off'");
    expect(p?.scoped).toBe(true);
  });

  it("UPDATE sem WHERE → tabela inteira", () => {
    const p = countProbe("UPDATE t SET a = 1");
    expect(p?.countSql).toBe("SELECT count(*) FROM t");
    expect(p?.scoped).toBe(false);
  });

  it("preserva schema e aspas no nome da tabela", () => {
    expect(countProbe('DELETE FROM "public"."my table" WHERE x=1')?.countSql).toBe(
      'SELECT count(*) FROM "public"."my table" WHERE x=1',
    );
    expect(countProbe("UPDATE app.orders SET n=1 WHERE n=0")?.table).toBe("app.orders");
    expect(countProbe("DELETE FROM `db`.`t` WHERE 1=1")?.table).toBe("`db`.`t`");
  });

  it("corta RETURNING/ORDER BY/LIMIT do filtro", () => {
    expect(countProbe("DELETE FROM t WHERE a=1 RETURNING id")?.countSql).toBe(
      "SELECT count(*) FROM t WHERE a=1",
    );
    expect(countProbe("DELETE FROM t WHERE a=1 ORDER BY id LIMIT 10")?.countSql).toBe(
      "SELECT count(*) FROM t WHERE a=1",
    );
  });

  it("não corta palavra-chave dentro de string literal", () => {
    const p = countProbe("UPDATE t SET x=1 WHERE note = 'order by hand'");
    expect(p?.countSql).toBe("SELECT count(*) FROM t WHERE note = 'order by hand'");
  });

  it("TRUNCATE → conta a tabela, não escopado", () => {
    const p = countProbe("TRUNCATE TABLE sessions");
    expect(p).toMatchObject({ kind: "truncate", table: "sessions", scoped: false, exact: true });
    expect(countProbe("truncate sessions")?.table).toBe("sessions");
  });

  it("marca exact=false quando há JOIN/USING/FROM extra", () => {
    expect(countProbe("DELETE FROM a USING b WHERE a.id=b.id")?.exact).toBe(false);
    expect(countProbe("UPDATE a SET x=1 FROM b WHERE a.id=b.id")?.exact).toBe(false);
    // DELETE multi-tabela do MySQL (DELETE t1 FROM …) não casa → null (aviso textual).
    expect(countProbe("DELETE t1 FROM t1 JOIN t2 ON t1.id=t2.id")).toBeNull();
  });

  it("marca exact=false para TRUNCATE de múltiplas tabelas", () => {
    expect(countProbe("TRUNCATE a, b")?.exact).toBe(false);
  });

  it("retorna null para não-escritas e SELECT", () => {
    expect(countProbe("SELECT * FROM t")).toBeNull();
    expect(countProbe("INSERT INTO t VALUES (1)")).toBeNull();
    expect(countProbe("")).toBeNull();
  });

  it("ignora comentários e ; final", () => {
    expect(countProbe("-- limpa\nDELETE FROM t WHERE a=1;")?.countSql).toBe(
      "SELECT count(*) FROM t WHERE a=1",
    );
  });
});
