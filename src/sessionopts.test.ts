import { describe, expect, it } from "vitest";
import { diffApply, sessionSpec } from "./sessionopts";

describe("sessionSpec", () => {
  it("suporta os 6 engines", () => {
    for (const d of ["postgres", "sqlserver", "mysql", "sqlite", "clickhouse", "doris"] as const) {
      expect(sessionSpec(d), d).not.toBeNull();
    }
  });
});

describe("PostgreSQL", () => {
  const spec = sessionSpec("postgres")!;

  it("readQuery cobre todos os knobs", () => {
    for (const k of spec.knobs) {
      expect(spec.readQuery).toContain(`'${k.key}'`);
    }
  });

  it("parse mapeia pg_settings e normaliza booleanos", () => {
    const cur = spec.parse(
      [
        ["default_transaction_isolation", "read committed"],
        ["statement_timeout", "0"],
        ["default_transaction_read_only", "off"],
        ["search_path", '"$user", public'],
      ],
      ["name", "setting"],
    );
    expect(cur.default_transaction_isolation).toBe("read committed");
    expect(cur.statement_timeout).toBe("0");
    expect(cur.default_transaction_read_only).toBe("off");
    expect(cur.search_path).toBe('"$user", public');
  });

  it("apply gera o SET correto por tipo", () => {
    const by = Object.fromEntries(spec.knobs.map((k) => [k.key, k]));
    expect(by.default_transaction_isolation.apply("serializable")).toBe(
      "SET default_transaction_isolation = 'serializable'",
    );
    expect(by.statement_timeout.apply("30000")).toBe("SET statement_timeout = 30000");
    expect(by.default_transaction_read_only.apply("on")).toBe(
      "SET default_transaction_read_only = on",
    );
    expect(by.search_path.apply("app, public")).toBe("SET search_path = app, public");
  });

  it("escapa aspas em application_name/timezone", () => {
    const by = Object.fromEntries(spec.knobs.map((k) => [k.key, k]));
    expect(by.application_name.apply("bob's tool")).toBe(
      "SET application_name = 'bob''s tool'",
    );
  });

  it("diffApply só emite os knobs alterados", () => {
    const current = { statement_timeout: "0", default_transaction_isolation: "read committed" };
    const draft = { statement_timeout: "5000", default_transaction_isolation: "read committed" };
    expect(diffApply(spec, current, draft)).toEqual(["SET statement_timeout = 5000"]);
  });
});

describe("SQL Server", () => {
  const spec = sessionSpec("sqlserver")!;

  it("decodifica @@OPTIONS, @@LOCK_TIMEOUT e o nível de isolamento", () => {
    // opts com NOCOUNT(512) + QUOTED_IDENTIFIER(256) + ANSI_NULLS(32) ligados = 800.
    const cur = spec.parse([[800, -1, 3]], ["opts", "lock_timeout", "iso"]);
    expect(cur.nocount).toBe("on");
    expect(cur.quoted_identifier).toBe("on");
    expect(cur.ansi_nulls).toBe("on");
    expect(cur.xact_abort).toBe("off");
    expect(cur.implicit_transactions).toBe("off");
    expect(cur.lock_timeout).toBe("-1");
    expect(cur.isolation).toBe("repeatable read"); // 3
  });

  it("mapeia todos os níveis de isolamento (1..5)", () => {
    const levels = ["read uncommitted", "read committed", "repeatable read", "serializable", "snapshot"];
    levels.forEach((name, i) => {
      expect(spec.parse([[0, -1, i + 1]], []).isolation).toBe(name);
    });
  });

  it("apply de isolamento vira SET TRANSACTION ISOLATION LEVEL", () => {
    const by = Object.fromEntries(spec.knobs.map((k) => [k.key, k]));
    expect(by.isolation.apply("snapshot")).toBe("SET TRANSACTION ISOLATION LEVEL SNAPSHOT");
    expect(by.isolation.apply("read committed")).toBe(
      "SET TRANSACTION ISOLATION LEVEL READ COMMITTED",
    );
  });

  it("apply dos flags vira SET <FLAG> ON/OFF", () => {
    const by = Object.fromEntries(spec.knobs.map((k) => [k.key, k]));
    expect(by.nocount.apply("on")).toBe("SET NOCOUNT ON");
    expect(by.xact_abort.apply("off")).toBe("SET XACT_ABORT OFF");
    expect(by.lock_timeout.apply("5000")).toBe("SET LOCK_TIMEOUT 5000");
  });

  it("diffApply combina isolamento + flag alterados", () => {
    const current = { isolation: "read committed", nocount: "off" };
    const draft = { isolation: "serializable", nocount: "on" };
    expect(diffApply(spec, current, draft)).toEqual([
      "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE",
      "SET NOCOUNT ON",
    ]);
  });
});

describe("MySQL", () => {
  const spec = sessionSpec("mysql")!;

  it("parse posicional normaliza os booleanos 1/0", () => {
    const cur = spec.parse(
      [["REPEATABLE-READ", "STRICT_TRANS_TABLES", "0", "1", "1", "0", "SYSTEM", "1024"]],
      [],
    );
    expect(cur.transaction_isolation).toBe("REPEATABLE-READ");
    expect(cur.autocommit).toBe("on");
    expect(cur.foreign_key_checks).toBe("on");
    expect(cur.unique_checks).toBe("off");
    expect(cur.sql_mode).toBe("STRICT_TRANS_TABLES");
    expect(cur.group_concat_max_len).toBe("1024");
  });

  it("apply usa SET SESSION e 1/0 para bool", () => {
    const by = Object.fromEntries(spec.knobs.map((k) => [k.key, k]));
    expect(by.transaction_isolation.apply("SERIALIZABLE")).toBe(
      "SET SESSION transaction_isolation = 'SERIALIZABLE'",
    );
    expect(by.foreign_key_checks.apply("off")).toBe("SET SESSION foreign_key_checks = 0");
    expect(by.max_execution_time.apply("5000")).toBe("SET SESSION max_execution_time = 5000");
  });
});

describe("SQLite", () => {
  const spec = sessionSpec("sqlite")!;

  it("parse mapeia synchronous/temp_store de int p/ palavra", () => {
    // [foreign_keys, journal_mode, synchronous, temp_store, busy_timeout, cache_size]
    const cur = spec.parse([["1", "wal", "1", "2", "5000", "-4000"]], []);
    expect(cur.foreign_keys).toBe("on");
    expect(cur.journal_mode).toBe("wal");
    expect(cur.synchronous).toBe("NORMAL"); // 1
    expect(cur.temp_store).toBe("MEMORY"); // 2
    expect(cur.busy_timeout).toBe("5000");
    expect(cur.cache_size).toBe("-4000");
  });

  it("readQuery usa as funções pragma_*", () => {
    expect(spec.readQuery).toContain("pragma_journal_mode()");
    expect(spec.readQuery).toContain("pragma_foreign_keys()");
  });

  it("apply emite PRAGMA correto", () => {
    const by = Object.fromEntries(spec.knobs.map((k) => [k.key, k]));
    expect(by.foreign_keys.apply("on")).toBe("PRAGMA foreign_keys = ON");
    expect(by.journal_mode.apply("wal")).toBe("PRAGMA journal_mode = wal");
    expect(by.synchronous.apply("NORMAL")).toBe("PRAGMA synchronous = NORMAL");
    expect(by.busy_timeout.apply("5000")).toBe("PRAGMA busy_timeout = 5000");
  });
});

describe("ClickHouse", () => {
  const spec = sessionSpec("clickhouse")!;

  it("parse por nome normaliza join_use_nulls", () => {
    const cur = spec.parse(
      [
        ["max_threads", "auto(10)"],
        ["max_memory_usage", "0"],
        ["join_use_nulls", "1"],
      ],
      ["name", "value"],
    );
    expect(cur.max_threads).toBe("auto(10)");
    expect(cur.join_use_nulls).toBe("on");
  });

  it("apply de max_threads aceita número ou cai em 'auto'", () => {
    const by = Object.fromEntries(spec.knobs.map((k) => [k.key, k]));
    expect(by.max_threads.apply("8")).toBe("SET max_threads = 8");
    expect(by.max_threads.apply("auto(10)")).toBe("SET max_threads = 'auto'");
    expect(by.join_use_nulls.apply("on")).toBe("SET join_use_nulls = 1");
    expect(by.max_memory_usage.apply("1000000")).toBe("SET max_memory_usage = 1000000");
  });
});

describe("Doris", () => {
  const spec = sessionSpec("doris")!;

  it("readQuery usa SHOW VARIABLES WHERE Variable_name IN (...)", () => {
    expect(spec.readQuery).toContain("SHOW VARIABLES WHERE Variable_name IN");
    expect(spec.readQuery).toContain("'query_timeout'");
  });

  it("parse por nome normaliza enable_profile true/false", () => {
    const cur = spec.parse(
      [
        ["query_timeout", "900"],
        ["exec_mem_limit", "2147483648"],
        ["enable_profile", "false"],
        ["time_zone", "Etc/UTC"],
      ],
      ["Variable_name", "Value"],
    );
    expect(cur.query_timeout).toBe("900");
    expect(cur.exec_mem_limit).toBe("2147483648");
    expect(cur.enable_profile).toBe("off");
    expect(cur.time_zone).toBe("Etc/UTC");
  });

  it("apply usa SET e true/false para enable_profile", () => {
    const by = Object.fromEntries(spec.knobs.map((k) => [k.key, k]));
    expect(by.query_timeout.apply("120")).toBe("SET query_timeout = 120");
    expect(by.enable_profile.apply("on")).toBe("SET enable_profile = true");
    expect(by.enable_profile.apply("off")).toBe("SET enable_profile = false");
    expect(by.time_zone.apply("Asia/Shanghai")).toBe("SET time_zone = 'Asia/Shanghai'");
  });
});
