import { describe, expect, it } from "vitest";
import {
  AGENT_TIMEOUT_MAX,
  auditConnections,
  auditSummary,
  filterAudit,
  fmtElapsed,
  normalizeAgentTimeout,
  type AgentAuditEntry,
} from "./agentaudit";
import { activityByConnection, agentWritePolicy, auditDatabases, auditToResultSet, bucketAudit, isAgentInUse, parseMaskColumns } from "./agentaudit";

const e = (over: Partial<AgentAuditEntry>): AgentAuditEntry => ({
  ts: 1,
  tool: "query",
  connection: "prod-pg",
  connection_id: "b2",
  driver: "postgres",
  query: "select 1",
  status: "ok",
  elapsed_ms: 3,
  ...over,
});

const LOG: AgentAuditEntry[] = [
  e({ ts: 4, status: "blocked", query: "DELETE FROM orders", error: "write blocked: production" }),
  e({ ts: 3, status: "timeout", query: "select * from big", connection: "dw", connection_id: "c3" }),
  e({ ts: 2, status: "ok", client: "claude-code 2.1.0" }),
  e({ ts: 1, status: "error", connection: "dw", connection_id: "c3", error: "relation x does not exist" }),
];

describe("normalizeAgentTimeout", () => {
  it("vazio, inválido ou o padrão viram undefined (servidor usa o padrão)", () => {
    expect(normalizeAgentTimeout("")).toBeUndefined();
    expect(normalizeAgentTimeout(undefined)).toBeUndefined();
    expect(normalizeAgentTimeout("abc")).toBeUndefined();
    expect(normalizeAgentTimeout(60)).toBeUndefined();
  });
  it("traz para a faixa [1, teto] e arredonda", () => {
    expect(normalizeAgentTimeout("15")).toBe(15);
    expect(normalizeAgentTimeout(0)).toBe(1);
    expect(normalizeAgentTimeout(-5)).toBe(1);
    expect(normalizeAgentTimeout(10_000)).toBe(AGENT_TIMEOUT_MAX);
    expect(normalizeAgentTimeout("29.6")).toBe(30);
  });
});

describe("filterAudit", () => {
  const all = { connectionId: "", status: "" as const, text: "" };
  it("sem filtro devolve tudo, na ordem", () => {
    expect(filterAudit(LOG, all).map((x) => x.ts)).toEqual([4, 3, 2, 1]);
  });
  it("por conexão e por desfecho", () => {
    expect(filterAudit(LOG, { ...all, connectionId: "c3" }).map((x) => x.ts)).toEqual([3, 1]);
    expect(filterAudit(LOG, { ...all, status: "blocked" }).map((x) => x.ts)).toEqual([4]);
  });
  it("busca no SQL, no erro e no cliente, sem caixa", () => {
    expect(filterAudit(LOG, { ...all, text: "orders" }).map((x) => x.ts)).toEqual([4]);
    expect(filterAudit(LOG, { ...all, text: "DOES NOT" }).map((x) => x.ts)).toEqual([1]);
    expect(filterAudit(LOG, { ...all, text: "claude" }).map((x) => x.ts)).toEqual([2]);
  });
});

describe("resumo e conexões", () => {
  it("conta por desfecho", () => {
    expect(auditSummary(LOG)).toEqual({ ok: 1, error: 1, blocked: 1, timeout: 1, cancelled: 0 });
  });
  it("lista conexões únicas, por nome", () => {
    expect(auditConnections(LOG)).toEqual([
      { id: "c3", name: "dw" },
      { id: "b2", name: "prod-pg" },
    ]);
  });
});

describe("fmtElapsed", () => {
  it("ms, segundos e minutos", () => {
    expect(fmtElapsed(850)).toBe("850 ms");
    expect(fmtElapsed(1234)).toBe("1.2 s");
    expect(fmtElapsed(45_000)).toBe("45 s");
    expect(fmtElapsed(125_000)).toBe("2 min 5 s");
  });
});

describe("política de escrita do agente (= write_policy no Rust)", () => {
  it("produção nunca vira escrita livre; somente-leitura sempre bloqueia", () => {
    expect(agentWritePolicy({})).toBe("allow");
    expect(agentWritePolicy({ agentWrites: "approve" })).toBe("approve");
    expect(agentWritePolicy({ environment: "production" })).toBe("block");
    expect(agentWritePolicy({ environment: "production", agentWrites: "approve" })).toBe("approve");
    expect(agentWritePolicy({ environment: "production", agentWrites: "allow" })).toBe("block");
    expect(agentWritePolicy({ readOnly: true, agentWrites: "approve" })).toBe("block");
  });
});

describe("colunas mascaradas do formulário", () => {
  it("separa por vírgula/ponto e vírgula/espaço, sem repetir; vazio = undefined", () => {
    expect(parseMaskColumns("email, cpf ;observacao  email")).toEqual(["email", "cpf", "observacao"]);
    expect(parseMaskColumns("  ")).toBeUndefined();
  });
});

describe("activityByConnection — resumo por Gate", () => {
  const e = (id: string, ts: number, status: AgentAuditEntry["status"]): AgentAuditEntry => ({
    ts, tool: "query", connection: id, connection_id: id, driver: "sqlite", query: "select 1", status, elapsed_ms: 1,
  });
  it("conta chamadas e bloqueios e guarda a mais recente, por Gate", () => {
    const m = activityByConnection([e("a", 10, "ok"), e("a", 30, "blocked"), e("b", 20, "ok"), e("a", 20, "ok")]);
    expect(m.get("a")).toEqual({ count: 3, blocked: 1, last: 30 });
    expect(m.get("b")).toEqual({ count: 1, blocked: 0, last: 20 });
    expect(m.get("c")).toBeUndefined();
  });
});

describe("auditToResultSet — exportação da atividade", () => {
  const e = (ts: number, over: Partial<AgentAuditEntry> = {}): AgentAuditEntry => ({
    ts, client: "Cursor 0.45", tool: "query", connection: "ro", connection_id: "g1", driver: "sqlite",
    query: 'select "a", b from t', status: "ok", rows: 3, elapsed_ms: 12, ...over,
  });
  it("uma linha por chamada, mais antiga primeiro, com as colunas certas", () => {
    const rs = auditToResultSet([e(2000, { status: "blocked", error: "write blocked", rows: undefined }), e(1000)]);
    expect(rs.columns.map((c) => c.name)).toEqual(["time", "agent", "tool", "gate", "database", "outcome", "rows", "elapsed_ms", "approval", "query", "error"]);
    expect(rs.rows.map((r) => r[5])).toEqual(["ok", "blocked"]);
    expect(rs.rows[0][0]).toBe(new Date(1000).toISOString());
    expect(rs.rows[1][6]).toBe(""); // sem linhas: vazio, não «undefined»
    expect(rs.rows[1][10]).toBe("write blocked");
  });
});

describe("isAgentInUse", () => {
  it("só conta chamadas dos últimos 30 s", () => {
    const a = { count: 1, blocked: 0, last: 100_000 };
    expect(isAgentInUse(a, 110_000)).toBe(true);
    expect(isAgentInUse(a, 131_000)).toBe(false);
    expect(isAgentInUse(undefined, 110_000)).toBe(false);
  });
});

describe("filtro por banco", () => {
  const mk = (database: string | undefined, ts = 1): AgentAuditEntry => ({
    ts, tool: "query", connection: "loja", connection_id: "g", driver: "postgres", query: "select 1", status: "ok", elapsed_ms: 1, database,
  });
  const base = { connectionId: "", status: "" as const, text: "" };
  it("sem banco escolhido mostra tudo", () => expect(filterAudit([mk("a"), mk("b"), mk(undefined)], base)).toHaveLength(3));
  it("filtra por banco", () => expect(filterAudit([mk("a"), mk("b"), mk(undefined)], { ...base, database: "a" })).toHaveLength(1));
  it("chamadas sem banco não casam com um banco", () => expect(filterAudit([mk(undefined)], { ...base, database: "a" })).toEqual([]));
  it("lista os bancos usados, sem repetição e em ordem", () => expect(auditDatabases([mk("rh"), mk("fin"), mk("rh"), mk(undefined)])).toEqual(["fin", "rh"]));
  it("sem bancos no log, a lista é vazia (o filtro nem aparece)", () => expect(auditDatabases([mk(undefined)])).toEqual([]));
  it("a exportação traz o banco", () => {
    const rs = auditToResultSet([mk("rh")]);
    expect(rs.rows[0][4]).toBe("rh");
  });
});

describe("bucketAudit — linha do tempo por hora", () => {
  const H = 3_600_000;
  const NOW = 100 * H + 1234; // dentro da hora 100
  const mk = (ts: number, status: AgentAuditEntry["status"] = "ok"): AgentAuditEntry => ({
    ts, tool: "query", connection: "c", connection_id: "g", driver: "postgres", query: "q", status, elapsed_ms: 1,
  });
  it("devolve sempre o número de horas pedido, da mais antiga para a atual", () => {
    const b = bucketAudit([], NOW, 24);
    expect(b).toHaveLength(24);
    expect(b[23].start).toBe(100 * H);
    expect(b[0].start).toBe(77 * H);
  });
  it("conta na hora certa", () => {
    const b = bucketAudit([mk(100 * H + 5), mk(99 * H + H - 1), mk(99 * H)], NOW, 24);
    expect(b[23].total).toBe(1);
    expect(b[22].total).toBe(2);
  });
  it("separa ok de bloqueios/erros/timeouts/cancelados", () => {
    const b = bucketAudit([mk(100 * H, "ok"), mk(100 * H, "blocked"), mk(100 * H, "error"), mk(100 * H, "timeout"), mk(100 * H, "cancelled")], NOW, 24)[23];
    expect([b.ok, b.bad, b.total]).toEqual([1, 4, 5]);
  });
  it("ignora o que é mais antigo que a janela", () => {
    expect(bucketAudit([mk(76 * H + H - 1)], NOW, 24).reduce((s, x) => s + x.total, 0)).toBe(0);
    expect(bucketAudit([mk(77 * H)], NOW, 24)[0].total).toBe(1);
  });
  it("ignora chamadas do futuro além da hora atual", () => {
    expect(bucketAudit([mk(101 * H)], NOW, 24).reduce((s, x) => s + x.total, 0)).toBe(0);
  });
  it("janela configurável", () => expect(bucketAudit([], NOW, 6)).toHaveLength(6));
});

describe("auditDay / auditConnectionOptions", () => {
  it("classifica hoje, ontem e antes pelo fuso local", async () => {
    const { auditDay } = await import("./agentaudit");
    const now = new Date(2026, 11, 2, 22, 30).getTime();
    expect(auditDay(new Date(2026, 11, 2, 0, 5).getTime(), now)).toBe("today");
    expect(auditDay(new Date(2026, 11, 1, 23, 59).getTime(), now)).toBe("yesterday");
    expect(auditDay(new Date(2026, 10, 30, 12, 0).getTime(), now)).toBe("older");
  });

  it("nome repetido entre log e Gate: o do log ganha marca; Gate fica limpo", async () => {
    const { auditConnectionOptions } = await import("./agentaudit");
    const opts = auditConnectionOptions(
      [{ id: "old", name: "Demo" }, { id: "g1", name: "Demo" }, { id: "x", name: "prod" }],
      [{ id: "g1", name: "Demo" }],
      (n) => `${n} (log)`,
    );
    expect(opts.map((o) => o.name)).toEqual(["Demo", "Demo (log)", "prod"]);
  });
});
