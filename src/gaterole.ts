// «Gate a partir de uma conexão»: o belt.ran cria um USUÁRIO DE BANCO só com leitura (a barreira
// real, a do próprio banco) e um Gate que o usa, com a senha gerada indo direto para o Keychain.
// Lógica pura + orquestração com E/S injetada (testável sem banco nem Keychain).
// Engines: os 4 de vitrine (PostgreSQL, MySQL, SQL Server, ClickHouse).

import { gateAsProfile, gateSecretKey, type Gate, type GateWrites } from "./gates";
import { quote, quoteIdent } from "./sqlident";
import { sensitiveOptionKeys } from "./teams";
import type { QueryOutcome } from "./types";
import type { ConnectionProfile, DriverKind } from "./types";

/** Evento global: abre o assistente «gate só-leitura» (o menu da conexão dispara; detail = id da conexão). */
export const GATE_WIZARD_EVENT = "beltran:gate-wizard";

export const ROLE_ENGINES: DriverKind[] = ["postgres", "mysql", "sqlserver", "clickhouse"];
export const supportsRoleGate = (d: DriverKind) => ROLE_ENGINES.includes(d);

const ALFABETO = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Senha gerada: 24 caracteres sem ambíguos (sem aspas nem barras: vai dentro de um literal SQL). */
export function generatePassword(rnd: (n: number) => Uint8Array = randomBytes): string {
  let out = "";
  for (const b of rnd(24)) out += ALFABETO[b % ALFABETO.length];
  return out;
}

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

/** `belt_ro_<papel>_<4 letras>`: ASCII, ≤ 32 caracteres (limite do usuário no MySQL). */
export function roleNameFor(gateName: string, rnd: (n: number) => Uint8Array = randomBytes): string {
  const slug =
    gateName
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 16) || "gate";
  let suffix = "";
  for (const b of rnd(4)) suffix += ALFABETO[b % 24].toLowerCase();
  return `belt_ro_${slug}_${suffix}`;
}

export interface RolePlan {
  statements: string[];
  /** Desfaz o que `statements` tenha feito (melhor esforço, se algo falhar no meio). */
  cleanup: string[];
  /** PostgreSQL com bancos extras: o GRANT por schema só vale DENTRO de cada banco, então cada um
   *  precisa da própria sessão (nos outros engines tudo roda na sessão principal). */
  perDatabase?: Array<{ database: string; statements: string[]; cleanup: string[] }>;
}

export interface RolePlanInput {
  role: string;
  password: string;
  /** Banco da conexão (PostgreSQL: o `CONNECT`; MySQL: onde vale o `SELECT`). */
  database: string;
  /** PostgreSQL: schemas que o papel enxerga (todos os de usuário). */
  schemas?: string[];
  /** MySQL: parte do host do usuário. Padrão `%`. */
  host?: string;
  /** Outros bancos do MESMO servidor que o usuário também enxerga (o agente os escolhe com `database`). */
  extraDatabases?: string[];
  /** Usuário que também ESCREVE (INSERT/UPDATE/DELETE). Padrão: só leitura. */
  writable?: boolean;
}

/** Consulta que lista os schemas de usuário (PostgreSQL). MySQL não precisa. */
export const SCHEMAS_QUERY =
  "select nspname from pg_namespace where nspname not like 'pg\\_%' and nspname <> 'information_schema' order by 1";

/** SQL que remove o usuário (melhor esforço; também desfaz uma criação que falhou no meio).
 *  PostgreSQL: o `DROP OWNED BY` vale por banco — nos bancos extras ele roda na sessão de cada um (`perDatabase`). */
export function cleanupStatements(driver: DriverKind, role: string, host = "%", database?: string, extraDatabases: string[] = []): string[] {
  if (driver === "postgres") {
    const r = quoteIdent("postgres", role);
    return [`DROP OWNED BY ${r}`, `DROP ROLE IF EXISTS ${r}`];
  }
  if (driver === "mysql") return [`DROP USER IF EXISTS ${quote(role)}@${quote(host)}`];
  if (driver === "sqlserver") {
    const r = quoteIdent("sqlserver", role);
    return [
      ...[database, ...extraDatabases].filter((d): d is string => !!d).flatMap((d) => [`USE ${quoteIdent("sqlserver", d)}`, `DROP USER IF EXISTS ${r}`]),
      `IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = ${quote(role)}) DROP LOGIN ${r}`,
    ];
  }
  if (driver === "clickhouse") return [`DROP USER IF EXISTS ${quoteIdent("clickhouse", role)}`];
  throw new Error(`read-only role not supported for ${driver}`);
}

/** SQL que troca a senha do usuário que o belt.ran criou. */
export function rotateStatement(driver: DriverKind, role: string, password: string, host = "%"): string {
  if (driver === "postgres") return `ALTER ROLE ${quoteIdent("postgres", role)} PASSWORD ${quote(password)}`;
  if (driver === "mysql") return `ALTER USER ${quote(role)}@${quote(host)} IDENTIFIED BY ${quote(password)}`;
  if (driver === "sqlserver") return `ALTER LOGIN ${quoteIdent("sqlserver", role)} WITH PASSWORD = ${quote(password)}`;
  if (driver === "clickhouse") return `ALTER USER ${quoteIdent("clickhouse", role)} IDENTIFIED WITH sha256_password BY ${quote(password)}`;
  throw new Error(`read-only role not supported for ${driver}`);
}

/** PostgreSQL, num schema: leitura (e escrita se `w`), inclusive para tabelas FUTURAS de quem está rodando isto. */
function pgSchemaGrants(r: string, sc: string, w: boolean): string[] {
  const tab = w ? "SELECT, INSERT, UPDATE, DELETE" : "SELECT";
  const st = [
    `GRANT USAGE ON SCHEMA ${sc} TO ${r}`,
    `GRANT ${tab} ON ALL TABLES IN SCHEMA ${sc} TO ${r}`,
    // tabelas FUTURAS criadas por quem está rodando isto (o padrão do PostgreSQL é por criador)
    `ALTER DEFAULT PRIVILEGES IN SCHEMA ${sc} GRANT ${tab} ON TABLES TO ${r}`,
  ];
  if (w) {
    st.push(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA ${sc} TO ${r}`);
    st.push(`ALTER DEFAULT PRIVILEGES IN SCHEMA ${sc} GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${r}`);
  }
  return st;
}

/** PostgreSQL, num banco EXTRA: o mesmo, mas descobrindo os schemas ali dentro (sem listá-los antes). */
function pgAllSchemasBlock(role: string, w: boolean): string {
  const tab = w ? "SELECT, INSERT, UPDATE, DELETE" : "SELECT";
  const seq = w
    ? ` EXECUTE format('GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA %I TO %I', s, ${quote(role)});` +
      ` EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO %I', s, ${quote(role)});`
    : "";
  return (
    `DO $$ DECLARE s text; BEGIN FOR s IN SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' LOOP ` +
    `EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', s, ${quote(role)}); ` +
    `EXECUTE format('GRANT ${tab} ON ALL TABLES IN SCHEMA %I TO %I', s, ${quote(role)}); ` +
    `EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT ${tab} ON TABLES TO %I', s, ${quote(role)});${seq} ` +
    `END LOOP; END $$`
  );
}

/** Plano do usuário do Gate: só leitura por padrão; `writable` acrescenta DML; `extraDatabases` dá acesso a outros bancos. */
export function planReadOnlyRole(driver: DriverKind, i: RolePlanInput): RolePlan {
  const w = !!i.writable;
  const extras = [...new Set(i.extraDatabases ?? [])].filter((d) => d && d !== i.database);
  if (driver === "postgres") {
    const r = quoteIdent("postgres", i.role);
    const st = [`CREATE ROLE ${r} LOGIN PASSWORD ${quote(i.password)} NOSUPERUSER NOCREATEDB NOCREATEROLE`];
    // defesa em profundidade (só leitura): mesmo que alguém dê um GRANT a mais, a sessão nasce somente-leitura
    if (!w) st.push(`ALTER ROLE ${r} SET default_transaction_read_only = on`);
    for (const db of [i.database, ...extras]) st.push(`GRANT CONNECT ON DATABASE ${quoteIdent("postgres", db)} TO ${r}`);
    for (const s of i.schemas ?? ["public"]) st.push(...pgSchemaGrants(r, quoteIdent("postgres", s), w));
    return {
      statements: st,
      cleanup: cleanupStatements("postgres", i.role),
      perDatabase: extras.length
        ? extras.map((database) => ({ database, statements: [pgAllSchemasBlock(i.role, w)], cleanup: [`DROP OWNED BY ${r}`] }))
        : undefined,
    };
  }
  if (driver === "mysql") {
    const u = `${quote(i.role)}@${quote(i.host ?? "%")}`;
    const priv = w ? "SELECT, SHOW VIEW, INSERT, UPDATE, DELETE" : "SELECT, SHOW VIEW";
    return {
      statements: [
        `CREATE USER ${u} IDENTIFIED BY ${quote(i.password)}`,
        ...[i.database, ...extras].map((db) => `GRANT ${priv} ON ${quoteIdent("mysql", db)}.* TO ${u}`),
      ],
      cleanup: cleanupStatements("mysql", i.role, i.host),
    };
  }
  if (driver === "sqlserver") {
    const r = quoteIdent("sqlserver", i.role);
    const perDb = (db: string) => [
      `USE ${quoteIdent("sqlserver", db)}`,
      `CREATE USER ${r} FOR LOGIN ${r}`,
      // db_datareader = SELECT em todas as tabelas e views (inclusive as futuras)
      `ALTER ROLE db_datareader ADD MEMBER ${r}`,
      ...(w ? [`ALTER ROLE db_datawriter ADD MEMBER ${r}`] : []),
    ];
    return {
      statements: [
        // CHECK_EXPIRATION OFF: a senha gerada não pode «vencer» e derrubar o agente sem aviso
        `CREATE LOGIN ${r} WITH PASSWORD = ${quote(i.password)}, CHECK_EXPIRATION = OFF`,
        ...[i.database, ...extras].flatMap(perDb),
      ],
      cleanup: cleanupStatements("sqlserver", i.role, "%", i.database, extras),
    };
  }
  if (driver === "clickhouse") {
    const u = quoteIdent("clickhouse", i.role);
    const priv = w ? "SELECT, INSERT, ALTER UPDATE, ALTER DELETE" : "SELECT";
    const target = (db: string) => (db ? `${quoteIdent("clickhouse", db)}.*` : "*.*");
    return {
      statements: [
        // readonly=2 (só leitura): leitura apenas, mas deixa o cliente ajustar configurações da própria sessão
        `CREATE USER ${u} IDENTIFIED WITH sha256_password BY ${quote(i.password)}${w ? "" : " SETTINGS readonly = 2"}`,
        ...[i.database, ...extras].map((db) => `GRANT ${priv} ON ${target(db)} TO ${u}`),
      ],
      cleanup: cleanupStatements("clickhouse", i.role),
    };
  }
  throw new Error(`read-only role not supported for ${driver}`);
}

/** O mesmo SQL para mostrar ao usuário, sem a senha (os bancos extras do PostgreSQL vêm com um rótulo). */
export function maskPlan(plan: RolePlan, password: string): string[] {
  const hide = (x: string) => x.split(quote(password)).join("'••••••••'");
  return [
    ...plan.statements.map(hide),
    ...(plan.perDatabase ?? []).flatMap((d) => [`-- in database ${d.database}:`, ...d.statements.map(hide)]),
  ];
}

/** Gate com o MESMO destino da conexão, mas com o usuário recém-criado. `databases` = bancos extras que o
 *  agente pode escolher; `writes` = a política de escrita escolhida no assistente (padrão: só leitura). */
export function gateFromConnection(
  p: ConnectionProfile,
  name: string,
  description: string,
  role: string,
  opts: { databases?: string[]; writes?: GateWrites; patch?: Partial<Gate> } = {},
): Gate {
  const drop = sensitiveOptionKeys(p.driver, p.options ?? {});
  const options: Record<string, string> = {};
  for (const [k, v] of Object.entries(p.options ?? {})) if (!drop.has(k)) options[k] = v;
  const databases = opts.databases?.length ? opts.databases : undefined;
  return {
    id: crypto.randomUUID(),
    name: name.trim(),
    description: description.trim() || undefined,
    driver: p.driver,
    host: p.host,
    port: p.port,
    user: role,
    database: p.database,
    databases,
    tls: p.tls,
    ssh: p.ssh,
    options,
    environment: p.environment,
    writes: opts.writes ?? "block",
    managed: { adminProfileId: p.id, role, database: p.database?.trim() || undefined, databases },
    ...opts.patch,
  };
}

// ---- orquestração ------------------------------------------------------------

export interface RoleIO {
  getSecret: (profileId: string) => Promise<string>;
  openSession: (profile: ConnectionProfile) => Promise<string>;
  closeSession: (sessionId: string) => Promise<void>;
  exec: (sessionId: string, sql: string) => Promise<QueryOutcome>;
  saveGate: (gate: Gate, password: string) => Promise<void>;
  test: (profile: ConnectionProfile) => Promise<{ elapsed_ms: number }>;
}

export class RoleGateError extends Error {
  constructor(
    public code: "readOnlyConn" | "keychain" | "noDatabase" | "step",
    message: string,
    public cleanedUp = false,
  ) {
    super(message);
  }
}

/** Passo 1: abre a sessão do dev, lista os schemas e os bancos e monta o plano (ainda NADA foi criado). */
export interface Prepared {
  session: string;
  profile: ConnectionProfile;
  role: string;
  password: string;
  /** Banco da conexão (o efetivo: no PostgreSQL sem banco no perfil, o que o servidor devolveu). */
  database: string;
  /** PostgreSQL: schemas do banco principal. */
  schemas?: string[];
  /** Outros bancos do servidor, para o usuário escolher quais o agente poderá usar. */
  available: string[];
  /** Conexão sem banco fixo (MySQL/SQL Server ligados só no servidor): o banco principal é escolhido
   *  na revisão entre estes (`database` começa no primeiro). Ausente = o banco veio da conexão. */
  databaseChoices?: string[];
  /** Plano só-leitura sem bancos extras (o ponto de partida; `planFor` refaz conforme as escolhas). */
  plan: RolePlan;
}

/** Troca o banco principal (conexão sem banco fixo): os demais viram as opções de «outros bancos». Puro. */
export function withMainDatabase(prep: Prepared, database: string): Prepared {
  const choices = prep.databaseChoices ?? [prep.database, ...prep.available];
  return { ...prep, database, available: choices.filter((d) => d !== database) };
}

/** Plano conforme as escolhas da revisão (política de escrita e bancos extras). Puro. */
export function planFor(prep: Prepared, o: { extraDatabases?: string[]; writable?: boolean } = {}): RolePlan {
  return planReadOnlyRole(prep.profile.driver, {
    role: prep.role,
    password: prep.password,
    database: prep.database,
    schemas: prep.schemas,
    extraDatabases: o.extraDatabases,
    writable: o.writable,
  });
}

/** Lista os bancos do servidor (sem os de sistema). Falha de permissão = lista vazia (o recurso é opcional). */
const DATABASES_QUERY: Partial<Record<DriverKind, string>> = {
  postgres: "select datname from pg_database where datallowconn and not datistemplate order by 1",
  mysql: "select schema_name from information_schema.schemata where schema_name not in ('information_schema','mysql','performance_schema','sys') order by 1",
  sqlserver: "select name from sys.databases where database_id > 4 and state_desc = 'ONLINE' order by 1",
  clickhouse: "select name from system.databases where name not in ('system','information_schema','INFORMATION_SCHEMA') order by 1",
};

export async function prepareRoleGate(
  profile: ConnectionProfile,
  gateName: string,
  io: RoleIO,
  rnd?: (n: number) => Uint8Array,
): Promise<Prepared> {
  if (!supportsRoleGate(profile.driver)) throw new RoleGateError("step", `unsupported engine ${profile.driver}`);
  if (profile.readOnly) throw new RoleGateError("readOnlyConn", "connection is read-only");
  const database = profile.database?.trim() ?? "";
  // MySQL/SQL Server sem banco na conexão: o banco principal é escolhido na revisão (lista do servidor).
  const pickDatabase = (profile.driver === "mysql" || profile.driver === "sqlserver") && !database;
  let password = profile.password;
  if (!password) {
    try {
      password = await io.getSecret(profile.id);
    } catch {
      throw new RoleGateError("keychain", "keychain denied");
    }
  }
  const withPw = { ...profile, password };
  const session = await io.openSession(withPw);
  try {
    let schemas: string[] | undefined;
    let db = database;
    if (profile.driver === "postgres") {
      schemas = (await io.exec(session, SCHEMAS_QUERY)).result_sets[0]?.rows.map((r) => String(r[0])) ?? [];
      if (schemas.length === 0) schemas = ["public"];
      // Sem banco no perfil, o PostgreSQL conecta ao padrão (o do usuário): pergunta qual é.
      if (!db) db = String((await io.exec(session, "select current_database()")).result_sets[0]?.rows[0]?.[0] ?? "postgres");
    }
    let available: string[] = [];
    let databaseChoices: string[] | undefined;
    const q = DATABASES_QUERY[profile.driver];
    if (q) {
      try {
        const all = (await io.exec(session, q)).result_sets[0]?.rows.map((r) => String(r[0])).filter(Boolean) ?? [];
        if (pickDatabase) {
          databaseChoices = all;
          db = all[0] ?? "";
        }
        available = all.filter((d) => d !== db);
      } catch {
        /* sem permissão para listar: o assistente segue só com o banco da conexão */
      }
    }
    // Sem banco na conexão e nenhum visível no servidor: não há onde dar o acesso.
    if (pickDatabase && !db) throw new RoleGateError("noDatabase", "no database on the connection nor on the server");
    const role = roleNameFor(gateName, rnd);
    const pw = generatePassword(rnd);
    const prep: Prepared = { session, profile: withPw, role, password: pw, database: db, schemas, available, databaseChoices, plan: { statements: [], cleanup: [] } };
    prep.plan = planFor(prep);
    return prep;
  } catch (e) {
    await io.closeSession(session).catch(() => {});
    throw e;
  }
}

export interface Created {
  gate: Gate;
  /** `null` = o novo login conectou; texto = criado, mas não conectou (host/pg_hba restringem). */
  verifyError: string | null;
  verifyMs: number | null;
}

/** Passo 2: roda o plano; se um passo falhar, desfaz (melhor esforço) e lança. Depois grava o Gate e testa o login.
 *  `writes` ≠ «block» cria o usuário COM permissão de escrita (a política do belt.ran continua valendo por cima);
 *  `extraDatabases` dá acesso a outros bancos e os põe na lista do Gate. */
export async function applyRoleGate(
  prep: Prepared,
  gateName: string,
  description: string,
  io: RoleIO,
  opts: { extraDatabases?: string[]; writes?: GateWrites; patch?: Partial<Gate> } = {},
): Promise<Created> {
  const writes = opts.writes ?? "block";
  const extras = [...new Set(opts.extraDatabases ?? [])].filter((d) => d && d !== prep.database);
  const plan = planFor(prep, { extraDatabases: extras, writable: writes !== "block" });
  const hide = (x: string) => x.split(quote(prep.password)).join("'••••••••'");

  /** PostgreSQL: roda `stmts` na sessão PRÓPRIA de um banco extra. */
  const inDatabase = async (database: string, stmts: string[]) => {
    const s = await io.openSession({ ...prep.profile, database });
    try {
      for (const sql of stmts) await io.exec(s, sql);
    } finally {
      await io.closeSession(s).catch(() => {});
    }
  };
  /** Desfaz tudo (melhor esforço): primeiro cada banco extra, depois a sessão principal. */
  const undo = async () => {
    let cleaned = true;
    for (const d of plan.perDatabase ?? []) await inDatabase(d.database, d.cleanup).catch(() => (cleaned = false));
    for (const c of plan.cleanup) await io.exec(prep.session, c).catch(() => (cleaned = false));
    return cleaned;
  };

  try {
    for (const sql of plan.statements) {
      try {
        await io.exec(prep.session, sql);
      } catch (e) {
        throw new RoleGateError("step", `${hide(sql)} — ${String(e)}`, await undo());
      }
    }
    for (const d of plan.perDatabase ?? []) {
      try {
        await inDatabase(d.database, d.statements);
      } catch (e) {
        throw new RoleGateError("step", `(${d.database}) ${hide(d.statements[0] ?? "")} — ${String(e)}`, await undo());
      }
    }
  } finally {
    await io.closeSession(prep.session).catch(() => {});
  }
  // O Gate fica no banco ONDE os GRANTs foram feitos (o efetivo): com o perfil sem banco, o Gate «sem banco fixo»
  // deixaria o agente tentar qualquer banco do servidor, e o usuário criado só enxerga os escolhidos aqui.
  const gate = gateFromConnection({ ...prep.profile, database: prep.database }, gateName, description, prep.role, {
    databases: extras,
    writes,
    patch: opts.patch,
  });
  await io.saveGate(gate, prep.password);
  try {
    const r = await io.test(gateAsProfile(gate, prep.password));
    return { gate, verifyError: null, verifyMs: r.elapsed_ms };
  } catch (e) {
    return { gate, verifyError: String(e), verifyMs: null };
  }
}

/** Desistir depois do passo 1: só fecha a sessão (nada foi criado). */
export const discardRoleGate = (prep: Prepared, io: RoleIO) => io.closeSession(prep.session).catch(() => {});

export { gateSecretKey };

/** Remove do banco o usuário que o belt.ran criou para o Gate, pela conexão de admin que o criou.
 *  PostgreSQL com bancos extras: o `DROP OWNED BY` roda em cada um ANTES do `DROP ROLE` (senão o papel ainda tem dono de coisas). */
export async function dropManagedRole(gate: Gate, admin: ConnectionProfile, io: RoleIO): Promise<void> {
  if (!gate.managed) return;
  let password = admin.password;
  if (!password) {
    try {
      password = await io.getSecret(admin.id);
    } catch {
      throw new RoleGateError("keychain", "keychain denied");
    }
  }
  const extras = gate.managed.databases ?? [];
  if (gate.driver === "postgres") {
    for (const database of extras) {
      const s = await io.openSession({ ...admin, password, database });
      try {
        await io.exec(s, `DROP OWNED BY ${quoteIdent("postgres", gate.managed.role)}`);
      } finally {
        await io.closeSession(s).catch(() => {});
      }
    }
  }
  const session = await io.openSession({ ...admin, password });
  try {
    for (const sql of cleanupStatements(gate.driver, gate.managed.role, gate.managed.host, gate.managed.database, extras)) await io.exec(session, sql);
  } finally {
    await io.closeSession(session).catch(() => {});
  }
}

export interface Rotated {
  verifyError: string | null;
  verifyMs: number | null;
}

/** Troca a senha do usuário que o belt.ran criou: nova senha no banco (conexão de admin) E no Keychain. */
export async function rotateManagedRole(
  gate: Gate,
  admin: ConnectionProfile,
  io: RoleIO,
  rnd?: (n: number) => Uint8Array,
): Promise<Rotated> {
  if (!gate.managed) throw new RoleGateError("step", "gate has no managed user");
  let adminPw = admin.password;
  if (!adminPw) {
    try {
      adminPw = await io.getSecret(admin.id);
    } catch {
      throw new RoleGateError("keychain", "keychain denied");
    }
  }
  const password = generatePassword(rnd);
  const session = await io.openSession({ ...admin, password: adminPw });
  try {
    await io.exec(session, rotateStatement(gate.driver, gate.managed.role, password, gate.managed.host));
  } catch (e) {
    throw new RoleGateError("step", String(e));
  } finally {
    await io.closeSession(session).catch(() => {});
  }
  // O banco já tem a senha nova: se o Keychain falhar agora, o erro sobe e o Gate precisa ser refeito.
  const fresh = { ...gate, inheritedCredential: undefined };
  await io.saveGate(fresh, password);
  try {
    const r = await io.test(gateAsProfile(fresh, password));
    return { verifyError: null, verifyMs: r.elapsed_ms };
  } catch (e) {
    return { verifyError: String(e), verifyMs: null };
  }
}
