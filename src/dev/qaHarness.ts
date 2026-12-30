// QA visual: renderiza o App REAL no navegador (sem Tauri), com o backend
// simulado por @tauri-apps/api/mocks. Serve para revisar telas, idiomas e
// temas sem abrir o app nativo. Uso: `npm run qa` (abre /qa.html).
//
// Parâmetros da URL:
//   ?lang=pt|en   idioma da UI (padrão: o salvo, senão en)
//   ?fresh=1      zera o localStorage → fluxo de primeira execução (conexão Demo)
//   ?theme=light  tema Claro (padrão: belt.ran, escuro)
//   ?audit=empty  log de auditoria dos agentes vazio (mostra o guia inicial de agentes)
//   ?wide=60      todo SELECT devolve um resultado com 60 colunas (rolagem horizontal do grid)
//   ?multi=2      todo SELECT devolve N result sets (layout empilhado)
//   ?dmlfirst=1   …e o 1º result set é um comando sem linhas (como um INSERT antes do SELECT)
//   ?teams=1      liga o protótipo de Teams (Ctrl/Cmd+Shift+P → «Time…»)
//   ?clients=fresh nenhum cliente MCP conectado ainda (passo 1 do guia pendente)
//   ?ha=1         modo DBA com dois clusters vigiados (Patroni e Always On) e histórico (use com ?license=1)
//
// O «banco» é fictício: 3 tabelas (customers/orders/products) para o catálogo
// SQLite e uma grade de exemplo para qualquer SELECT. Não entra no bundle do
// app (o build só empacota index.html).
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { PG_SLOTS, TOPOLOGY } from "../topology";

const params = new URLSearchParams(window.location.search);
if (params.get("fresh") === "1") localStorage.clear();
const lang = params.get("lang");
if (lang === "pt" || lang === "en" || lang === "es") localStorage.setItem("beltran.lang", lang);
// ?theme=light|beltran: tema do app (para fotografar os dois).
const theme = params.get("theme");
if (theme === "light" || theme === "beltran" || theme === "dim") localStorage.setItem("beltran.theme", theme);

// ?teams=1: liga o protótipo de Teams (palette «Time: …»; nuvem simulada em localStorage).
if (params.get("teams") === "1") localStorage.setItem("beltran.teams.enabled", "1");

mockWindows("main");

// ?ha=1: conexões de cluster (PostgreSQL+Patroni e SQL Server Always On), modo DBA ligado,
// as duas vigiadas e um histórico de atraso/eventos para o painel de clusters.
const HA = params.get("ha") === "1";
if (HA) {
  localStorage.setItem("beltran.dbamode", "1");
  const base = { host: "10.0.0.1", user: "dba", password: "" };
  localStorage.setItem("beltran.profiles", JSON.stringify([
    { ...base, id: "qa-pg", name: "pg-prod", driver: "postgres", port: 5432, database: "postgres", options: { patroniUrl: "http://10.0.0.1:8008" } },
    { ...base, id: "qa-ag", name: "sql-prod", driver: "sqlserver", port: 1433, database: "master" },
  ]));
}
async function haStore(name: string): Promise<string> {
  if (name === "ha-watch.json") return JSON.stringify({ watched: ["qa-pg", "qa-ag"], notify: true });
  if (name !== "ha-history.json") return "";
  // i18n só depois do ?lang= aplicado (import estático leria o idioma antes).
  const { t: tr } = await import("../i18n");
  const now = Date.now();
  const pts = (f: (i: number) => number) => Array.from({ length: 120 }, (_, i) => [now - (120 - i) * 30_000, Math.max(0, Math.round(f(i)))]);
  return JSON.stringify({
    history: {
      "qa-pg": { unit: "bytes", series: { pg2: pts(() => 0), pg3: pts((i) => 400_000 + Math.sin(i / 8) * 300_000 + (i > 90 ? (i - 90) * 60_000 : 0)) } },
      "qa-ag": { unit: "bytes", series: { sql2: pts((i) => 20_000 + Math.cos(i / 5) * 15_000) } },
    },
    events: [
      { id: "e1", at: now - 50 * 60_000, profileId: "qa-pg", profileName: "pg-prod", kind: "failover", severity: "crit", text: tr("ha.ev.failover", { from: "pg2", to: "pg1" }) },
      { id: "e2", at: now - 20 * 60_000, profileId: "qa-ag", profileName: "sql-prod", kind: "notice", severity: "warn", text: tr("topo.backup.noFull", { db: "master" }) },
      { id: "e3", at: now - 5 * 60_000, profileId: "qa-pg", profileName: "pg-prod", kind: "lag", severity: "warn", text: tr("ha.ev.lag", { node: "pg3", lag: "1.0 MB" }) },
    ],
  });
}
/** Colunas na ordem dos aliases da query real (`… AS alias`), para as respostas fictícias. */
const aliases = (sql: string | undefined) => [...(sql ?? "").matchAll(/\bAS\s+(\w+)\s*(?:,|$)/gim)].map((m) => m[1]);
function haAnswer(sql: string) {
  if (/pg_is_in_recovery\(\) AS in_recovery/.test(sql)) return outcome([resultSet(["in_recovery"], [["f"]])]);
  if (/FROM pg_stat_replication/.test(sql)) return outcome([resultSet(aliases(TOPOLOGY.postgres!.replicas), [["pg2", "10.0.0.2", "streaming", "sync", "0"], ["pg3", "10.0.0.3", "streaming", "async", "1048576"]])]);
  if (/FROM pg_stat_archiver/.test(sql)) return outcome([resultSet(aliases(TOPOLOGY.postgres!.backups), [["on", "pgbackrest --stanza=main archive-push %p", "18233", "00000003000000A1000000F2", "2026-10-12 15:41:07", "0", null, "f"]])]);
  if (/IsHadrEnabled/.test(sql)) return outcome([resultSet(["hadr"], [["1"]])]);
  if (/FROM sys\.availability_groups ag\s+JOIN sys\.availability_replicas/.test(sql)) {
    return outcome([resultSet(
      aliases(TOPOLOGY.sqlserver!.cluster),
      [
        ["ag1", "sql1", "PRIMARY", "SYNCHRONOUS_COMMIT", "AUTOMATIC", "WSFC", "1", "CONNECTED", "HEALTHY", "ag1-listener:1433", "sim"],
        ["ag1", "sql2", "SECONDARY", "SYNCHRONOUS_COMMIT", "AUTOMATIC", "WSFC", "1", "CONNECTED", "HEALTHY", "ag1-listener:1433", ""],
        ["ag1", "sql3", "SECONDARY", "ASYNCHRONOUS_COMMIT", "MANUAL", "WSFC", "1", "DISCONNECTED", "NOT_HEALTHY", "ag1-listener:1433", ""],
        // ag2: este nó é secundário; do primário (sql2) só se sabe o nome.
        ["ag2", "sql2", "PRIMARY", "SYNCHRONOUS_COMMIT", "MANUAL", "WSFC", "1", "", "", null, ""],
        ["ag2", "sql1", "SECONDARY", "SYNCHRONOUS_COMMIT", "MANUAL", "WSFC", "1", "CONNECTED", "HEALTHY", null, "sim"],
      ],
    )]);
  }
  if (/FROM sys\.dm_hadr_database_replica_states drs/.test(sql)) {
    return outcome([resultSet(
      aliases(TOPOLOGY.sqlserver!.databases),
      [["ag1", "sql1", "loja", "SYNCHRONIZED", "HEALTHY", "", null, null, "2026-10-12 15:42:10"], ["ag1", "sql2", "loja", "NOT SYNCHRONIZING", "NOT_HEALTHY", "SUSPEND_FROM_USER", "0", "12", "2026-10-12 15:42:10"], ["ag2", "sql1", "rh", "SYNCHRONIZED", "HEALTHY", "", "0", "0", "2026-10-12 15:41:55"]],
    )]);
  }
  if (/FROM msdb\.dbo\.backupset|LEFT JOIN msdb\.dbo\.backupset/.test(sql)) {
    return outcome([resultSet(
      aliases(TOPOLOGY.sqlserver!.backups),
      [["loja", "FULL", "2026-10-11 23:00:12", "2026-10-12 12:00:03", "2026-10-12 15:30:00", "16", "12", "sim"], ["master", "SIMPLE", null, null, null, null, null, null]],
    )]);
  }
  return null;
}

const TABLES = ["customers", "orders", "products"];
const COLS: Record<string, Array<[string, string, number]>> = {
  customers: [["id", "INTEGER", 1], ["name", "TEXT", 0], ["email", "TEXT", 0], ["created_at", "TEXT", 0]],
  orders: [["id", "INTEGER", 1], ["customer_id", "INTEGER", 0], ["total", "REAL", 0], ["status", "TEXT", 0]],
  products: [["id", "INTEGER", 1], ["title", "TEXT", 0], ["price", "REAL", 0]],
};

type Cell = string | null;
const resultSet = (columns: string[], rows: Cell[][], affected: number | null = null) => ({
  columns: columns.map((name) => ({ name, type_name: "" })),
  rows,
  truncated: false,
  affected_rows: affected,
});
const outcome = (sets: ReturnType<typeof resultSet>[]) => ({
  result_sets: sets,
  elapsed_ms: 7,
  messages: [],
  reconnected: false,
});

/** Resposta fictícia para o SQL enviado pelo app. */
/** `SELECT current_database()` devolve o banco da sessão: cada `create_session` anota o banco pedido. */
const sessionDb = new Map<string, string>();
// pg_hba do cluster Patroni simulado (?ha=1): começa fora do Patroni; o «set_hba» grava aqui.
let qaHba: string[] | null = null;
// Parâmetros do cluster simulado; um «set_params» com parâmetro de restart deixa os nós pendentes.
const qaParams: Record<string, unknown> = { max_connections: 100, work_mem: "4MB" };
let qaPending = false;
const QA_HBA_FILE = ["local all all trust", "host replication replicator 0.0.0.0/0 scram-sha-256", "host all all 0.0.0.0/0 scram-sha-256"];

function qaPendingOf() {
  return qaPending
    ? { pending_restart: true, pending_restart_reason: { max_connections: { old_value: "100", new_value: String(qaParams.max_connections) } } }
    : {};
}

function answerFor(sql: string, sessionId?: unknown) {
  if (/pg_read_file\(current_setting\('hba_file'\)\)/.test(sql)) {
    return outcome([resultSet(["pg_read_file"], [[["# PostgreSQL Client Authentication", ...(qaHba ?? QA_HBA_FILE)].join("\n")]])]);
  }
  if (/pg_hba_file_rules/.test(sql)) return outcome([resultSet(["line_number", "error"], [])]);
  if (/FROM pg_replication_slots\s+ORDER BY retido_bytes/.test(sql)) {
    return outcome([
      resultSet(aliases(PG_SLOTS), [
        ["pg2", "physical", null, "sim", "reserved", "0", null, "sim"],
        ["pg3", "physical", null, "sim", "reserved", "1048576", null, "sim"],
        ["debezium_loja", "logical", "postgres", "", "extended", String(7 * 1024 ** 3), null, "sim"],
      ]),
    ]);
  }
  if (/FROM pg_settings ORDER BY name/.test(sql)) {
    const cols = ["name", "setting", "unit", "context", "vartype", "enumvals", "min_val", "max_val", "pending_restart", "short_desc"];
    return outcome([
      resultSet(cols, [
        ["max_connections", "100", null, "postmaster", "integer", null, "1", "262143", qaPending ? "true" : "false", "Sets the maximum number of concurrent connections."],
        ["shared_buffers", "16384", "8kB", "postmaster", "integer", null, "16", "1073741823", "false", "Sets the number of shared memory buffers used by the server."],
        ["work_mem", "4096", "kB", "user", "integer", null, "64", "2147483647", "false", "Sets the maximum memory to be used for query workspaces."],
        ["log_min_duration_statement", "-1", "ms", "superuser", "integer", null, "-1", "2147483647", "false", "Sets the minimum execution time above which statements will be logged."],
        ["wal_compression", "off", null, "superuser", "enum", "pglz,lz4,zstd,on,off", null, null, "false", "Compresses full-page writes written in WAL file."],
        ["port", "5432", null, "postmaster", "integer", null, "1", "65535", "false", "Sets the TCP port the server listens on."],
      ]),
    ]);
  }
  if (/current_database\(\)|db_name\(\)/i.test(sql)) return outcome([resultSet(["db"], [[sessionDb.get(String(sessionId)) ?? "postgres"]])]);
  const out = answer(sql);
  // ?multi=N / ?dmlfirst=1: cenários de vários result sets para o layout empilhado e a barra de exportação.
  const q = new URLSearchParams(location.search);
  const multi = Number(q.get("multi") ?? 0);
  const dmlFirst = q.get("dmlfirst") === "1";
  const isSelect = /^select/i.test(sql.replace(/^(\s*--[^\n]*\n)+/, "").trim()) && !/sqlite_master|pg_|information_schema/i.test(sql);
  if (!isSelect || (!(multi > 1) && !dmlFirst)) return out;
  const sets = multi > 1 ? Array.from({ length: multi }, () => out.result_sets[0]) : out.result_sets;
  return { ...out, result_sets: dmlFirst ? [resultSet([], [], 3), ...sets] : sets };
}

function answer(sql: string) {
  // Vários comandos (`a; b`): um resultado por comando, como um banco de verdade.
  const parts = sql.split(";").map((x) => x.trim()).filter(Boolean);
  if (parts.length > 1) return { ...outcome([]), result_sets: parts.flatMap((p) => answerOne(p).result_sets) };
  return answerOne(sql);
}

function answerOne(sql: string) {
  const s = sql.trim();
  const ha = HA ? haAnswer(s) : null;
  if (ha) return ha;
  // ?wide=N: SELECT comum devolve N colunas (testa a rolagem horizontal do grid).
  const wide = Number(new URLSearchParams(location.search).get("wide") ?? 0);
  if (wide > 0 && /^select/i.test(s.replace(/^(\s*--[^\n]*\n)+/, "").trim()) && !/sqlite_master|current_database|db_name|information_schema|pg_/i.test(s)) {
    const cols = Array.from({ length: wide }, (_, i) => `coluna_com_nome_longo_${i + 1}`);
    return outcome([resultSet(cols, [1, 2, 3, 4, 5].map((r) => cols.map((_, c) => `cell ${r}.${c + 1}`)))]);
  }
  // prévia da escrita do agente (WritePreview): contagem das linhas atingidas
  if (/AS belt_preview/i.test(s)) return outcome([resultSet(["count"], [["1312"]])]);
  if (/sqlite_master/i.test(s) && /'table'/i.test(s)) return outcome([resultSet(["name"], TABLES.map((t) => [t]))]);
  if (/sqlite_master/i.test(s)) return outcome([resultSet(["name"], [])]);
  const info = /PRAGMA table_info\("([^"]+)"\)/i.exec(s);
  if (info) {
    const cols = COLS[info[1]] ?? [];
    return outcome([
      resultSet(
        ["cid", "name", "type", "notnull", "dflt_value", "pk"],
        cols.map(([n, ty, pk], i) => [String(i), n, ty, "0", null, String(pk)]),
      ),
    ]);
  }
  if (/^PRAGMA/i.test(s)) return outcome([resultSet(["x"], [])]);
  if (/^(insert|update|delete|create|drop|alter)/i.test(s)) return outcome([resultSet([], [], 3)]);
  return outcome([
    resultSet(["id", "name", "email", "total", "status"], [
      ["1", "Ana Lima", "ana@example.com", "1250.5", "active"],
      ["2", "Bruno Costa", "bruno@example.com", "89.9", "pending"],
      ["3", "Carla Rocha", null, "4300", "done"],
      ["4", "Diego Kim", "diego@example.com", "12.75", "active"],
      ["5", "Elena Nunes", "elena@example.com", "990", "cancelled"],
    ]),
  ]);
}

/** Log de auditoria fictício do servidor MCP (aba «Atividade dos agentes»). */
const now = Date.now();
const AGENT_AUDIT = [
  { ts: now - 40_000, client: "claude-code 2.1.0", tool: "query", connection: "Demo (local)", connection_id: "qa-demo", driver: "sqlite", query: "SELECT status, count(*) AS n\nFROM orders\nGROUP BY status\nORDER BY n DESC", status: "ok", rows: 4, elapsed_ms: 12 },
  { ts: now - 95_000, client: "claude-code 2.1.0", tool: "query", connection: "prod-pg", connection_id: "qa-prod", driver: "postgres", environment: "production", query: "DELETE FROM sessions WHERE expires_at < now()", status: "blocked", elapsed_ms: 0, error: "write blocked: connection «prod-pg» is production for agents" },
  { ts: now - 180_000, client: "codex 0.9.2", tool: "query", connection: "prod-pg", connection_id: "qa-prod", driver: "postgres", environment: "production", query: "SELECT * FROM events e JOIN users u ON u.id = e.user_id WHERE e.created_at > now() - interval '90 days'", status: "timeout", elapsed_ms: 60_004, error: "timed out after 60s and was cancelled on the server (limit for «prod-pg»; change it in belt.ran or pass a smaller timeout_seconds)" },
  { ts: now - 260_000, client: "claude-code 2.1.0", tool: "describe", connection: "prod-pg", connection_id: "qa-prod", driver: "postgres", environment: "production", query: "SELECT table_schema, table_name FROM information_schema.tables", status: "ok", rows: 38, elapsed_ms: 41 },
  { ts: now - 400_000, client: "claude-code 2.1.0", tool: "query", connection: "Demo (local)", connection_id: "qa-demo", driver: "sqlite", query: "SELECT * FROM ordrs", status: "error", elapsed_ms: 2, error: "no such table: ordrs" },
];

/** Biblioteca em pasta fictícia (~/Documents/belt.ran) em memória. */
const DOCS = "/Users/qa/Documents";
const LIB = `${DOCS}/belt.ran`;
const qaDirs = new Set<string>([DOCS, LIB, `${LIB}/Reports`]);
const qaFiles = new Map<string, string>([
  [`${LIB}/Repurchase by channel.md`, "---\nid: qa-doc-1\nemoji: 📈\ndriver: sqlite\ntags: [sales]\n---\n\n# Repurchase by channel\n\n```sql\nSELECT status, count(*) FROM orders GROUP BY status\n```\n"],
  [`${LIB}/Reports/Top customers.sql`, "-- belt.ran: id=qa-q-1 driver=sqlite tags=customers\nSELECT * FROM customers ORDER BY id LIMIT 10\n"],
  [`${LIB}/Team runbook.md`, "---\nid: qa-doc-2\n---\n\n```sql conn=analytics-eu\nSELECT 1\n```\n"],
  [`${LIB}/In conflict.md`, "---\nid: qa-doc-3\n---\n\n<<<<<<< HEAD\nSELECT 1\n=======\nSELECT 2\n>>>>>>> origin/main\n"],
]);
const parentOf = (p: string) => p.slice(0, p.lastIndexOf("/"));
const qaList = (path: string) => {
  if (!qaDirs.has(path)) throw new Error(`No such file or directory: ${path}`);
  const out: Array<{ name: string; path: string; is_dir: boolean }> = [];
  for (const d of qaDirs) if (parentOf(d) === path) out.push({ name: d.slice(path.length + 1), path: d, is_dir: true });
  for (const f of qaFiles.keys()) if (parentOf(f) === path) out.push({ name: f.slice(path.length + 1), path: f, is_dir: false });
  return out;
};

/** Pedido de escrita do agente esperando aprovação (id curto, como o de verdade). */
const qaApprovalRequest = () => ({ id: "a91f3c", ts: Date.now(), expires_at: Date.now() + 120_000, client: "claude-code 2.1.0", connection: "prod-pg", connection_id: "qa-prod", driver: "postgres", environment: "production", query: params.get("approval") === "big" ? QA_BIG_UPDATE : "DELETE FROM sessions\nWHERE expires_at < now() - interval '30 days';" });
/** `?approval=big`: UPDATE de várias colunas — a prévia mostra um diff longo (os botões têm de continuar à vista). */
const QA_BIG_UPDATE = "UPDATE customers SET name = 'x', email = 'x@y.z', city = 'Lisboa', country = 'PT', segment = 'b2b', status = 'inativo' WHERE id > 0";

/** `?approval=1`: o pedido já está na fila ao abrir. Em qualquer momento,
 *  `window.__qaApprove()` enfileira um (usado para fotografar o app com o diálogo por cima). */
const qaApprovals: Array<ReturnType<typeof qaApprovalRequest>> = params.get("approval") === "1" || params.get("approval") === "big" ? [qaApprovalRequest()] : [];
(window as unknown as { __qaApprove: () => void }).__qaApprove = () => void qaApprovals.push(qaApprovalRequest());

/** `?live=1`: simula uma query do agente em andamento (painel «Agente rodando»). */
const qaLive =
  params.get("live") === "1"
    ? [{ id: "qa-live-1", ts: Date.now() - 8_000, deadline: Date.now() + 600_000, client: "claude-code 2.1.0", tool: "query", connection: "prod-pg", connection_id: "qa-prod", driver: "postgres", environment: "production", query: "SELECT c.city, sum(o.total) FROM orders o JOIN customers c ON c.id = o.customer_id GROUP BY 1 ORDER BY 2 DESC" }]
    : [];

const qaClients = [
  { kind: "claude-code", state: params.get("clients") === "fresh" ? "not-connected" : "connected", config_path: "/Users/qa/.claude.json" },
  { kind: "claude-desktop", state: "not-connected", config_path: "/Users/qa/Library/Application Support/Claude/claude_desktop_config.json" },
  { kind: "cursor", state: "not-installed", config_path: "/Users/qa/.cursor/mcp.json" },
  { kind: "codex", state: "outdated", config_path: "/Users/qa/.codex/config.toml" },
];

let seq = 0;
// `gates.json` é relido após cada gravação (várias telas o mostram): guarda em memória.
let qaGates = "";
/** O Gate de produção que os pedidos de aprovação e a auditoria citam («prod-pg», `qa-prod`): sempre presente,
 *  para a prévia da escrita (WritePreview) achar o Gate e o painel Agentes mostrar dois Gates. */
const QA_PROD_GATE = { id: "qa-prod", name: "prod-pg", description: "Production app database: orders, customers, sessions.", driver: "postgres", host: "db.internal", port: 5432, user: "agent_ro",
  database: "app", tls: "require", environment: "production", writes: "approve" };
function withProdGate(raw: string): string {
  let list: Array<{ id?: string }> = [];
  try { list = raw.trim() ? JSON.parse(raw) : []; } catch { return raw; }
  if (!Array.isArray(list) || list.some((g) => g?.id === QA_PROD_GATE.id)) return raw;
  return JSON.stringify([...list, QA_PROD_GATE]);
}
mockIPC((cmd, payload) => {
  const p = (payload ?? {}) as Record<string, unknown>;
  switch (cmd) {
    case "os_platform":
      return "macos";
    case "agent_audit":
      return params.get("audit") === "empty" ? [] : AGENT_AUDIT;
    case "ensure_demo_database":
      return "/Users/qa/Library/Application Support/com.beltran.app/demo.sqlite";
    case "agent_clients":
      return qaClients;
    case "agent_approvals_pending":
      return qaApprovals;
    case "agent_live":
      return qaLive;
    case "agent_live_cancel":
      qaLive.splice(0, qaLive.length);
      return null;
    case "agent_approval_decide":
      qaApprovals.splice(0, qaApprovals.length);
      return null;
    case "agent_client_connect":
    case "agent_client_disconnect": {
      const c = qaClients.find((x) => x.kind === p.kind)!;
      c.state = cmd === "agent_client_connect" ? "connected" : "not-connected";
      return c;
    }
    case "agent_mcp_command":
      return "claude mcp add --scope user beltran -- /Applications/belt.ran.app/Contents/MacOS/beltran mcp";
    case "read_app_store":
      if (HA && String(p.name).startsWith("ha-")) return haStore(String(p.name));
      return p.name === "gates.json" ? withProdGate(qaGates) : "";
    case "write_app_store":
      if (p.name === "gates.json") qaGates = String(p.content ?? "");
      return null;
    case "keychain_get":
      return "";
    case "create_session": {
      // ?slow=4000 → conexão lenta (banco remoto), para ver «Conectando…» e Cancelar.
      const id = `qa-session-${++seq}`;
      sessionDb.set(id, String((p.profile as { database?: string | null } | undefined)?.database ?? "postgres"));
      const slow = Number(new URLSearchParams(location.search).get("slow") ?? 0);
      return slow > 0 ? new Promise((resolve) => setTimeout(() => resolve(id), slow)) : id;
    }
    case "execute":
      // `window.__qaCalls`: cada execute com a sessão em que rodou (conferir troca de banco/conexão).
      ((window as unknown as { __qaCalls?: unknown[] }).__qaCalls ??= []).push({ session: p.sessionId, sql: String(p.sql ?? "") });
      return answerFor(String(p.sql ?? ""), p.sessionId);
    case "plugin:path|resolve_directory":
      return DOCS;
    case "list_dir":
      return qaList(String(p.path));
    case "read_text_file": {
      const c = qaFiles.get(String(p.path));
      if (c === undefined) throw new Error(`No such file: ${p.path}`);
      return c;
    }
    case "save_text_file":
      qaFiles.set(String(p.path), String(p.content));
      return null;
    case "create_dir": {
      let d = String(p.path);
      while (d && !qaDirs.has(d)) {
        qaDirs.add(d);
        d = parentOf(d);
      }
      return null;
    }
    case "rename_path": {
      const from = String(p.from);
      const to = String(p.to);
      if (qaFiles.has(from)) {
        qaFiles.set(to, qaFiles.get(from)!);
        qaFiles.delete(from);
      } else {
        for (const d of [...qaDirs]) if (d === from || d.startsWith(`${from}/`)) { qaDirs.delete(d); qaDirs.add(to + d.slice(from.length)); }
        for (const [f, c] of [...qaFiles]) if (f.startsWith(`${from}/`)) { qaFiles.delete(f); qaFiles.set(to + f.slice(from.length), c); }
      }
      return null;
    }
    case "move_to_trash": {
      const path = String(p.path);
      qaFiles.delete(path);
      for (const d of [...qaDirs]) if (d === path || d.startsWith(`${path}/`)) qaDirs.delete(d);
      for (const f of [...qaFiles.keys()]) if (f.startsWith(`${path}/`)) qaFiles.delete(f);
      return null;
    }
    // ?license=1 → licença ativa (topologia do modo DBA liberada).
    case "license_status":
    case "license_activate":
      return params.get("license") === "1" || cmd === "license_activate"
        ? { state: "valid", license: { id: "qa", sub: "QA", features: ["dba"], iat: 0, exp: null }, reason: null }
        : { state: "none", license: null, reason: null };
    case "license_remove":
      return { state: "none", license: null, reason: null };
    case "patroni_cluster":
      return { scope: "qa-cluster", members: [
        { name: "pg1", role: "leader", state: "running", host: "10.0.0.1", port: 5432, timeline: 3, ...qaPendingOf() },
        { name: "pg2", role: "sync_standby", state: "streaming", host: "10.0.0.2", port: 5432, timeline: 3, lag: 0, ...qaPendingOf() },
        { name: "pg3", role: "replica", state: "streaming", host: "10.0.0.3", port: 5432, timeline: 3, lag: 1048576, ...qaPendingOf() },
      ] };
    case "patroni_config":
      return { ttl: 30, loop_wait: 10, synchronous_mode: true, postgresql: { parameters: qaParams, ...(qaHba ? { pg_hba: qaHba } : {}) } };
    case "patroni_member": {
      // API de cada nó simulada em portas seguidas: 8008 = pg1, 8009 = pg2, 8010 = pg3.
      const port = Number(new URL(String(p.url)).port || 8008);
      return { state: "running", role: port === 8008 ? "primary" : "replica", pending_restart: qaPending || undefined, patroni: { name: `pg${port - 8007}` } };
    }
    case "patroni_action":
      if (p.action === "set_hba") qaHba = (p.lines as string[]).slice();
      if (p.action === "set_params") {
        for (const [k, v] of Object.entries(p.params as Record<string, unknown>)) {
          if (v === null) delete qaParams[k];
          else qaParams[k] = v;
          if (k === "max_connections" || k === "shared_buffers") qaPending = true;
        }
      }
      if (p.action === "restart") qaPending = false;
      return p.action === "switchover" ? `Successfully switched over to "${p.candidate}"` : "";
    case "test_connection":
      return { server_version: "3.46.0", elapsed_ms: 4 };
    case "plugin:event|listen":
      return ++seq;
    case "plugin:app|version":
      return "0.0.0-qa";
    default:
      // write_app_store, keychain_set, close_session, cancel, updater, notificação…
      return null;
  }
});

void import("../main");
