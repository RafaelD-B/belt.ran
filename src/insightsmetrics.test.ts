import { describe, it, expect } from "vitest";
import { slowMsSql, maxConnSql, blocksCount, connectionsFromOverview } from "./insightsmetrics";
import type { ResultSet } from "./types";
import { MONITOR } from "./monitor";

const rs = (columns: string[], rows: (string | null)[][]): ResultSet => ({
  columns: columns.map((name) => ({ name, type_name: "" })),
  rows,
  truncated: false,
  affected_rows: null,
});

describe("slowMsSql", () => {
  it("tem SQL para PG/MySQL/SQL Server e é nulo para os demais", () => {
    expect(slowMsSql("postgres")).toContain("pg_stat_activity");
    expect(slowMsSql("mysql")).toContain("processlist");
    expect(slowMsSql("sqlserver")).toContain("dm_exec_requests");
    expect(slowMsSql("mongodb")).toBeNull();
  });
});

describe("maxConnSql", () => {
  it("tem SQL para PG/MySQL e é nulo para os demais", () => {
    expect(maxConnSql("postgres")).toContain("max_connections");
    expect(maxConnSql("mysql")).toContain("@@max_connections");
    expect(maxConnSql("sqlserver")).toBeNull();
  });
});

describe("blocksCount", () => {
  it("conta linhas de bloqueio e trata a linha-info como zero", () => {
    expect(blocksCount(null)).toBe(0);
    expect(blocksCount(rs(["info"], [["sem bloqueios"]]))).toBe(0); // 1 coluna 'info' → 0
    expect(blocksCount(rs(["pid_bloqueado", "pid_bloqueante"], [["10", "20"], ["11", "20"]]))).toBe(2);
  });
});

describe("connectionsFromOverview", () => {
  it("extrai o nº de conexões da linha de rótulo casando conexões/threads", () => {
    expect(connectionsFromOverview(rs(["metrica", "valor"], [["Conexões", "42"], ["Uptime", "3h"]]))).toBe(42);
    expect(connectionsFromOverview(rs(["metrica", "valor"], [["Threads conectadas", "7"]]))).toBe(7);
    expect(connectionsFromOverview(rs(["metrica", "valor"], [["Uptime", "3h"]]))).toBeNull();
  });

  it("reconhece o rótulo que o overview do MONITOR emite (em inglês)", () => {
    // Amarra as duas pontas: se o SQL do monitor renomear a métrica, a regra
    // "conexões altas" dos Insights não pode parar de disparar em silêncio.
    for (const d of ["postgres", "mysql", "sqlserver"] as const) {
      const label = /SELECT '([^']+)' AS metric\b/.exec(MONITOR[d].overview)?.[1];
      expect(label, d).toBeTruthy();
      expect(connectionsFromOverview(rs(["metric", "value"], [[label!, "42"]])), d).toBe(42);
    }
  });
});
