/**
 * String de conexão: gera a URL a partir dos campos e faz o
 * caminho inverso — cola uma URL e preenche os campos. Módulo puro (testável).
 *
 * A URL gerada NÃO inclui a senha (fica no Keychain); ao colar uma URL com
 * senha, ela é extraída para o campo de senha.
 */

import type { DriverKind, TlsMode } from "./types";
import { ENGINES } from "./engines";

export interface ConnParts {
  driver?: DriverKind;
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  tls?: TlsMode;
  /** Opções do driver que a URL carrega (Mongo: `srv` = esquema `mongodb+srv`, `authSource`). */
  options?: Record<string, string>;
}


/** Aceita apelidos comuns ao colar. */
const ALIASES: Record<string, DriverKind> = {
  postgres: "postgres",
  postgresql: "postgres",
  pg: "postgres",
  mysql: "mysql",
  mariadb: "mysql",
  doris: "doris",
  sqlserver: "sqlserver",
  mssql: "sqlserver",
  clickhouse: "clickhouse",
  "clickhouse+http": "clickhouse",
  mongodb: "mongodb",
  "mongodb+srv": "mongodb",
  kafka: "kafka",
  sqlite: "sqlite",
};

/** Gera a URL de conexão (sem senha). Retorna "" quando não faz sentido (sqlite). */
export function buildConnString(p: ConnParts): string {
  if (!p.driver || p.driver === "sqlite") return "";
  // mongodb+srv: o host é um nome DNS de cluster — sem porta e com TLS implícito.
  const srv = p.driver === "mongodb" && p.options?.srv === "true";
  const scheme = srv ? "mongodb+srv" : ENGINES[p.driver].scheme;
  const auth = p.user ? `${encodeURIComponent(p.user)}@` : "";
  const host = p.host || "localhost";
  // Se o host já traz porta/lista (ex.: brokers "b1:9092,b2:9092"), não anexa.
  const port = p.port && !srv && !host.includes(":") ? `:${p.port}` : "";
  const db = p.database ? `/${encodeURIComponent(p.database)}` : "";
  const query = srv ? "" : tlsQuery(p.driver, p.tls);
  return `${scheme}://${auth}${host}${port}${db}${query}`;
}

function tlsQuery(driver: DriverKind, tls?: TlsMode): string {
  if (!tls || tls === "disable") return "";
  if (driver === "postgres") return `?sslmode=${tls === "verifyfull" ? "verify-full" : "require"}`;
  return "?tls=true";
}

/**
 * Interpreta uma URL colada → campos. Retorna null se não parecer uma URL de
 * conexão (aí o usuário preenche na mão). Tolerante: só devolve o que achou.
 */
export function parseConnString(raw: string): ConnParts | null {
  let s = raw.trim();
  if (!s) return null;
  s = s.replace(/^jdbc:/i, ""); // URLs JDBC

  // Sem esquema mas parece caminho de arquivo → SQLite.
  if (!/^[a-z0-9+]+:\/\//i.test(s)) {
    if (/\.(db|sqlite|sqlite3|db3)$/i.test(s) || s.startsWith("/") || s.startsWith("./")) {
      return { driver: "sqlite", database: s };
    }
    return null;
  }

  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  const scheme = u.protocol.replace(/:$/, "").toLowerCase();
  const driver = ALIASES[scheme];
  if (!driver) return null;

  if (driver === "sqlite") {
    return { driver, database: decodeURIComponent(u.pathname.replace(/^\/+/, "")) || u.host };
  }

  const out: ConnParts = { driver };
  if (u.hostname) out.host = u.hostname;
  if (u.port) out.port = Number(u.port);
  if (u.username) out.user = decodeURIComponent(u.username);
  if (u.password) out.password = decodeURIComponent(u.password);
  const db = u.pathname.replace(/^\/+/, "");
  if (db) out.database = decodeURIComponent(db);

  // TLS a partir de sslmode/tls ou do esquema seguro.
  const sslmode = u.searchParams.get("sslmode");
  const tlsParam = u.searchParams.get("tls") ?? u.searchParams.get("ssl");
  if (sslmode === "verify-full" || sslmode === "verify-ca") out.tls = "verifyfull";
  else if (sslmode === "require" || sslmode === "prefer") out.tls = "require";
  else if (tlsParam === "true" || tlsParam === "1") out.tls = "require";
  else if (scheme === "mongodb+srv") out.tls = "require";

  // Mongo: o esquema +srv precisa ir para o driver (resolução DNS SRV), e o authSource vem na URL.
  if (driver === "mongodb") {
    const options: Record<string, string> = { srv: scheme === "mongodb+srv" ? "true" : "" };
    const authSource = u.searchParams.get("authSource");
    if (authSource) options.authSource = authSource;
    out.options = options;
  }

  return out;
}
