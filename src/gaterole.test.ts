import { describe, it, expect, vi } from "vitest";
import {
  applyRoleGate, cleanupStatements, gateFromConnection, generatePassword, maskPlan, planReadOnlyRole, prepareRoleGate, roleNameFor,
  planFor, rotateManagedRole, rotateStatement, supportsRoleGate, withMainDatabase, RoleGateError, SCHEMAS_QUERY, type RoleIO,
} from "./gaterole";
import type { ConnectionProfile, QueryOutcome } from "./types";

const fixed = (n: number) => new Uint8Array(n).map((_, i) => i);
const rs = (rows: string[][]): QueryOutcome => ({ result_sets: [{ columns: [], rows, truncated: false, affected_rows: null }], elapsed_ms: 1, messages: [], reconnected: false });

const pg: ConnectionProfile = {
  id: "p1", name: "loja", driver: "postgres", host: "db", port: 5432, user: "admin", password: "", database: "loja",
  tls: "verifyfull", environment: "production", ssh: { host: "b", port: 22, user: "x" }, options: { isolation: "SERIALIZABLE", token: "x" },
};

const mkIO = (over: Partial<RoleIO> = {}): RoleIO & { ran: string[] } => {
  const ran: string[] = [];
  return {
    ran,
    getSecret: async () => "senha-do-admin",
    openSession: vi.fn(async () => "s1"),
    closeSession: vi.fn(async () => {}),
    exec: vi.fn(async (_s: string, sql: string) => {
      ran.push(sql);
      if (sql === SCHEMAS_QUERY) return rs([["public"], ["vendas"]]);
      return rs([]);
    }),
    saveGate: vi.fn(async () => {}),
    test: vi.fn(async () => ({ elapsed_ms: 12 })),
    ...over,
  };
};

describe("gaterole — SQL", () => {
  it("senha e nome do papel: tamanho, alfabeto e limite do MySQL", () => {
    expect(generatePassword(fixed)).toMatch(/^[a-zA-Z2-9]{24}$/);
    expect(generatePassword(fixed)).not.toMatch(/['"\\0Ol1I]/);
    const r = roleNameFor("Análise de Vendas — Prod!!", fixed);
    expect(r).toMatch(/^belt_ro_analise_de_venda_[a-z]{4}$/);
    expect(roleNameFor("x".repeat(80), fixed).length).toBeLessThanOrEqual(32);
    expect(roleNameFor("???", fixed)).toMatch(/^belt_ro_gate_/);
  });

  it("PostgreSQL: papel sem privilégios, somente-leitura por padrão, SELECT por schema e nada de escrita", () => {
    const p = planReadOnlyRole("postgres", { role: "belt_ro_x", password: "pw", database: "loja", schemas: ["public", "vendas"] });
    const sql = p.statements.join("\n");
    expect(p.statements[0]).toBe(`CREATE ROLE "belt_ro_x" LOGIN PASSWORD 'pw' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
    expect(sql).toContain(`ALTER ROLE "belt_ro_x" SET default_transaction_read_only = on`);
    expect(sql).toContain(`GRANT CONNECT ON DATABASE "loja"`);
    expect(sql).toContain(`GRANT SELECT ON ALL TABLES IN SCHEMA "vendas"`);
    expect(sql).toContain(`ALTER DEFAULT PRIVILEGES IN SCHEMA "public" GRANT SELECT ON TABLES`);
    expect(sql).not.toMatch(/INSERT|UPDATE|DELETE|ALL PRIVILEGES/);
    expect(p.cleanup).toEqual([`DROP OWNED BY "belt_ro_x"`, `DROP ROLE IF EXISTS "belt_ro_x"`]);
  });

  it("MySQL: usuário com SELECT/SHOW VIEW só no banco da conexão", () => {
    const p = planReadOnlyRole("mysql", { role: "belt_ro_x", password: "pw", database: "loja" });
    expect(p.statements).toEqual([
      "CREATE USER 'belt_ro_x'@'%' IDENTIFIED BY 'pw'",
      "GRANT SELECT, SHOW VIEW ON `loja`.* TO 'belt_ro_x'@'%'",
    ]);
    expect(p.cleanup).toEqual(["DROP USER IF EXISTS 'belt_ro_x'@'%'"]);
  });

  it("identificadores e literais são escapados (banco com aspas não quebra o SQL)", () => {
    const p = planReadOnlyRole("postgres", { role: "r", password: "p", database: 'a"b', schemas: ['s"x'] });
    expect(p.statements.join("\n")).toContain('"a""b"');
    expect(p.statements.join("\n")).toContain('"s""x"');
  });

  it("maskPlan esconde a senha; outros engines recusam", () => {
    const p = planReadOnlyRole("mysql", { role: "r", password: "segredo123", database: "d" });
    expect(maskPlan(p, "segredo123").join("")).not.toContain("segredo123");
    expect(maskPlan(p, "segredo123")[0]).toContain("••••");
    expect(() => planReadOnlyRole("redis", { role: "r", password: "p", database: "d" })).toThrow();
  });

  it("gateFromConnection: mesmo destino, usuário novo, só-leitura, sem opção sensível", () => {
    const g = gateFromConnection(pg, " loja-leitura ", "", "belt_ro_x");
    expect(g).toMatchObject({ name: "loja-leitura", user: "belt_ro_x", host: "db", database: "loja", writes: "block", environment: "production" });
    expect(g.options).toEqual({ isolation: "SERIALIZABLE" });
    expect(g.id).not.toBe(pg.id);
    expect(JSON.stringify(g)).not.toContain('"admin"'); // o login do admin não vai para o Gate
    expect(g.managed).toEqual({ adminProfileId: "p1", role: "belt_ro_x", database: "loja" });
  });
});

describe("gaterole — orquestração", () => {
  it("prepara (nada criado ainda), aplica, grava o Gate com a senha gerada e testa o login novo", async () => {
    const io = mkIO();
    const prep = await prepareRoleGate(pg, "loja-leitura", io, fixed);
    expect(io.ran[0]).toBe(SCHEMAS_QUERY); // leu os schemas (e a lista de bancos, só para oferecer)
    expect(io.ran.every((q) => q.trim().toLowerCase().startsWith("select"))).toBe(true);
    expect(prep.plan.statements.some((s) => s.includes('SCHEMA "vendas"'))).toBe(true);
    const antes = io.ran.length;
    const out = await applyRoleGate(prep, "loja-leitura", "desc", io);
    expect(io.ran.length - antes).toBe(prep.plan.statements.length);
    expect(io.saveGate).toHaveBeenCalledWith(expect.objectContaining({ user: prep.role, writes: "block" }), prep.password);
    expect(io.test).toHaveBeenCalledWith(expect.objectContaining({ user: prep.role, password: prep.password }));
    expect(out.verifyError).toBeNull();
    expect(io.closeSession).toHaveBeenCalledTimes(1);
  });

  it("falha no meio: desfaz, fecha a sessão, NÃO grava o Gate e não vaza a senha na mensagem", async () => {
    const io = mkIO();
    const prep = await prepareRoleGate(pg, "g", io, fixed);
    let n = 0;
    io.exec = vi.fn(async (_s, sql) => {
      io.ran.push(sql);
      if (++n === 3) throw new Error("permission denied");
      return rs([]);
    });
    const err = await applyRoleGate(prep, "g", "", io).catch((e) => e);
    expect(err).toBeInstanceOf(RoleGateError);
    expect(err.code).toBe("step");
    expect(err.cleanedUp).toBe(true);
    expect(err.message).toContain("permission denied");
    expect(err.message).not.toContain(prep.password);
    expect(io.ran.slice(-2)).toEqual(prep.plan.cleanup);
    expect(io.saveGate).not.toHaveBeenCalled();
    expect(io.closeSession).toHaveBeenCalledTimes(1);
  });

  it("PostgreSQL sem banco no perfil: o Gate fica no banco efetivo (onde os GRANTs valem), não «sem banco fixo»", async () => {
    const io = mkIO();
    io.exec = vi.fn(async (_s: string, sql: string) => {
      if (sql === SCHEMAS_QUERY) return rs([["public"]]);
      if (sql === "select current_database()") return rs([["postgres"]]);
      return rs([]);
    });
    const prep = await prepareRoleGate({ ...pg, database: undefined }, "g", io, fixed);
    await applyRoleGate(prep, "g", "", io, { extraDatabases: ["demo_rh"] });
    expect(io.saveGate).toHaveBeenCalledWith(
      expect.objectContaining({ database: "postgres", databases: ["demo_rh"], managed: expect.objectContaining({ database: "postgres" }) }),
      prep.password,
    );
  });

  it("o login novo não conecta: o Gate fica criado e o aviso volta", async () => {
    const io = mkIO({ test: async () => { throw new Error("pg_hba.conf rejects"); } });
    const prep = await prepareRoleGate(pg, "g", io, fixed);
    const out = await applyRoleGate(prep, "g", "", io);
    expect(out.verifyError).toContain("pg_hba");
    expect(io.saveGate).toHaveBeenCalled();
  });

  it("recusa conexão somente-leitura e Keychain negado — antes de abrir sessão", async () => {
    const io = mkIO({ getSecret: async () => { throw new Error("denied"); } });
    await expect(prepareRoleGate({ ...pg, readOnly: true }, "g", io)).rejects.toMatchObject({ code: "readOnlyConn" });
    await expect(prepareRoleGate(pg, "g", io)).rejects.toMatchObject({ code: "keychain" });
    expect(io.openSession).not.toHaveBeenCalled();
  });

  it("falha ao listar schemas fecha a sessão (sem vazar conexão)", async () => {
    const io = mkIO({ exec: async () => { throw new Error("boom"); } });
    await expect(prepareRoleGate(pg, "g", io)).rejects.toThrow("boom");
    expect(io.closeSession).toHaveBeenCalledTimes(1);
  });
});

describe("gaterole — SQL Server, ClickHouse e troca de senha", () => {
  it("os 4 engines de vitrine têm plano; os outros não", () => {
    for (const d of ["postgres", "mysql", "sqlserver", "clickhouse"] as const) expect(supportsRoleGate(d), d).toBe(true);
    for (const d of ["sqlite", "mongodb", "redis", "kafka", "dynamodb", "mcp", "doris"] as const) expect(supportsRoleGate(d), d).toBe(false);
  });

  it("SQL Server: login sem vencimento, usuário no banco e db_datareader (sem escrita)", () => {
    const p = planReadOnlyRole("sqlserver", { role: "belt_ro_x", password: "pw", database: "loja" });
    expect(p.statements).toEqual([
      "CREATE LOGIN [belt_ro_x] WITH PASSWORD = 'pw', CHECK_EXPIRATION = OFF",
      "USE [loja]",
      "CREATE USER [belt_ro_x] FOR LOGIN [belt_ro_x]",
      "ALTER ROLE db_datareader ADD MEMBER [belt_ro_x]",
    ]);
    expect(p.statements.join("\n")).not.toMatch(/db_datawriter|db_owner|sysadmin/);
    expect(p.cleanup).toEqual([
      "USE [loja]",
      "DROP USER IF EXISTS [belt_ro_x]",
      "IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = 'belt_ro_x') DROP LOGIN [belt_ro_x]",
    ]);
  });

  it("ClickHouse: usuário readonly=2 com SELECT só no banco (ou em tudo, sem banco)", () => {
    const p = planReadOnlyRole("clickhouse", { role: "belt_ro_x", password: "pw", database: "loja" });
    expect(p.statements).toEqual([
      "CREATE USER `belt_ro_x` IDENTIFIED WITH sha256_password BY 'pw' SETTINGS readonly = 2",
      "GRANT SELECT ON `loja`.* TO `belt_ro_x`",
    ]);
    expect(planReadOnlyRole("clickhouse", { role: "r", password: "p", database: "" }).statements[1]).toBe("GRANT SELECT ON *.* TO `r`");
    expect(p.cleanup).toEqual(["DROP USER IF EXISTS `belt_ro_x`"]);
  });

  it("senha com aspas é escapada em todos os engines (nunca quebra o literal)", () => {
    for (const d of ["postgres", "mysql", "sqlserver", "clickhouse"] as const) {
      expect(rotateStatement(d, "r", "a'b"), d).toContain("'a''b'");
    }
  });

  it("MySQL/SQL Server sem banco na conexão: o banco principal vem da lista do servidor e pode ser trocado", async () => {
    const io = mkIO({ exec: vi.fn(async () => rs([["demo_loja"], ["demo_rh"], ["vendas"]])) });
    for (const driver of ["mysql", "sqlserver"] as const) {
      const prep = await prepareRoleGate({ ...pg, driver, database: "" }, "g", io, fixed);
      expect(prep.database).toBe("demo_loja");
      expect(prep.databaseChoices).toEqual(["demo_loja", "demo_rh", "vendas"]);
      expect(prep.available).toEqual(["demo_rh", "vendas"]);
      const other = withMainDatabase(prep, "vendas");
      expect(other.database).toBe("vendas");
      expect(other.available).toEqual(["demo_loja", "demo_rh"]);
      expect(planFor(other).statements.join("\n")).toContain("vendas");
    }
  });

  it("sem banco na conexão nem no servidor: «noDatabase» e a sessão é fechada", async () => {
    const io = mkIO({ exec: vi.fn(async () => rs([])) });
    await expect(prepareRoleGate({ ...pg, driver: "mysql", database: "" }, "g", io)).rejects.toMatchObject({ code: "noDatabase" });
    expect(io.closeSession).toHaveBeenCalled();
  });

  it("conexão com banco fixo não oferece troca do banco principal", async () => {
    const io = mkIO({ exec: vi.fn(async () => rs([["loja"], ["outra"]])) });
    const prep = await prepareRoleGate({ ...pg, driver: "mysql", database: "loja" }, "g", io, fixed);
    expect(prep.databaseChoices).toBeUndefined();
    expect(prep.available).toEqual(["outra"]);
  });

  it("o Gate guarda o banco do administrador para o cleanup do SQL Server", () => {
    const g = gateFromConnection({ ...pg, driver: "sqlserver", database: "loja" }, "g", "", "belt_ro_x");
    expect(g.managed).toEqual({ adminProfileId: "p1", role: "belt_ro_x", database: "loja" });
    expect(cleanupStatements("sqlserver", "r", "%", "loja")[0]).toBe("USE [loja]");
  });

  it("trocar a senha: muda no banco pela conexão de admin, grava a nova no Keychain e testa o login", async () => {
    const io = mkIO();
    const gate = gateFromConnection(pg, "loja-leitura", "", "belt_ro_x");
    const out = await rotateManagedRole({ ...gate, inheritedCredential: true }, pg, io, fixed);
    const pw = generatePassword(fixed);
    expect(io.ran).toEqual([rotateStatement("postgres", "belt_ro_x", pw)]);
    expect(io.saveGate).toHaveBeenCalledWith(expect.objectContaining({ inheritedCredential: undefined }), pw);
    expect(io.test).toHaveBeenCalledWith(expect.objectContaining({ user: "belt_ro_x", password: pw }));
    expect(out.verifyError).toBeNull();
    expect(io.closeSession).toHaveBeenCalledTimes(1);
  });

  it("trocar a senha: se o banco recusar, o Keychain NÃO muda; Gate sem usuário gerenciado recusa", async () => {
    const io = mkIO();
    io.exec = vi.fn(async () => { throw new Error("permission denied"); });
    const gate = gateFromConnection(pg, "g", "", "belt_ro_x");
    await expect(rotateManagedRole(gate, pg, io, fixed)).rejects.toMatchObject({ code: "step" });
    expect(io.saveGate).not.toHaveBeenCalled();
    expect(io.closeSession).toHaveBeenCalledTimes(1);
    await expect(rotateManagedRole({ ...gate, managed: undefined }, pg, mkIO())).rejects.toBeInstanceOf(RoleGateError);
  });
});

describe("gaterole — bancos extras e escrita", () => {
  it("PostgreSQL: bancos extras viram GRANT CONNECT + bloco por banco; leitura mantém read_only", () => {
    const plan = planReadOnlyRole("postgres", { role: "r", password: "pw", database: "a", extraDatabases: ["b", "a", "c"] });
    expect(plan.statements.filter((x) => x.startsWith("GRANT CONNECT"))).toHaveLength(3);
    expect(plan.statements.some((x) => x.includes("default_transaction_read_only"))).toBe(true);
    expect(plan.perDatabase?.map((d) => d.database)).toEqual(["b", "c"]);
    expect(maskPlan(plan, "pw").join("\n")).not.toContain("'pw'");
  });
  it("PostgreSQL com escrita: sem read_only e com DML", () => {
    const plan = planReadOnlyRole("postgres", { role: "r", password: "pw", database: "a", writable: true });
    expect(plan.statements.some((x) => x.includes("default_transaction_read_only"))).toBe(false);
    expect(plan.statements.some((x) => x.includes("INSERT, UPDATE, DELETE"))).toBe(true);
  });
  it("MySQL e SQL Server: um GRANT/USER por banco", () => {
    const my = planReadOnlyRole("mysql", { role: "r", password: "pw", database: "a", extraDatabases: ["b"], writable: true });
    expect(my.statements.filter((x) => x.startsWith("GRANT"))).toHaveLength(2);
    expect(my.statements.join(" ")).toContain("INSERT");
    const ms = planReadOnlyRole("sqlserver", { role: "r", password: "pw", database: "a", extraDatabases: ["b"], writable: true });
    expect(ms.statements.filter((x) => x.startsWith("CREATE USER"))).toHaveLength(2);
    expect(ms.statements.some((x) => x.includes("db_datawriter"))).toBe(true);
  });
});

describe("gateFromConnection — patch do modelo", () => {
  const base = { id: "p", name: "Loja", driver: "postgres", host: "h", port: 5432, user: "dev", password: "", database: "d", tls: "disable" } as ConnectionProfile;
  it("aplica limites e tempo do modelo sobre o Gate", () => {
    const g = gateFromConnection(base, "g", "", "role", { patch: { maxQueriesPerHour: 100, timeoutSecs: 30 } });
    expect(g.maxQueriesPerHour).toBe(100);
    expect(g.timeoutSecs).toBe(30);
    expect(g.managed?.role).toBe("role");
  });
  it("sem patch não define limites", () => {
    const g = gateFromConnection(base, "g", "", "role");
    expect(g.maxQueriesPerHour).toBeUndefined();
    expect(g.writes).toBe("block");
  });
  it("o patch não derruba a política escolhida", () => {
    expect(gateFromConnection(base, "g", "", "role", { writes: "approve", patch: { timeoutSecs: 30 } }).writes).toBe("approve");
  });
});
