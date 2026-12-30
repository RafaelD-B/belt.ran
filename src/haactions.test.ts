import { describe, it, expect } from "vitest";
import { blockedActions, nodeActions, addressGuesses, clusterActions, parseAddress, planAgFailover, planAgMode, planAgResume, stepPhases, planCreateSlot, planDropSlot, missingMemberSlots, rowActions, slotNameError, sqlIdent, sqlStr } from "./haactions";
import type { AgGroup, HaNode, Topo } from "./topoload";

const node = (name: string, role: HaNode["role"], extra: Partial<HaNode> = {}): HaNode => ({
  name,
  role,
  state: "ONLINE",
  healthy: true,
  lag: 0,
  local: false,
  ...extra,
});

const topo = (extra: Partial<Topo>): Topo => ({
  kind: "none",
  role: "primary",
  self: [],
  nodes: [],
  lagUnit: "bytes",
  notices: [],
  sections: [],
  ...extra,
});

describe("Group Replication: tornar primário", () => {
  const uuid = "22222222-2222-2222-2222-222222222222";
  const t = topo({ kind: "group", nodes: [node("mysql1", "primary", { id: "11111111-1111-1111-1111-111111111111" }), node("mysql2", "replica", { id: uuid })] });

  it("só para secundário saudável com UUID; roda nesta conexão", () => {
    expect(nodeActions(t, t.nodes[0])).toEqual([]);
    const [p] = nodeActions(t, t.nodes[1]);
    expect(p.confirmWord).toBe("mysql2");
    expect(p.steps).toEqual([expect.objectContaining({ target: "here", sql: `SELECT group_replication_set_as_primary('${uuid}')` })]);
    expect(nodeActions(t, { ...t.nodes[1], healthy: false })).toEqual([]);
    // UUID estranho nunca entra no SQL
    expect(nodeActions(t, { ...t.nodes[1], id: "x'); DROP TABLE t; --" })).toEqual([]);
  });
});

const ids = (plans: { id: string }[]) => plans.map((p) => p.id);

describe("Group Replication: religar ao grupo", () => {
  it("só no próprio nó, OFFLINE ou ERROR: STOP, START e espera ONLINE", () => {
    const me = node("mysql2", "?", { state: "ERROR", healthy: false, local: true });
    const g = topo({ kind: "group", nodes: [me] });
    const p = nodeActions(g, me).find((x) => x.id === "gr-rejoin:mysql2")!;
    expect(p.steps.map((s) => [s.target, s.sql])).toEqual([
      ["here", "STOP GROUP_REPLICATION"],
      ["here", "START GROUP_REPLICATION"],
      ["here", "SELECT MEMBER_STATE FROM performance_schema.replication_group_members WHERE MEMBER_ID = @@server_uuid"],
    ]);
    expect(p.steps[2].expect?.value).toBe("ONLINE");
    expect(p.steps[2].retry?.match).toBe(p.steps[2].expect?.error);
    expect(ids(nodeActions(g, { ...me, local: false }))).toEqual([]);
    expect(ids(nodeActions(g, { ...me, state: "ONLINE", healthy: true }))).not.toContain("gr-rejoin:mysql2");
  });
});

describe("Patroni", () => {
  const base = topo({
    kind: "patroni",
    nodes: [node("pg3", "primary"), node("pg1", "replica"), node("pg2", "replica", { healthy: false })],
    patroni: { url: "http://pg:8008", scope: "demo", paused: false, leader: "pg3", syncMode: true },
  });

  it("switchover para réplica saudável, pelo Patroni", () => {
    const [p] = nodeActions(base, base.nodes[1]);
    expect(p.steps[0]).toEqual(expect.objectContaining({ target: "patroni", patroni: { action: "switchover", leader: "pg3", candidate: "pg1" } }));
    expect(nodeActions(base, base.nodes[0])).toEqual([]);
    expect(ids(nodeActions(base, base.nodes[2]))).toEqual(["patroni-reinit:pg2"]);
  });

  it("com réplica síncrona (synchronous_mode), só ela recebe o switchover", () => {
    const sync = { ...base, nodes: [node("pg3", "primary"), node("pg1", "replica"), node("pg2", "replica", { sync: true })] };
    expect(ids(nodeActions(sync, sync.nodes[1]))).toEqual(["patroni-reinit:pg1"]);
    expect(ids(nodeActions(sync, sync.nodes[2]))).toEqual(["patroni-switchover:pg2", "patroni-reinit:pg2"]);
  });

  it("refazer réplica: na API do próprio membro, esperando ele voltar; nunca no líder", () => {
    const pg2 = { ...base.nodes[2], apiUrl: "http://pg2:8008/patroni" };
    const p = nodeActions(base, pg2).find((x) => x.id === "patroni-reinit:pg2")!;
    expect(p.confirmWord).toBe("pg2");
    expect(p.steps).toEqual([
      expect.objectContaining({
        target: "patroni",
        patroni: { action: "reinitialize", member: { name: "pg2", apiUrl: "http://pg2:8008/patroni" }, waitMs: expect.any(Number) },
      }),
    ]);
    expect(p.warnings).toHaveLength(2);
    // a única réplica síncrona, sem outra saudável: avisa que o commit pode esperar
    const lone = { ...base, nodes: [node("pg3", "primary"), node("pg1", "replica", { sync: true })] };
    expect(nodeActions(lone, lone.nodes[1]).find((x) => x.id === "patroni-reinit:pg1")!.warnings).toHaveLength(3);
    expect(nodeActions(base, node("pg3", "replica")).map((x) => x.id)).toEqual([]);
  });

  it("pausar ou retomar conforme o estado; confirma pelo nome do cluster", () => {
    expect(clusterActions(base).map((p) => [p.id, p.confirmWord])).toEqual([
      ["patroni-sync-off", "demo"],
      ["patroni-pause", "demo"],
    ]);
    const async = { ...base, patroni: { ...base.patroni!, syncMode: false } };
    expect(clusterActions(async)[0].steps[0].patroni).toEqual({ action: "sync_on" });
    // sem /config legível: não oferece
    expect(clusterActions({ ...base, patroni: { ...base.patroni!, syncMode: null } }).map((p) => p.id)).toEqual(["patroni-pause"]);
    const paused = { ...base, patroni: { ...base.patroni!, paused: true } };
    expect(clusterActions(paused).find((p) => p.id === "patroni-resume")!.steps[0].patroni).toEqual({ action: "resume" });
    expect(clusterActions(topo({ kind: "group" }))).toEqual([]);
  });
});

describe("Always On: failover planejado", () => {
  const replica = (replica: string, papel: string, extra: Record<string, string> = {}) => ({
    grupo: "ag1",
    replica,
    papel,
    saude: "HEALTHY",
    este_no: "",
    modo: "SYNCHRONOUS_COMMIT",
    tipo_cluster: "NONE",
    ...extra,
  });
  const group = (type: string, replicas = [replica("sql1", "PRIMARY", { este_no: "sim" }), replica("sql2", "SECONDARY")]): AgGroup => ({
    name: "ag1",
    clusterType: type,
    replicas,
    databases: ["loja", "vendas"],
    requiredSync: 0,
  });

  it("CLUSTER_TYPE = NONE, a partir do primário: tira do ar aqui, promove no outro, rebaixa e retoma aqui", () => {
    const p = planAgFailover(group("NONE"), "sql2", "primary")!;
    expect(p.other).toBeDefined();
    expect(p.recovery).toBeTruthy();
    expect(p.steps.map((s) => [s.target, s.sql?.split("\n")[0].trim()])).toEqual([
      ["here", "SELECT ars.role_desc FROM sys.dm_hadr_availability_replica_states ars"],
      ["other", "SELECT ar.replica_server_name FROM sys.availability_replicas ar"],
      ["other", "ALTER DATABASE [loja] SET HADR RESUME;"],
      ["other", "SELECT ISNULL((SELECT TOP 1 DB_NAME(drs.database_id) + ': ' + drs.synchronization_state_desc"],
      ["here", "ALTER AVAILABILITY GROUP [ag1] SET (REQUIRED_SYNCHRONIZED_SECONDARIES_TO_COMMIT = 1)"],
      ["here", "ALTER AVAILABILITY GROUP [ag1] OFFLINE"],
      ["other", "ALTER AVAILABILITY GROUP [ag1] FORCE_FAILOVER_ALLOW_DATA_LOSS"],
      ["here", "ALTER AVAILABILITY GROUP [ag1] SET (ROLE = SECONDARY)"],
      ["here", "IF EXISTS (SELECT 1 FROM sys.dm_hadr_database_replica_states"],
      ["other", "ALTER AVAILABILITY GROUP [ag1] SET (REQUIRED_SYNCHRONIZED_SECONDARIES_TO_COMMIT = 0)"],
    ]);
    // verificações antes de mexer: o alvo é quem diz ser e está SYNCHRONIZED
    expect(p.steps[1].expect?.value).toBe("sql2");
    expect(p.steps[3].expect?.value).toBe("ok");
    // logo depois de um failover o antigo primário fica NOT SYNCHRONIZING por segundos: o failback espera
    expect(p.steps[3].retry?.ms).toBeGreaterThan(0);
    expect(p.steps[2].sql).toContain("ALTER DATABASE [vendas] SET HADR RESUME");
    // o antigo primário recusa o rebaixamento (41104) por alguns segundos logo após a promoção
    expect(p.steps.find((s) => s.sql?.includes("ROLE = SECONDARY"))?.retry?.match).toBe("41104");
    // o novo primário pode suspender o antigo depois do RESUME (SUSPEND_FROM_PARTNER): retoma de novo
    // até ficar SYNCHRONIZED, e só depois devolve o commit ao valor original
    const resume = p.steps[p.steps.length - 2];
    expect(resume.sql).toContain("ALTER DATABASE [vendas] SET HADR RESUME");
    expect(resume.sql).toContain("is_suspended = 1");
    expect(resume.expect?.value).toBe("ok");
    expect(resume.retry?.match).toBe(resume.expect?.error);
  });

  it("CLUSTER_TYPE = NONE, a partir do secundário (promover este nó): o primário é a outra conexão", () => {
    const p = planAgFailover(group("NONE"), "sql2", "target")!;
    expect(p.steps.find((s) => s.sql?.includes("SET (ROLE = SECONDARY)"))?.target).toBe("other");
    expect(p.steps.find((s) => s.sql?.includes("FORCE_FAILOVER"))?.target).toBe("here");
  });

  it("REQUIRED_SYNCHRONIZED_SECONDARIES_TO_COMMIT já ≥ 1: não mexe nele", () => {
    const p = planAgFailover({ ...group("NONE"), requiredSync: 1 }, "sql2", "primary")!;
    expect(p.steps.some((s) => s.sql?.includes("REQUIRED_SYNCHRONIZED"))).toBe(false);
  });

  it("WSFC: um FAILOVER no alvo; desta conexão quando somos o alvo, sem 2ª conexão", () => {
    const p = planAgFailover(group("WSFC"), "sql2", "target")!;
    expect(p.other).toBeUndefined();
    expect(p.steps[p.steps.length - 1]).toEqual(expect.objectContaining({ target: "here", sql: "ALTER AVAILABILITY GROUP [ag1] FAILOVER" }));
  });

  it("sem ação para EXTERNAL (Pacemaker) e para réplica assíncrona", () => {
    expect(planAgFailover(group("EXTERNAL"), "sql2", "primary")).toBeNull();
    const async = group("NONE", [replica("sql1", "PRIMARY", { este_no: "sim" }), replica("sql2", "SECONDARY", { modo: "ASYNCHRONOUS_COMMIT" })]);
    expect(planAgFailover(async, "sql2", "primary")).toBeNull();
  });

  it("botões por nó: do primário, nos secundários; do secundário, só nele mesmo", () => {
    const fromPrimary = topo({ kind: "ag", role: "primary", nodes: [node("sql1", "primary"), node("sql2", "replica")], ag: [group("NONE")] });
    const ids = (n: HaNode) => nodeActions(fromPrimary, n).map((p) => p.id);
    expect(ids(fromPrimary.nodes[0])).toEqual(["ag-mode:ag1:sql1"]);
    expect(ids(fromPrimary.nodes[1])).toEqual(["ag-failover:ag1:sql2", "ag-mode:ag1:sql2"]);
    const g = group("NONE", [replica("sql1", "?"), replica("sql2", "SECONDARY", { este_no: "sim" })]);
    const fromSecondary = topo({ kind: "ag", role: "replica", nodes: [node("sql2", "replica", { local: true })], ag: [g] });
    expect(nodeActions(fromSecondary, fromSecondary.nodes[0])[0].steps.some((s) => s.target === "other")).toBe(true);
  });

  it("síncrono → assíncrono, no primário: failover automático vira manual antes; avisa se travaria o commit", () => {
    const g = { ...group("WSFC", [replica("sql1", "PRIMARY"), replica("sql2", "SECONDARY", { failover: "AUTOMATIC" })]), requiredSync: 1 };
    const p = planAgMode(g, "sql2", true)!;
    expect(p.other).toBeUndefined();
    expect(p.steps.map((s) => [s.target, s.sql?.split("\n")[0]])).toEqual([
      ["here", "SELECT ars.role_desc FROM sys.dm_hadr_availability_replica_states ars"],
      ["here", "ALTER AVAILABILITY GROUP [ag1] MODIFY REPLICA ON N'sql2' WITH (FAILOVER_MODE = MANUAL)"],
      ["here", "ALTER AVAILABILITY GROUP [ag1] MODIFY REPLICA ON N'sql2' WITH (AVAILABILITY_MODE = ASYNCHRONOUS_COMMIT)"],
    ]);
    expect(p.warnings).toHaveLength(3);
  });

  it("assíncrono → síncrono, de um secundário: roda na conexão do primário", () => {
    const g = group("NONE", [replica("sql1", "PRIMARY"), replica("sql2", "SECONDARY", { modo: "ASYNCHRONOUS_COMMIT", este_no: "sim" })]);
    const p = planAgMode(g, "sql2", false)!;
    expect(p.other).toEqual(expect.objectContaining({ nodes: ["sql1"], probe: expect.objectContaining({ value: "PRIMARY" }) }));
    expect(p.steps.every((s) => s.target === "other")).toBe(true);
    expect(p.steps[p.steps.length - 1].sql).toContain("AVAILABILITY_MODE = SYNCHRONOUS_COMMIT");
  });

  it("identificadores e literais escapados", () => {
    expect(sqlIdent("a]b")).toBe("[a]]b]");
    expect(sqlStr("o'brien")).toBe("N'o''brien'");
  });
});

describe("parseAddress", () => {
  it("host:porta, host,porta (SQL Server) e só host (porta da conexão)", () => {
    expect(parseAddress("127.0.0.1:21434", 1433)).toEqual(["127.0.0.1", 21434]);
    expect(parseAddress(" sql2 , 1433 ", 11433)).toEqual(["sql2", 1433]);
    expect(parseAddress("sql2", 11433)).toEqual(["sql2", 11433]);
  });
});

describe("addressGuesses", () => {
  it("lembrado primeiro, depois nó:porta e, em conexão local, as portas vizinhas (sem o próprio endereço)", () => {
    const g = addressGuesses("localhost", 21433, ["sql2"], () => undefined);
    expect(g.slice(0, 3)).toEqual(["sql2:21433", "localhost:21434", "localhost:21432"]);
    expect(g).not.toContain("localhost:21433");
    expect(addressGuesses("localhost", 21433, ["sql2"], () => "127.0.0.1:21434")[0]).toBe("127.0.0.1:21434");
  });

  it("servidor remoto: só nó:porta", () => {
    expect(addressGuesses("sql1.corp", 1433, ["sql2", "sql3"], () => undefined)).toEqual(["sql2:1433", "sql3:1433"]);
  });
});

describe("slots de replicação", () => {
  const slot = (extra: Record<string, string | null> = {}) => ({
    slot: "old_replica",
    tipo: "physical",
    banco: null,
    ativo: "",
    wal_status: "extended",
    retido_bytes: String(5 * 1024 ** 3),
    margem_bytes: null,
    mesmo_banco: "sim",
    ...extra,
  });
  const pg = topo({ kind: "pg" });

  it("remove slot inativo: confere que segue inativo e só então remove (literal escapado)", () => {
    const p = rowActions(pg, "slots", slot({ slot: "a'b" }))[0];
    expect(p.confirmWord).toBe("a'b");
    expect(p.steps.map((s) => s.sql?.replace(/\s+/g, " "))).toEqual([
      "SELECT CASE WHEN active THEN 'ativo' ELSE 'ok' END FROM pg_replication_slots WHERE slot_name = 'a''b'",
      "SELECT pg_drop_replication_slot('a''b')",
    ]);
    expect(p.steps[0].expect?.value).toBe("ok");
  });

  it("sem ação para slot ativo ou lógico de outro banco; aviso de slot de membro do Patroni", () => {
    expect(rowActions(pg, "slots", slot({ ativo: "sim" }))).toEqual([]);
    expect(rowActions(pg, "slots", slot({ tipo: "logical", banco: "outro", mesmo_banco: "" }))).toEqual([]);
    const patroni = topo({ kind: "patroni", nodes: [node("pg-2", "replica")] });
    expect(planDropSlot(slot({ slot: "pg_2" }), patroni)!.warnings).toHaveLength(2);
  });
});

describe("Slots de replicação: criar", () => {
  const patroni = (role: Topo["role"]) =>
    topo({ kind: "patroni", role, nodes: [node("pg1", "primary"), node("pg-2", "replica"), node("pg3", "replica")] });

  it("nome: só [a-z0-9_], até 63", () => {
    expect(slotNameError("pg3")).toBeNull();
    expect(slotNameError("")).toBeTruthy();
    expect(slotNameError("PG3")).toBeTruthy();
    expect(slotNameError("a-b")).toBeTruthy();
    expect(slotNameError("a".repeat(64))).toBeTruthy();
  });

  it("físico: confere que não existe e cria já reservando WAL", () => {
    const p = planCreateSlot({ name: "pg3", logical: false, plugin: "" }, topo({ kind: "pg" }))!;
    expect(p.confirmWord).toBe("pg3");
    expect(p.steps.map((s) => s.sql)).toEqual([
      "SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_replication_slots WHERE slot_name = 'pg3') THEN 'existe' ELSE 'ok' END",
      "SELECT pg_create_physical_replication_slot('pg3', true)",
    ]);
    expect(p.steps[0].expect?.value).toBe("ok");
  });

  it("lógico com plugin; nome ou plugin inválido não monta plano", () => {
    expect(planCreateSlot({ name: "cdc", logical: true, plugin: "wal2json" }, topo({ kind: "pg" }))!.steps[1].sql).toBe(
      "SELECT pg_create_logical_replication_slot('cdc', 'wal2json')",
    );
    expect(planCreateSlot({ name: "x';--", logical: false, plugin: "" }, topo({ kind: "pg" }))).toBeNull();
    expect(planCreateSlot({ name: "cdc", logical: true, plugin: "a b" }, topo({ kind: "pg" }))).toBeNull();
  });

  it("Patroni: slot de membro avisa que ele recria; slot avulso numa réplica avisa que ele remove", () => {
    expect(planCreateSlot({ name: "pg_2", logical: false, plugin: "" }, patroni("primary"))!.warnings).toHaveLength(2);
    expect(planCreateSlot({ name: "avulso", logical: false, plugin: "" }, patroni("primary"))!.warnings).toHaveLength(1);
    expect(planCreateSlot({ name: "avulso", logical: false, plugin: "" }, patroni("replica"))!.warnings).toHaveLength(2);
  });

  it("membros sem slot neste nó (nome normalizado como o Patroni faz)", () => {
    expect(missingMemberSlots(patroni("primary"), ["pg_2"])).toEqual(["pg1", "pg3"]);
    expect(missingMemberSlots(topo({ kind: "pg" }), [])).toEqual([]);
  });
});

describe("Always On: retomar banco", () => {
  const ag = (local: string): Topo =>
    topo({
      kind: "ag",
      ag: [
        {
          name: "ag1",
          clusterType: "NONE",
          requiredSync: 0,
          databases: ["loja"],
          replicas: ["sql1", "sql2"].map((r) => ({ grupo: "ag1", replica: r, papel: r === "sql1" ? "PRIMARY" : "SECONDARY", saude: "HEALTHY", este_no: r === local ? "sim" : "" })),
        },
      ],
    });
  const row = (extra: Record<string, string | null>) => ({ grupo: "ag1", replica: "sql2", banco: "loja", sincronizacao: "NOT SYNCHRONIZING", suspenso: "SUSPEND_FROM_USER", ...extra });

  it("banco suspenso na réplica desta conexão: confere o nó, retoma e espera sincronizar", () => {
    const [p] = rowActions(ag("sql2"), "agDatabases", row({}));
    expect(p.other).toBeUndefined();
    expect(p.steps.map((s) => [s.target, s.sql?.split("\n")[0]])).toEqual([
      ["here", "SELECT ar.replica_server_name FROM sys.availability_replicas ar"],
      ["here", "ALTER DATABASE [loja] SET HADR RESUME"],
      ["here", "SELECT CASE WHEN drs.is_suspended = 0 AND drs.synchronization_state_desc IN ('SYNCHRONIZED', 'SYNCHRONIZING') THEN 'ok'"],
    ]);
    expect(p.steps[2].retry).toBeDefined();
  });

  it("réplica de outro nó: roda na conexão do outro nó; banco saudável não tem ação", () => {
    const [p] = rowActions(ag("sql1"), "agDatabases", row({}));
    expect(p.steps.every((s) => s.target === "other")).toBe(true);
    expect(p.other?.nodes).toEqual(["sql2"]);
    expect(rowActions(ag("sql1"), "agDatabases", row({ sincronizacao: "SYNCHRONIZED", suspenso: "" }))).toEqual([]);
    expect(planAgResume(ag("sql1"), row({ sincronizacao: "NOT SYNCHRONIZING", suspenso: "" }))).not.toBeNull();
  });

  it("vários AGs: o papel desta conexão vale por grupo (primário do ag1, secundário do ag2)", () => {
    const rep = (grupo: string, replica: string, papel: string, este_no = "") => ({ grupo, replica, papel, modo: "SYNCHRONOUS_COMMIT", saude: "HEALTHY", este_no });
    const t: Topo = topo({
      kind: "ag",
      role: "primary",
      ag: [
        { name: "ag1", clusterType: "NONE", requiredSync: 0, databases: [], replicas: [rep("ag1", "sql1", "PRIMARY", "sim"), rep("ag1", "sql2", "SECONDARY")] },
        { name: "ag2", clusterType: "NONE", requiredSync: 0, databases: [], replicas: [rep("ag2", "sql2", "PRIMARY"), rep("ag2", "sql1", "SECONDARY", "sim")] },
      ],
    });
    const n = (name: string, role: "primary" | "replica", local = false) => ({ name, role, state: "HEALTHY", healthy: true, lag: null, local });
    // ag1: daqui (primário) dá para mandar o failover ao sql2
    expect(nodeActions(t, n("ag1/sql2", "replica")).some((p) => p.id.startsWith("ag-failover"))).toBe(true);
    // ag2: daqui somos secundário: mudar o modo do sql2 roda na conexão do primário, não aqui
    const mode = nodeActions(t, n("ag2/sql2", "primary")).find((p) => !p.id.startsWith("ag-failover"))!;
    expect(mode.steps.every((s) => s.target === "other")).toBe(true);
  });

  it("gravações travadas: retomar o secundário síncrono e, por último, baixar a exigência (destrutivo)", () => {
    const base = ag("sql1");
    const g = { ...base.ag![0], requiredSync: 1, writeBlocked: { ok: 0, need: 1 }, replicas: base.ag![0].replicas.map((r) => ({ ...r, modo: "SYNCHRONOUS_COMMIT" })) };
    const t: Topo = {
      ...base,
      ag: [g],
      sections: [{ id: "agDatabases", title: "", empty: "", table: { columns: ["grupo", "replica", "banco", "sincronizacao", "suspenso"], rows: [["ag1", "sql2", "loja", "NOT SYNCHRONIZING", "SUSPEND_FROM_PARTNER"]] } }],
    };
    const plans = blockedActions(t, g);
    expect(plans.map((p) => p.id)).toEqual(["ag-resume:ag1:sql2:loja", "ag-required:ag1"]);
    const lower = plans[1];
    expect(lower.danger).toBe(true);
    expect(lower.steps[1]).toEqual(expect.objectContaining({ target: "here", sql: "ALTER AVAILABILITY GROUP [ag1] SET (REQUIRED_SYNCHRONIZED_SECONDARIES_TO_COMMIT = 0)" }));
    // daqui sendo secundário: roda na conexão do primário
    const fromSecondary = { ...g, replicas: g.replicas.map((r) => ({ ...r, este_no: r.replica === "sql2" ? "sim" : "" })) };
    const lowerThere = blockedActions({ ...t, ag: [fromSecondary] }, fromSecondary).find((p) => p.id === "ag-required:ag1")!;
    expect(lowerThere.steps.every((s) => s.target === "other")).toBe(true);
    expect(blockedActions(t, { ...g, writeBlocked: undefined })).toEqual([]);
  });

  it("no cartão do nó: retomar vem primeiro (ação principal) quando há banco suspenso nele", () => {
    const withDbs = (suspenso: string, sinc: string): Topo => ({
      ...ag("sql2"),
      sections: [{ id: "agDatabases", title: "", empty: "", table: { columns: ["grupo", "replica", "banco", "sincronizacao", "suspenso"], rows: [["ag1", "sql2", "loja", sinc, suspenso]] } }],
    });
    const node = { name: "sql2", role: "replica" as const, state: "NOT_HEALTHY", healthy: false, lag: null, local: true };
    const [first] = nodeActions(withDbs("SUSPEND_FROM_PARTNER", "NOT SYNCHRONIZING"), node);
    expect(first.id).toBe("ag-resume:ag1:sql2:loja");
    expect(nodeActions(withDbs("", "SYNCHRONIZED"), node).some((p) => p.id.startsWith("ag-resume"))).toBe(false);
  });
});

describe("diálogo: fases e virada", () => {
  it("fase pela posição: conferências antes, mudança, conferências depois; a explícita vale", () => {
    const step = (expectOk: boolean, phase?: "check" | "apply" | "verify") => ({ target: "here" as const, label: "", sql: "x", ...(expectOk ? { expect: { value: "ok", error: "" } } : {}), phase });
    expect(stepPhases([step(true), step(false), step(false), step(true)])).toEqual(["check", "apply", "apply", "verify"]);
    expect(stepPhases([step(true), step(false, "check"), step(true), step(false), step(false, "verify")])).toEqual(["check", "check", "check", "apply", "verify"]);
    expect(stepPhases([step(true)])).toEqual(["check"]);
  });

  it("failover do AG sem cluster: a virada mostra quem desce e quem sobe; retomar fica na última fase", () => {
    const p = planAgFailover(
      { name: "ag1", clusterType: "NONE", requiredSync: 0, databases: ["loja"], replicas: [
        { grupo: "ag1", replica: "sql1", papel: "PRIMARY", saude: "HEALTHY", este_no: "sim", modo: "SYNCHRONOUS_COMMIT" },
        { grupo: "ag1", replica: "sql2", papel: "SECONDARY", saude: "HEALTHY", este_no: "", modo: "SYNCHRONOUS_COMMIT" },
      ] },
      "sql2",
      "primary",
    )!;
    expect(p.changes?.map((c) => [c.node, c.fromTone, c.toTone])).toEqual([
      ["sql1", "primary", "replica"],
      ["sql2", "replica", "primary"],
    ]);
    const phases = stepPhases(p.steps);
    expect(p.steps.filter((_, i) => phases[i] === "apply").map((s) => s.sql?.split("\n")[0])).toEqual([
      "ALTER AVAILABILITY GROUP [ag1] SET (REQUIRED_SYNCHRONIZED_SECONDARIES_TO_COMMIT = 1)",
      "ALTER AVAILABILITY GROUP [ag1] OFFLINE",
      "ALTER AVAILABILITY GROUP [ag1] FORCE_FAILOVER_ALLOW_DATA_LOSS",
      "ALTER AVAILABILITY GROUP [ag1] SET (ROLE = SECONDARY)",
    ]);
    expect(phases.slice(-2)).toEqual(["verify", "verify"]);
  });
});
