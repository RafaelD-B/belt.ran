import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setLang } from "./i18n";

// Frases conferidas em pt-BR (o catálogo en é coberto no fim do arquivo).
beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));
import { explainConnError, formatRawError, isConnectionError } from "./dberror";

describe("explainConnError — preserva o cru", () => {
  it("mantém raw = string original em todos os casos", () => {
    const casos = [
      'no pg_hba.conf entry for host "1.2.3.4", user "app", database "loja", no encryption',
      "password authentication failed for user \"app\"",
      "self signed certificate in chain",
      "Connection refused (os error 61)",
      "some brand-new driver error xyz",
      'database "vendas" does not exist',
    ];
    for (const raw of casos) {
      expect(explainConnError(raw).raw).toBe(raw);
    }
  });
});

describe("explainConnError — host não autorizado (regra de acesso)", () => {
  it("pg_hba (PG) e 'is not allowed to connect' (MySQL) → access-rule, sem TLS", () => {
    const pg = explainConnError(
      'no pg_hba.conf entry for host "1.2.3.4", user "app", database "loja", no encryption',
    );
    expect(pg.category).toBe("access-rule");
    expect(pg.title).toMatch(/regra de acesso|host/i);
    expect(pg.title).not.toMatch(/TLS|SSL/i);
    expect(`${pg.title} ${pg.hint}`).not.toMatch(/Ajuste o modo TLS/i);

    const my = explainConnError("Host '1.2.3.4' is not allowed to connect to this MySQL server");
    expect(my.category).toBe("access-rule");
    expect(my.title).not.toMatch(/TLS|SSL/i);
  });
});

describe("explainConnError — TLS distinto do pg_hba", () => {
  it("certificado → tls; não menciona pg_hba", () => {
    for (const raw of ["self signed certificate in chain", "certificate verify failed"]) {
      const info = explainConnError(raw);
      expect(info.category).toBe("tls");
      expect(info.title).toMatch(/TLS|SSL|certificad/i);
      expect(`${info.title} ${info.hint ?? ""}`).not.toMatch(/pg_hba/i);
    }
  });
});

describe("explainConnError — autenticação cross-engine", () => {
  it("PG, MySQL, SQL Server, Redis, Mongo, DynamoDB → auth, cru preservado", () => {
    const raws = [
      'password authentication failed for user "app"',
      "Access denied for user 'root'@'1.2.3.4' (using password: YES)",
      "Login failed for user 'sa'.",
      "NOAUTH Authentication required.",
      "WRONGPASS invalid username-password pair or user is disabled.",
      "Authentication failed.",
      "The security token included in the request is invalid",
      "UnrecognizedClientException: The security token is malformed",
    ];
    for (const raw of raws) {
      const info = explainConnError(raw);
      expect(info.category, raw).toBe("auth");
      expect(info.raw).toBe(raw);
    }
  });
});

describe("explainConnError — servidor inacessível", () => {
  it("recusado / can't connect / broker indisponível → unreachable, cru preservado", () => {
    const raws = [
      "Connection refused (os error 61)",
      "Can't connect to MySQL server on 'db' (timed out)",
      "Connection to node -1 (db:19092) could not be established. Broker may not be available.",
    ];
    for (const raw of raws) {
      const info = explainConnError(raw);
      expect(info.category, raw).toBe("unreachable");
      expect(info.raw).toBe(raw);
    }
  });
});

describe("explainConnError — não reconhecido preserva o cru", () => {
  it("sem category; título = 1ª linha; raw = original", () => {
    const raw = "some brand-new driver error xyz\nlinha 2 de detalhe";
    const info = explainConnError(raw);
    expect(info.category).toBeUndefined();
    expect(info.title).toBe("some brand-new driver error xyz");
    expect(info.raw).toBe(raw);
  });
});

describe("isConnectionError", () => {
  it("reconhece queda de conexão", () => {
    expect(isConnectionError("server closed the connection unexpectedly")).toBe(true);
    expect(isConnectionError("Lost connection to MySQL server during query")).toBe(true);
    expect(isConnectionError("MySQL server has gone away")).toBe(true);
    expect(isConnectionError("Connection reset by peer")).toBe(true);
    expect(isConnectionError("connection timed out")).toBe(true);
  });
  it("ignora erro de SQL/config", () => {
    expect(isConnectionError('syntax error at or near "SELCT"')).toBe(false);
    expect(isConnectionError('column "x" does not exist')).toBe(false);
  });
});

describe("explainConnError — em inglês", () => {
  it("título e dica seguem o idioma da UI; o cru não muda", () => {
    setLang("en");
    try {
      const raw = 'password authentication failed for user "app"';
      const e = explainConnError(raw);
      expect(e.title).toBe("Authentication failed.");
      expect(e.hint).toMatch(/^Check the user and password/);
      expect(e.raw).toBe(raw);
    } finally {
      setLang("pt");
    }
  });
});

describe("explainConnError — login legado do MySQL", () => {
  it("mysql_old_password vira categoria legacy-auth com dica e preserva o raw", () => {
    const raw = "connection failed: Driver error: `mysql_old_password` plugin is insecure and disabled by default";
    const info = explainConnError(raw);
    expect(info.category).toBe("legacy-auth");
    expect(info.hint).toBeTruthy();
    expect(info.raw).toBe(raw);
  });
});

describe("MongoDB Atlas — seleção de servidor", () => {
  const raw =
    'connection failed: Kind: Server selection timeout: No available servers. Topology: { Type: ReplicaSetNoPrimary, Set Name: atlas-exemplo-shard-0, Servers: [ { Address: ac-exemplo-shard-00-02.abc1234.mongodb.net:27017, Type: Unknown, Error: Kind: I/O error: received fatal alert: InternalError, labels: {"SystemOverloadedError", "RetryableError"}, source: None, server response: None }, { Address: ac-exemplo-shard-00-00.abc1234.mongodb.net:27017, Type: Unknown, Error: Kind: I/O error: received fatal alert: InternalError, labels: {"RetryableError"}, source: None, server response: None } ] }, labels: {}, source: None, server response: None';

  it("TLS recusado pelo Atlas → lista de IPs, não «tempo esgotado»", () => {
    const info = explainConnError(raw);
    expect(info.category).toBe("atlas-access");
    expect(info.hint).toMatch(/Network Access/);
    expect(info.raw).toBe(raw);
  });

  it("sem Atlas: nenhum servidor respondeu", () => {
    expect(explainConnError("Server selection timeout: No available servers").category).toBe("mongo-selection");
  });

  it("formatRawError: uma linha por servidor, sem o ruído do driver", () => {
    expect(formatRawError(raw)).toBe(
      [
        "Server selection timeout: No available servers",
        "Topology: ReplicaSetNoPrimary · atlas-exemplo-shard-0",
        "  ac-exemplo-shard-00-02.abc1234.mongodb.net:27017 — I/O error: received fatal alert: InternalError",
        "  ac-exemplo-shard-00-00.abc1234.mongodb.net:27017 — I/O error: received fatal alert: InternalError",
      ].join("\n"),
    );
    expect(formatRawError("erro qualquer")).toBe("erro qualquer");
  });
});
