import { describe, it, expect } from "vitest";
import { MONITOR } from "./monitor";

describe("MONITOR — SQL Server", () => {
  const s = MONITOR.sqlserver;

  it("sessions expõe session_id como 1ª coluna (o MonitorView usa row[0] nas ações)", () => {
    // a 1ª coluna projetada deve ser session_id
    expect(/select\s+s\.session_id/i.test(s.sessions)).toBe(true);
    expect(s.sessions).toContain("sys.dm_exec_sessions");
  });

  it("blocks usa DMVs reais (não é mais stub)", () => {
    expect(s.blocks).toContain("blocking_session_id");
    expect(s.blocks.toLowerCase()).not.toContain("não disponível");
  });

  it("top queries usa query_stats (não é mais stub)", () => {
    expect(s.topQueries).toContain("sys.dm_exec_query_stats");
    expect(s.topQueries.toLowerCase()).not.toContain("indisponível");
  });

  it("kill e cancel emitem KILL <spid> saneado", () => {
    expect(s.killSession("55")).toBe("KILL 55");
    expect(s.cancelQuery("55")).toBe("KILL 55");
    expect(s.killSession("55; DROP")).toBe("KILL 0"); // Number() barra injeção
  });
});
