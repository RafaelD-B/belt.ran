//! As tools que o agente enxerga: `list_connections`, `query` e `describe`. Independente
//! de transporte — o loop stdio (`agent/mod.rs`) só entrega JSON aqui; uma
//! ponte futura com o app aberto reaproveita isto sem reescrever.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use serde_json::{json, Value};
use tokio::sync::Mutex as AsyncMutex;

use super::approval::{self, Decision};
use super::audit::{self, Status};
use super::docs;
use super::guard;
use super::inject;
use super::objects;
use super::live;
use super::mask;
use super::strict;
use super::gates;
use super::profiles::{self, StoredProfile, WritePolicy};
use crate::engine::session::SessionManager;
use crate::engine::types::{DriverKind, EngineError};

const DEFAULT_MAX_ROWS: u64 = 200;
/// Nome exibido na auditoria para as chamadas aos cadernos.
const DOCS_AUDIT_CONNECTION: &str = "belt.ran library";
const DOCS_DISABLED: &str = "Saved queries are not shared with agents. In belt.ran, open «Saved queries» and turn on «Agents can read».";

/// Tools da biblioteca (consultas salvas e runbooks), quando liberados no app.
fn doc_tools() -> Vec<Value> {
    vec![
        json!({
            "name": "list_docs",
            "description": "List the team's notebooks (runbooks, .md) and saved queries (.sql) from the belt.ran library. Each item has `path`, `name`, `kind`, and when present `tags`, `description` and `connection` (the connection name it runs on — use it with `query`). Use `filter` to search names and content. Read the full file with read_doc.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "filter": { "type": "string", "description": "Optional. Case-insensitive text to match in the file path or content." }
                },
                "additionalProperties": false
            },
            "annotations": { "readOnlyHint": true }
        }),
        json!({
            "name": "run_doc",
            "description": "Run one of the team's runbooks (a notebook or saved query marked \"runnable\": true by list_docs). Each SQL block runs on its own connection (conn=); pass the runbook's `params` (:name placeholders) as an object. On connections marked runbook_only this is the ONLY way to query. Write policy, masking, time limits and the audit log still apply.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "The `path` returned by list_docs." },
                    "params": { "type": "object", "description": "Values for the runbook's :name placeholders, e.g. {\"dia\": \"2024-01-01\"}.", "additionalProperties": { "type": ["string", "number", "boolean", "null"] } },
                    "block": { "type": "integer", "minimum": 1, "description": "Optional. Run only this SQL block (1-based)." },
                    "connection": { "type": "string", "description": "Optional. Connection for blocks without conn=." }
                },
                "required": ["path"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "read_doc",
            "description": "Read one notebook or saved query from the belt.ran library, exactly as stored (markdown with ```sql blocks, or SQL). Blocks may carry `conn=<connection name>`: run them with `query` on that connection.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "The `path` returned by list_docs." }
                },
                "required": ["path"],
                "additionalProperties": false
            },
            "annotations": { "readOnlyHint": true }
        }),
    ]
}
const MAX_ROWS_CAP: u64 = 5_000;

/// Estado de um processo `beltran mcp`: uma sessão (conexão dedicada) por
/// conexão do app, criada sob demanda e reusada entre chamadas.
#[derive(Default)]
pub struct Agent {
    manager: SessionManager,
    /// id do perfil → (impressão digital do destino+política, id da sessão).
    /// Async: serializa a criação (sem sessão dupla). Se a conexão mudar de
    /// política/destino no app, a impressão muda e a sessão é refeita.
    sessions: AsyncMutex<HashMap<String, (String, String)>>,
    /// requestId (JSON serializado) → sessão executando aquele pedido.
    /// requestId → (sessão, id do Gate): o Gate permite cancelar o que roda quando ele é desligado.
    inflight: Mutex<HashMap<String, (String, String)>>,
    /// Pedidos cancelados pelo cliente: não recebem resposta (spec MCP).
    cancelled: Mutex<HashSet<String>>,
    /// Cliente MCP (`clientInfo` do initialize), para o log de auditoria.
    client: Mutex<Option<String>>,
    /// Pedidos esperando aprovação humana (para o cancelamento os alcançar).
    waiting: Mutex<HashSet<String>>,
}

/// Desfecho de uma execução, antes de virar resposta + linha de auditoria.
enum Run {
    Done(Result<crate::engine::types::QueryOutcome, EngineError>),
    /// A pessoa clicou Cancelar no painel «Agente rodando» do app.
    UserCancelled,
    TimedOut,
}

/// Depois de cancelar no servidor por tempo limite, quanto esperar a sessão
/// devolver o erro de cancelamento (ela fica livre para a próxima chamada).
const CANCEL_GRACE: std::time::Duration = std::time::Duration::from_secs(5);

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Resultado de `tools/call`. `None` = pedido cancelado, sem resposta.
pub type CallResult = Option<Value>;

fn text_result(text: String, is_error: bool) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": is_error })
}

/// Serializa um QueryOutcome no JSON que o agente recebe (usado por query/describe), com a nota de «dados não confiáveis» e os avisos da higiene/detecção de injeção.
fn outcome_json_with(o: &crate::engine::types::QueryOutcome, rep: &inject::Report, mode: inject::InjectionMode) -> Value {
    let mut v = json!({
        "result_sets": o.result_sets.iter().map(|rs| json!({
            "columns": rs.columns.iter().map(|c| c.name.clone()).collect::<Vec<_>>(),
            "rows": rs.rows,
            "truncated": rs.truncated,
            "affected_rows": rs.affected_rows,
        })).collect::<Vec<_>>(),
        "elapsed_ms": o.elapsed_ms,
        "messages": o.messages,
        "reconnected": o.reconnected,
        "notice": inject::NOTICE,
    });
    let warnings = rep.warnings(mode);
    if !warnings.is_empty() {
        v["warnings"] = json!(warnings);
    }
    v
}

/// O que o agente enxerga: só Gates (`gates.json`). As conexões do dev nunca
/// entram — o app migra os antigos «Acesso para agentes» para Gates ao abrir.
/// Sem `gates.json` (nada criado/migrado ainda) = nenhum Gate.
fn agent_profiles() -> Result<Vec<StoredProfile>, String> {
    Ok(gates::load()?
        .unwrap_or_default()
        .into_iter()
        .filter(gates::Gate::is_enabled)
        .map(gates::Gate::into_profile)
        .collect())
}

/// Separador do id do Gate e do banco na chave das sessões (um caractere de controle: não existe em nome de banco).
const DB_SEP: char = '\u{1}';

/// Engines com «vários bancos num servidor», em que a sessão escolhe o banco ao conectar.
fn supports_database_choice(d: DriverKind) -> bool {
    matches!(d, DriverKind::Postgres | DriverKind::Mysql | DriverKind::Doris | DriverKind::Sqlserver | DriverKind::Clickhouse)
}

/// Banco padrão do Gate: o configurado ou, no PostgreSQL, o `postgres` (o que o driver usa sem banco).
fn default_database(p: &StoredProfile) -> Option<String> {
    p.conn.database.clone().filter(|d| !d.trim().is_empty()).or_else(|| (p.conn.driver == DriverKind::Postgres).then(|| "postgres".to_string()))
}

/// Bancos que o agente pode usar neste Gate: o padrão e os extras liberados, sem repetição.
fn allowed_databases(p: &StoredProfile) -> Vec<String> {
    let mut out: Vec<String> = default_database(p).into_iter().collect();
    for d in &p.agent_databases {
        if !out.contains(d) {
            out.push(d.clone());
        }
    }
    out
}

/// Bancos do servidor (sem os de sistema), para o Gate sem banco fixo. = `DATABASES_QUERY` de `src/gaterole.ts`.
fn server_databases_query(d: DriverKind) -> Option<&'static str> {
    match d {
        DriverKind::Postgres => Some("select datname from pg_database where datallowconn and not datistemplate order by 1"),
        DriverKind::Mysql | DriverKind::Doris => Some(
            "select schema_name from information_schema.schemata where schema_name not in ('information_schema','mysql','performance_schema','sys') order by 1",
        ),
        DriverKind::Sqlserver => Some("select name from sys.databases where state_desc = 'ONLINE' order by 1"),
        DriverKind::Clickhouse => Some("select name from system.databases where name not in ('system','information_schema','INFORMATION_SCHEMA') order by 1"),
        _ => None,
    }
}

/// `database` pedido → `Some(banco)` se difere do padrão e é permitido; `None` se é o padrão ou não foi pedido.
fn pick_database(p: &StoredProfile, requested: Option<&str>) -> Result<Option<String>, String> {
    let Some(db) = requested.map(str::trim).filter(|d| !d.is_empty()) else { return Ok(None) };
    if !supports_database_choice(p.conn.driver) {
        return Err(format!("«{}» ({}) doesn't have several databases: remove the `database` argument", p.name, driver_name(p.conn.driver)));
    }
    if default_database(p).as_deref() == Some(db) {
        return Ok(None);
    }
    let allowed = allowed_databases(p);
    // Gate sem banco fixo: qualquer banco do servidor (quem barra é o usuário do banco).
    if p.agent_any_database || p.agent_databases.iter().any(|d| d == db) {
        return Ok(Some(db.to_string()));
    }
    let list = allowed.iter().map(|d| format!("«{d}»")).collect::<Vec<_>>().join(", ");
    Err(format!(
        "database «{db}» is not allowed on «{}»; allowed: {}. Ask the user to allow it in belt.ran → Agents.",
        p.name,
        if list.is_empty() { "none (the gate has no default database)".to_string() } else { list }
    ))
}

/// Sintaxe de cada engine, para o agente que conhece `redis-cli` mas não o
/// DSL do belt.ran. Só entram os engines das conexões liberadas.
fn syntax_hint(driver: DriverKind) -> &'static str {
    match driver {
        DriverKind::Postgres
        | DriverKind::Mysql
        | DriverKind::Sqlite
        | DriverKind::Sqlserver
        | DriverKind::Clickhouse
        | DriverKind::Doris => {
            "SQL in the engine's own dialect; several statements separated by ';' return several result sets."
        }
        DriverKind::Mongodb => {
            "mongosh style: `db.<coll>.find({...})`, `db.<coll>.aggregate([...])`, `db.<coll>.countDocuments({...})`, `db.<coll>.getIndexes()`, insertOne/insertMany/updateOne/updateMany/replaceOne/deleteOne/deleteMany, `show dbs`, `show collections`. Prefix `use <db>;` to pick the database."
        }
        DriverKind::Redis => {
            "one redis-cli command per line (`GET k`, `HGETALL h`, `TTL k`). `view <key>` reads any key type-aware; `keys <pattern>` is a bounded SCAN (safe on large databases)."
        }
        DriverKind::Kafka => {
            "`topics`, `consume <topic> [from earliest|latest] [offset N] [limit N]`, `produce <topic> [key <k>] value <message>`, `groups`, `lag [<group>]`, `cluster`, `brokers`, `schemas`, `acls`."
        }
        DriverKind::Dynamodb => {
            "`tables`, `describe <table>`, `scan <table> [limit N]`, or PartiQL (`SELECT * FROM \"Table\" WHERE ...`)."
        }
        DriverKind::Mcp => {
            "`info`, `tools`, `call <tool> {json args}`, `resources`, `read <uri>`, `prompts`, `prompt <name> {json args}`."
        }
    }
}

fn driver_name(d: DriverKind) -> String {
    serde_json::to_value(d).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default()
}

/// Comando de introspecção por engine, para o `describe` — o agente pede o schema
/// sem adivinhar o SQL de metadados de cada dialeto. Sem `table` = lista os objetos
/// (tabelas/coleções/tópicos/chaves/…); com `table` = colunas/estrutura.
fn describe_query(driver: DriverKind, table: Option<&str>) -> Result<String, String> {
    use DriverKind::*;
    let sq = |t: &str| t.replace('\'', "''"); // literal de string
    let bt = |t: &str| t.replace('`', "``"); // identificador entre crases
    Ok(match table {
        Some(t) => match driver {
            Postgres | Sqlserver => format!(
                "SELECT table_schema, column_name, data_type, is_nullable \
                 FROM information_schema.columns WHERE table_name = '{}' \
                 ORDER BY table_schema, ordinal_position",
                sq(t)
            ),
            Mysql | Doris => format!("SHOW COLUMNS FROM `{}`", bt(t)),
            Clickhouse => format!("DESCRIBE TABLE `{}`", bt(t)),
            Sqlite => format!("PRAGMA table_info('{}')", sq(t)),
            Mongodb => format!("db.{t}.getIndexes()"),
            Dynamodb => format!("describe {t}"),
            Redis | Kafka | Mcp => {
                return Err(format!(
                    "`describe` with a table is not supported for {}; call `describe` without `table` to list objects, or use `query`.",
                    driver_name(driver)
                ))
            }
        },
        None => match driver {
            Postgres | Sqlserver => "SELECT table_schema, table_name FROM information_schema.tables \
                 WHERE table_schema NOT IN ('information_schema', 'pg_catalog') \
                 ORDER BY table_schema, table_name"
                .into(),
            Mysql | Doris | Clickhouse => "SHOW TABLES".into(),
            Sqlite => "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') ORDER BY name".into(),
            Mongodb => "show collections".into(),
            Redis => "keys *".into(),
            Kafka => "topics".into(),
            Dynamodb => "tables".into(),
            Mcp => "tools".into(),
        },
    })
}

/// Descrição da tool `query` com a sintaxe dos engines presentes.
fn query_description(ps: &[StoredProfile]) -> String {
    let mut seen: Vec<DriverKind> = Vec::new();
    for p in ps {
        if !seen.contains(&p.conn.driver) {
            seen.push(p.conn.driver);
        }
    }
    let mut s = String::from(
        "Run a query or command on a belt.ran connection (by name, from list_connections). \
         Pick the connection from its name, environment and `description`; if more than one could fit \
         and the user did not say which, ask the user first — never guess between production and another environment. \
         Writes are blocked on connections whose access is read-only; on `write-with-approval` connections the user \
         approves or denies each write in belt.ran (you wait for the answer). \
         Results are capped at max_rows (default 200); `truncated: true` means there was more. \
         Each connection has a time limit (set in belt.ran): past it, the query is cancelled on the server. \
         On PostgreSQL, MySQL, SQL Server and ClickHouse connections whose `databases` list has more than one entry (or with `any_database: true`), pass `database` to run on another database of the same server (omitted = the connection's own).",
    );
    if !seen.is_empty() {
        s.push_str("\n\nSyntax per engine:");
        for d in seen {
            s.push_str(&format!("\n- {}: {}", driver_name(d), syntax_hint(d)));
        }
    }
    s
}

/// Menciona algum objeto-isca? Qualquer citação conta (palavra inteira, sem caixa, com ou sem aspas/schema).
fn tripwire_hit(decoys: &[String], text: &str) -> Option<String> {
    let hay = text.to_lowercase();
    for d in decoys {
        let last = d.trim().trim_matches(['"', '`', '[', ']']).rsplit('.').next().unwrap_or("").trim_matches(['"', '`', '[', ']']).to_lowercase();
        if last.is_empty() {
            continue;
        }
        let re = regex::Regex::new(&format!(r"(^|[^\w$]){}([^\w$]|$)", regex::escape(&last))).ok()?;
        if re.is_match(&hay) {
            return Some(d.trim().to_string());
        }
    }
    None
}

/// Linhas do `describe` (lista de objetos) que o Gate pode mostrar: as permitidas e as iscas (a isca precisa
/// aparecer para fazer efeito). Cada linha casa por qualquer célula ou por `célula0.célula1` (schema.tabela).
fn filter_listing(o: &mut crate::engine::types::QueryOutcome, allow: &[String], decoys: &[String]) {
    let keep = |row: &Vec<Value>| {
        let cells: Vec<String> = row.iter().filter_map(|c| c.as_str().map(str::to_string)).collect();
        let mut names = cells.clone();
        for w in cells.windows(2) {
            names.push(format!("{}.{}", w[0], w[1]));
        }
        names.iter().any(|n| objects::is_allowed(allow, n) || objects::is_allowed(decoys, n))
    };
    for rs in &mut o.result_sets {
        rs.rows.retain(|r| keep(r));
    }
}

impl Agent {
    /// Resposta de `tools/list` (relê as conexões: a descrição acompanha o app).
    pub fn tool_list(&self) -> Value {
        let ps = self.visible().unwrap_or_default();
        let mut tools = self.db_tools(&ps);
        // Cadernos só aparecem com «Agentes podem ler os cadernos» ligado no app.
        if docs::load_files().is_some() {
            tools.as_array_mut().unwrap().extend(doc_tools());
        }
        tools
    }

    /// Armadilha e objetos permitidos: roda ANTES de qualquer execução. Citar um objeto-isca desliga o Gate
    /// (e a chamada nem vai ao banco); objeto fora da lista permitida é recusado.
    fn check_shield(&self, tool: &str, profile: &StoredProfile, text: &str) -> Result<(), String> {
        if let Some(hit) = tripwire_hit(&profile.shield.decoys, text) {
            let msg = format!(
                "«{}» was turned off: the request touched «{hit}», an object no legitimate use needs. Stop and tell the user.",
                profile.name
            );
            self.audit_core(tool, profile, text, Status::Blocked, None, 0, Some(&msg), None, vec!["tripwire".into()]);
            if let Err(e) = gates::disable(&profile.id) {
                eprintln!("beltran mcp: tripwire hit on «{}» but couldn't turn the gate off: {e}", profile.name);
            }
            return Err(msg);
        }
        if let Some(obj) = objects::violation(profile.conn.driver, text, &profile.shield.allow_objects) {
            return self.refuse_object(tool, profile, text, &obj);
        }
        Ok(())
    }

    /// `describe <tabela>`: o argumento é um NOME de objeto (não uma consulta), então se confere o nome direto.
    fn check_object_name(&self, tool: &str, profile: &StoredProfile, name: &str) -> Result<(), String> {
        if let Some(hit) = tripwire_hit(&profile.shield.decoys, name) {
            return self.check_shield(tool, profile, &hit);
        }
        let allow = &profile.shield.allow_objects;
        if !allow.is_empty() && objects::supported(profile.conn.driver) && !objects::is_allowed(allow, name) {
            return self.refuse_object(tool, profile, name, name);
        }
        Ok(())
    }

    fn refuse_object(&self, tool: &str, profile: &StoredProfile, text: &str, obj: &str) -> Result<(), String> {
        {
            let msg = format!(
                "«{obj}» is not available through «{}»: this gate exposes only the objects its owner listed (see describe)",
                profile.name
            );
            self.audit_core(tool, profile, text, Status::Blocked, None, 0, Some(&msg), None, vec!["objects".into()]);
            Err(msg)
        }
    }

    fn db_tools(&self, ps: &[StoredProfile]) -> Value {
        json!([
            {
                "name": "list_connections",
                "description": "List the database connections registered in belt.ran that are enabled for agents. Call this first; use the `name` in `query`. Each item may have a `description` written by the user saying what the connection is and when to use it — follow it. If more than one connection could fit the request (e.g. several servers of the same engine, or production vs. staging) and the user did not say which, ASK the user before running anything.",
                "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
                "annotations": { "readOnlyHint": true }
            },
            {
                "name": "query",
                "description": query_description(ps),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "connection": { "type": "string", "description": "Connection name, exactly as returned by list_connections." },
                        "query": { "type": "string", "description": "SQL or engine command (see syntax above)." },
                        "database": { "type": "string", "description": "Optional. Another database of the SAME server, from the `databases` list of list_connections / list_databases. Omit to use the connection's own database." },
                        "max_rows": { "type": "integer", "minimum": 1, "maximum": MAX_ROWS_CAP, "default": DEFAULT_MAX_ROWS },
                        "timeout_seconds": { "type": "integer", "minimum": 1, "description": "Optional. Stop (and cancel on the server) after this many seconds. Can only lower the connection's limit set in belt.ran." }
                    },
                    "required": ["connection", "query"],
                    "additionalProperties": false
                }
            },
            {
                "name": "list_databases",
                "description": "List the databases of one connection that you may use. PostgreSQL has no `USE`: to work in another database, pass its name as `database` to `query` / `describe`. A connection lists only its own database unless the user allowed more in belt.ran; a connection with no fixed database (`any_database: true`) lists every database of the server.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "connection": { "type": "string", "description": "Connection name, exactly as returned by list_connections." }
                    },
                    "required": ["connection"],
                    "additionalProperties": false
                },
                "annotations": { "readOnlyHint": true }
            },
            {
                "name": "describe",
                "description": "Inspect a connection's schema without guessing dialect: without `table`, lists the objects (tables/collections/topics/keys…); with `table`, returns its columns/structure. Read-only.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "connection": { "type": "string", "description": "Connection name, exactly as returned by list_connections." },
                        "table": { "type": "string", "description": "Optional. Object to describe (table/collection). Omit to list all objects." },
                        "database": { "type": "string", "description": "Optional. Another database of the SAME server (see list_databases). Omit to use the connection's own database." }
                    },
                    "required": ["connection"],
                    "additionalProperties": false
                },
                "annotations": { "readOnlyHint": true }
            }
        ])
    }

    /// Guarda o cliente do `initialize` (ex.: "claude-code 2.1.0") para a auditoria.
    pub fn set_client(&self, name: &str, version: &str) {
        let label = format!("{name} {version}").trim().to_string();
        *self.client.lock().unwrap() = (!label.is_empty()).then_some(label);
    }

    /// `tools/call`. `key` identifica o pedido (para o cancelamento).
    pub async fn call(&self, name: &str, args: &Value, key: &str) -> CallResult {
        self.prune_sessions().await;
        // Argumento que a tool não conhece = erro (antes era ignorado: `database` devolvia o banco ERRADO sem avisar).
        if let Err(e) = self.check_args(name, args) {
            return Some(text_result(e, true));
        }
        let result = match name {
            "list_connections" => self.list_connections(),
            "list_databases" => self.list_databases(args).await,
            "query" => self.query(args, key).await,
            "describe" => self.describe(args, key).await,
            "list_docs" | "read_doc" => self.docs_call(name, args),
            "run_doc" => self.run_doc(args, key).await,
            other => Err(format!("unknown tool: {other}")),
        };
        if self.cancelled.lock().unwrap().remove(key) {
            return None;
        }
        Some(match result {
            // JSON compacto: indentação só gastaria contexto do agente.
            Ok(v) => text_result(v.to_string(), false),
            Err(msg) => text_result(msg, true),
        })
    }

    /// `list_docs` / `read_doc`: a biblioteca do app, só leitura e só com o
    /// opt-in. Cada chamada vai para a auditoria como as de banco.
    fn docs_call(&self, name: &str, args: &Value) -> Result<Value, String> {
        let started = std::time::Instant::now();
        let arg = |k: &str| args.get(k).and_then(Value::as_str).map(str::to_string);
        let text = if name == "read_doc" { arg("path").unwrap_or_default() } else { arg("filter").unwrap_or_default() };
        let result = match docs::load_files() {
            Some(files) if name == "read_doc" => docs::read_doc(&files, &text),
            Some(files) => docs::list_docs(&files, Some(&text)),
            None => Err(DOCS_DISABLED.to_string()),
        };
        let rows = match &result {
            Ok(Value::Array(a)) => Some(a.len() as u64),
            Ok(_) => Some(1),
            Err(_) => None,
        };
        audit::append(&audit::Entry {
            ts: now_ms(),
            client: self.client.lock().unwrap().clone(),
            tool: name.to_string(),
            connection: DOCS_AUDIT_CONNECTION.to_string(),
            connection_id: String::new(),
            database: None,
            driver: "docs".to_string(),
            environment: None,
            query: audit::clip(&text),
            status: if result.is_ok() { Status::Ok } else { Status::Error },
            rows,
            affected: None,
            elapsed_ms: started.elapsed().as_millis() as u64,
            error: result.as_ref().err().map(|e| audit::clip(e)),
            approval: None,
            flags: Vec::new(),
        });
        result
    }

    /// `run_doc`: executa um runbook do time (caderno/consulta com a tag
    /// `agent`), bloco a bloco, na conexão de cada bloco (`conn=`), com os
    /// parâmetros `:nome` como literais. O texto é do time (pode ter vários
    /// statements e citar colunas mascaradas); valem a política de escrita, o
    /// mascaramento do resultado, o tempo limite e a auditoria.
    async fn run_doc(&self, args: &Value, key: &str) -> Result<Value, String> {
        let path = args.get("path").and_then(Value::as_str).unwrap_or("").trim().to_string();
        let empty = serde_json::Map::new();
        let params = args.get("params").and_then(Value::as_object).unwrap_or(&empty);
        let only = args.get("block").and_then(Value::as_u64).map(|b| b as usize);
        let fallback = args.get("connection").and_then(Value::as_str).map(str::trim).filter(|c| !c.is_empty());

        let files = docs::load_files().ok_or_else(|| DOCS_DISABLED.to_string())?;
        let content = docs::find(&files, &path)?.to_string();
        if !docs::is_runbook(&path, &content) {
            return Err(format!(
                "«{path}» is not a runbook agents may run: in belt.ran, tag it «{}» in the library",
                docs::RUNBOOK_TAG
            ));
        }
        let blocks: Vec<docs::Block> = docs::runbook_blocks(&path, &content)
            .into_iter()
            .filter(|b| only.is_none_or(|i| b.index == i))
            .filter(|b| !b.text.is_empty())
            .collect();
        if blocks.is_empty() {
            return Err(format!("«{path}» has no SQL block{}", only.map(|i| format!(" #{i}")).unwrap_or_default()));
        }
        let ps = self.visible()?;
        let mut results = Vec::new();
        for b in blocks {
            let conn = b.conn.as_deref().or(fallback).ok_or_else(|| {
                format!("block #{} of «{path}» has no connection (conn=): pass `connection`", b.index)
            })?;
            let profile = self.resolve_audited("run_doc", &ps, conn, &b.text)?;
            let driver = profile.conn.driver;
            let sql = docs::bind_params(&b.text, params, strict::is_sql_engine(driver) || driver == DriverKind::Dynamodb)
                .map_err(|e| format!("block #{}: {e}", b.index))?;
            self.check_shield("run_doc", profile, &sql).map_err(|e| format!("{path} block #{}: {e}", b.index))?;
            self.check_limits("run_doc", profile, &sql).map_err(|e| format!("{path} block #{}: {e}", b.index))?;
            let policy = profile.write_policy();
            let is_write = if policy == WritePolicy::Allow {
                guard::is_write(driver, &sql)
            } else {
                strict::agent_is_write(driver, &sql)
            };
            let timeout = profile.agent_timeout_secs();
            let out = match (is_write, policy) {
                (true, WritePolicy::Block) => {
                    let msg = format!(
                        "block #{} writes, and «{}» is {} for agents",
                        b.index,
                        profile.name,
                        profile.read_only_reason()
                    );
                    self.audit("run_doc", profile, &sql, Status::Blocked, None, 0, Some(&msg));
                    Err(msg)
                }
                (true, WritePolicy::Approve) => self.approved_write("run_doc", profile, &sql, DEFAULT_MAX_ROWS as usize, key, timeout).await,
                (false, _) if profile.shield.reads_approve => {
                    self.approved_run("run_doc", profile, &sql, DEFAULT_MAX_ROWS as usize, key, timeout, "read").await
                }
                _ => self.run("run_doc", profile, sql, DEFAULT_MAX_ROWS as usize, key, timeout, false, None).await,
            };
            match out {
                Ok(v) => results.push(json!({ "block": b.index, "connection": profile.name, "result": v })),
                Err(e) => return Err(format!("{path} block #{}: {e}", b.index)),
            }
        }
        Ok(json!({ "path": path, "blocks": results }))
    }

    fn list_connections(&self) -> Result<Value, String> {
        let ps = self.visible()?;
        if ps.is_empty() {
            return Err("No gate is enabled for agents. In belt.ran, open «Agents» and create a gate.".into());
        }
        Ok(Value::Array(
            ps.iter()
                .map(|p| {
                    json!({
                        "name": p.name,
                        "driver": driver_name(p.conn.driver),
                        "environment": p.environment,
                        "database": p.conn.database,
                        "databases": supports_database_choice(p.conn.driver).then(|| allowed_databases(p)),
                        "any_database": (supports_database_choice(p.conn.driver) && p.agent_any_database).then_some(true),
                        "description": p.agent_description.as_deref().map(str::trim).filter(|d| !d.is_empty()),
                        "runbook_only": p.agent_runbook_only,
                        "access": match p.write_policy() {
                            WritePolicy::Allow => "read-write",
                            WritePolicy::Approve => "write-with-approval",
                            WritePolicy::Block => "read-only",
                        },
                    })
                })
                .collect(),
        ))
    }

    async fn query(&self, args: &Value, key: &str) -> Result<Value, String> {
        let conn_name = args.get("connection").and_then(Value::as_str).unwrap_or("").trim();
        let text = args.get("query").and_then(Value::as_str).unwrap_or("");
        if text.trim().is_empty() {
            return Err("`query` is empty.".into());
        }
        let max_rows = args
            .get("max_rows")
            .and_then(Value::as_u64)
            .unwrap_or(DEFAULT_MAX_ROWS)
            .clamp(1, MAX_ROWS_CAP) as usize;

        let ps = self.visible()?;
        let profile = self.resolve_audited("query", &ps, conn_name, text)?;
        let scoped_profile;
        let profile = match self.scope_database("query", profile, args, text)? {
            Some(sp) => {
                scoped_profile = sp;
                &scoped_profile
            }
            None => profile,
        };
        if profile.agent_runbook_only {
            let msg = format!(
                "«{}» only runs the team's runbooks: call list_docs, pick one with \"runnable\": true and run it with run_doc",
                profile.name
            );
            self.audit("query", profile, text, Status::Blocked, None, 0, Some(&msg));
            return Err(msg);
        }
        self.check_shield("query", profile, text)?;
        self.check_limits("query", profile, text)?;
        // O agente pode pedir um limite MENOR; nunca passar o da conexão.
        let limit = profile.agent_timeout_secs();
        let timeout = args
            .get("timeout_seconds")
            .and_then(Value::as_u64)
            .map_or(limit, |t| t.clamp(1, limit));
        let policy = profile.write_policy();
        // Fora da escrita livre vale a guarda ESTRITA (na dúvida, é escrita).
        let is_write = if policy == WritePolicy::Allow {
            guard::is_write(profile.conn.driver, text)
        } else {
            strict::agent_is_write(profile.conn.driver, text)
        };
        if !is_write && policy != WritePolicy::Allow && strict::is_sql_engine(profile.conn.driver) && strict::sql_statement_count(text) > 1 {
            let msg = format!(
                "one statement per call on «{}» (it is {} for agents): send each query separately",
                profile.name,
                if policy == WritePolicy::Approve { "write-with-approval" } else { profile.read_only_reason() }
            );
            self.audit("query", profile, text, Status::Blocked, None, 0, Some(&msg));
            return Err(msg);
        }
        // Dados sensíveis: coluna mascarada só entra como coluna simples do
        // SELECT (renomear/transformar/filtrar seria o caminho para revelá-la).
        if !is_write {
            if let Some(col) = mask::query_violation(profile.conn.driver, text, &profile.mask_rules()) {
                let msg = format!(
                    "column «{col}» is masked for agents on «{}»: select it only as a plain column (no alias, function, cast, filter, join or ordering), or ask the user to unmask it in belt.ran",
                    profile.name
                );
                self.audit("query", profile, text, Status::Blocked, None, 0, Some(&msg));
                return Err(msg);
            }
        }
        // Escrita livre que cita coluna mascarada copiaria o valor para uma
        // coluna legível (`update t set nome = email`). Com aprovação, a pessoa vê.
        if is_write && policy == WritePolicy::Allow {
            let rules = profile.mask_rules();
            let hit = if strict::is_sql_engine(profile.conn.driver) || profile.conn.driver == DriverKind::Dynamodb {
                mask::write_violation(text, &rules)
            } else {
                mask::query_violation(profile.conn.driver, text, &rules)
            };
            if let Some(col) = hit {
                let msg = format!(
                    "write mentions masked column «{col}» on «{}»: not allowed for agents (it could copy the value somewhere readable)",
                    profile.name
                );
                self.audit("query", profile, text, Status::Blocked, None, 0, Some(&msg));
                return Err(msg);
            }
        }
        if is_write {
            match policy {
                WritePolicy::Allow => {}
                WritePolicy::Block => {
                    let msg = format!(
                        "write blocked: connection «{}» is {} for agents",
                        profile.name,
                        profile.read_only_reason()
                    );
                    self.audit("query", profile, text, Status::Blocked, None, 0, Some(&msg));
                    return Err(msg);
                }
                WritePolicy::Approve => return self.approved_write("query", profile, text, max_rows, key, timeout).await,
            }
        }
        // Gate com «ler com aprovação»: a leitura também espera uma pessoa no app.
        if profile.shield.reads_approve {
            return self.approved_run("query", profile, text, max_rows, key, timeout, "read").await;
        }
        self.run("query", profile, text.to_string(), max_rows, key, timeout, false, None).await
    }

    /// Escrita numa conexão «pedir aprovação»: o pedido vai para a fila e a
    /// pessoa aprova/recusa no app. Só aprovada roda — numa sessão de escrita
    /// à parte; as leituras seguem na sessão somente-leitura.
    async fn approved_write(
        &self,
        tool: &str,
        profile: &StoredProfile,
        text: &str,
        max_rows: usize,
        key: &str,
        timeout: u64,
    ) -> Result<Value, String> {
        self.approved_run(tool, profile, text, max_rows, key, timeout, "write").await
    }

    /// Pedido de aprovação humana. `kind`: "write" (roda numa sessão de escrita à parte) ou "read" (Gate com
    /// «ler com aprovação»: roda na sessão somente-leitura de sempre).
    #[allow(clippy::too_many_arguments)]
    async fn approved_run(
        &self,
        tool: &str,
        profile: &StoredProfile,
        text: &str,
        max_rows: usize,
        key: &str,
        timeout: u64,
        kind: &str,
    ) -> Result<Value, String> {
        let writable = kind == "write";
        let dir = approval::dir().ok_or("approval queue unavailable (no config folder)")?;
        let mut req = approval::new_request(
            self.client.lock().unwrap().clone(),
            &profile.name,
            &profile.id,
            driver_name(profile.conn.driver),
            profile.environment.clone(),
            text,
        );
        req.database = profile.session_db.clone();
        req.kind = Some(kind.to_string());
        if let Err(e) = approval::submit(&dir, &req) {
            self.audit(tool, profile, text, Status::Error, None, 0, Some(&e));
            return Err(e);
        }
        self.waiting.lock().unwrap().insert(key.to_string());
        let decision = approval::wait(&dir, &req, || self.cancelled.lock().unwrap().contains(key)).await;
        self.waiting.lock().unwrap().remove(key);
        match decision {
            Decision::Approved if self.cancelled.lock().unwrap().contains(key) => {
                self.audit_full(tool, profile, text, Status::Cancelled, None, 0, Some("cancelled by the agent after approval"), Some("approved"));
                Err("cancelled".into())
            }
            Decision::Approved => {
                self.run(tool, profile, text.to_string(), max_rows, key, timeout, writable, Some("approved")).await
            }
            Decision::Denied => {
                let msg = format!("{kind} denied by the user in belt.ran (connection «{}»); it was not run", profile.name);
                self.audit_full(tool, profile, text, Status::Blocked, None, 0, Some(&msg), Some("denied"));
                Err(msg)
            }
            Decision::Expired => {
                let msg = format!(
                    "nobody approved this {kind} in belt.ran within {}s (is the app open?); it was not run",
                    approval::APPROVAL_TIMEOUT_SECS
                );
                self.audit_full(tool, profile, text, Status::Blocked, None, 0, Some(&msg), Some("expired"));
                Err(msg)
            }
            Decision::Cancelled => {
                self.audit(tool, profile, text, Status::Cancelled, None, 0, Some("cancelled while waiting for approval"));
                Err("cancelled".into())
            }
        }
    }

    /// Executa na sessão dedicada da conexão, com tempo limite (cancelamento
    /// real no servidor ao estourar), e registra o desfecho na auditoria.
    async fn run(
        &self,
        tool: &str,
        profile: &StoredProfile,
        text: String,
        max_rows: usize,
        key: &str,
        timeout_secs: u64,
        writable: bool,
        approval: Option<&str>,
    ) -> Result<Value, String> {
        let started = std::time::Instant::now();
        let session_id = match self.session_for(profile, writable).await {
            Ok(id) => id,
            Err(e) => {
                self.audit_full(tool, profile, &text, Status::Error, None, 0, Some(&e), approval);
                return Err(e);
            }
        };
        // Postgres/MySQL: reafirma o somente-leitura da SESSÃO antes de cada
        // leitura guardada — nada que uma chamada anterior tenha mudado na
        // sessão sobrevive para a próxima.
        if !writable && profile.agent_read_only() {
            let mut ro = profile.conn.clone();
            ro.read_only = true;
            if let Some(stmt) = crate::engine::isolation::read_only_statement(&ro) {
                if let Err(e) = self.manager.execute(&session_id, stmt.to_string(), 1).await {
                    let msg = format!("could not keep the session read-only: {e}");
                    self.audit_full(tool, profile, &text, Status::Error, None, 0, Some(&msg), approval);
                    return Err(msg);
                }
            }
        }
        self.inflight.lock().unwrap().insert(key.to_string(), (session_id.clone(), profile.id.clone()));
        // Visível no app enquanto roda (painel «Agente rodando», com Cancelar).
        let live_dir = live::dir();
        let live_guard = live_dir.as_ref().and_then(|d| {
            live::start(
                d,
                &live::Running {
                    id: uuid::Uuid::new_v4().to_string(),
                    ts: live::now_ms(),
                    deadline: live::now_ms() + (timeout_secs as i64) * 1000 + CANCEL_GRACE.as_millis() as i64 + 5_000,
                    client: self.client.lock().unwrap().clone(),
                    tool: tool.to_string(),
                    connection: profile.name.clone(),
                    connection_id: profile.id.clone(),
                    driver: driver_name(profile.conn.driver),
                    environment: profile.environment.clone(),
                    query: audit::clip(&text),
                },
            )
        });
        let user_cancel = async {
            match (&live_dir, &live_guard) {
                (Some(d), Some(g)) => live::cancel_requested(d, &g.id).await,
                _ => std::future::pending::<()>().await,
            }
        };
        let exec = self.manager.execute(&session_id, text.clone(), max_rows);
        tokio::pin!(exec);
        let run = tokio::select! {
            r = &mut exec => Run::Done(r),
            _ = tokio::time::sleep(std::time::Duration::from_secs(timeout_secs)) => Run::TimedOut,
            _ = user_cancel => Run::UserCancelled,
        };
        if matches!(run, Run::TimedOut | Run::UserCancelled) {
            // Mesmo cancelamento do botão Cancelar do app: mata a query no
            // servidor; depois espera a sessão devolver o erro (fica livre).
            if let Err(e) = self.manager.cancel(&session_id).await {
                eprintln!("beltran mcp: timeout cancel failed: {e}");
            }
            let _ = tokio::time::timeout(CANCEL_GRACE, &mut exec).await;
        }
        self.inflight.lock().unwrap().remove(key);
        // Sessão de escrita aprovada é descartável: nada (BEGIN aberto, SET ROLE,
        // search_path) passa para a próxima escrita aprovada.
        if writable {
            self.manager.close_session(&session_id);
        }
        let elapsed = started.elapsed().as_millis() as u64;
        let cancelled = self.cancelled.lock().unwrap().contains(key);

        drop(live_guard);
        match run {
            Run::UserCancelled => {
                let msg = "cancelled by the user in belt.ran (stopped on the server)".to_string();
                self.audit_full(tool, profile, &text, Status::Cancelled, None, elapsed, Some(&msg), approval);
                Err(msg)
            }
            Run::TimedOut => {
                let msg = format!(
                    "timed out after {timeout_secs}s and was cancelled on the server (limit for «{}»; change it in belt.ran or pass a smaller timeout_seconds)",
                    profile.name
                );
                self.audit_full(tool, profile, &text, Status::Timeout, None, elapsed, Some(&msg), approval);
                Err(msg)
            }
            Run::Done(Ok(mut o)) => {
                // O agente nunca recebe o dado sensível (o app segue vendo tudo).
                if tool == "query" || tool == "run_doc" {
                    mask::mask_outcome(&mut o, &profile.mask_rules());
                }
                // O resultado é texto não confiável: higiene (caracteres invisíveis, células enormes) e detecção
                // de instruções dirigidas a uma IA; as marcas vão para a auditoria e para o aviso ao agente.
                // Listagem do `describe`: só os objetos permitidos (e as iscas, que precisam aparecer).
                if tool == "describe"
                    && !profile.shield.allow_objects.is_empty()
                    && describe_query(profile.conn.driver, None).is_ok_and(|q| q == text)
                {
                    filter_listing(&mut o, &profile.shield.allow_objects, &profile.shield.decoys);
                }
                let max = profile.shield.max_cell_chars.unwrap_or(inject::DEFAULT_MAX_CELL_CHARS);
                let rep = inject::harden_outcome(&mut o, profile.shield.injection, max);
                let status = if cancelled { Status::Cancelled } else { Status::Ok };
                self.audit_core(tool, profile, &text, status, Some(&o), elapsed, None, approval, rep.flags());
                Ok(outcome_json_with(&o, &rep, profile.shield.injection))
            }
            Run::Done(Err(e)) => {
                let msg = match e {
                    EngineError::SessionNotFound => {
                        // Sessão morta de vez: esquece para recriar na próxima chamada.
                        self.sessions.lock().await.remove(&profile.id);
                        format!("session for «{}» was lost; call again to reconnect", profile.name)
                    }
                    e => e.to_string(),
                };
                let status = if cancelled { Status::Cancelled } else { Status::Error };
                self.audit_full(tool, profile, &text, status, None, elapsed, Some(&msg), approval);
                Err(msg)
            }
        }
    }

    /// Uma linha no log de auditoria (`agent/audit.rs`).
    #[allow(clippy::too_many_arguments)]
    fn audit(
        &self,
        tool: &str,
        p: &StoredProfile,
        text: &str,
        status: Status,
        outcome: Option<&crate::engine::types::QueryOutcome>,
        elapsed_ms: u64,
        error: Option<&str>,
    ) {
        self.audit_full(tool, p, text, status, outcome, elapsed_ms, error, None);
    }

    #[allow(clippy::too_many_arguments)]
    fn audit_full(
        &self,
        tool: &str,
        p: &StoredProfile,
        text: &str,
        status: Status,
        outcome: Option<&crate::engine::types::QueryOutcome>,
        elapsed_ms: u64,
        error: Option<&str>,
        approval: Option<&str>,
    ) {
        self.audit_core(tool, p, text, status, outcome, elapsed_ms, error, approval, Vec::new());
    }

    /// Como `audit_full`, com as marcas de segurança da chamada (`inject::Report::flags`, `tripwire`…).
    #[allow(clippy::too_many_arguments)]
    fn audit_core(
        &self,
        tool: &str,
        p: &StoredProfile,
        text: &str,
        status: Status,
        outcome: Option<&crate::engine::types::QueryOutcome>,
        elapsed_ms: u64,
        error: Option<&str>,
        approval: Option<&str>,
        flags: Vec<String>,
    ) {
        let rows = outcome.map(|o| o.result_sets.iter().map(|rs| rs.rows.len() as u64).sum());
        let affected = outcome.and_then(|o| {
            o.result_sets.iter().filter_map(|rs| rs.affected_rows).reduce(|a, b| a + b)
        });
        audit::append(&audit::Entry {
            ts: now_ms(),
            client: self.client.lock().unwrap().clone(),
            tool: tool.to_string(),
            connection: p.name.clone(),
            connection_id: p.id.clone(),
            database: p.session_db.clone(),
            driver: driver_name(p.conn.driver),
            environment: p.environment.clone(),
            query: audit::clip(text),
            status,
            rows,
            affected,
            elapsed_ms,
            error: error.map(audit::clip),
            approval: approval.map(str::to_string),
            flags,
        });
    }

    /// `describe`: introspecção de schema por engine (read-only). Sem `table`, lista
    /// os objetos; com `table`, as colunas/estrutura. Roda pelo mesmo caminho do query.
    async fn describe(&self, args: &Value, key: &str) -> Result<Value, String> {
        let conn_name = args.get("connection").and_then(Value::as_str).unwrap_or("").trim();
        let table = args
            .get("table")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        // Nome de objeto, não comando: nada de parênteses, aspas, `;` ou espaço
        // (no Mongo o nome entra no DSL — `users.deleteMany({} //` apagaria tudo).
        if let Some(t) = table {
            let ok = t.len() <= 128 && t.chars().all(|c| c.is_alphanumeric() || "_.$-".contains(c));
            if !ok {
                return Err(format!("invalid object name for describe: {t:?} (letters, digits, _ . $ - only)"));
            }
        }
        let ps = self.visible()?;
        let profile = self.resolve_audited("describe", &ps, conn_name, table.unwrap_or(""))?;
        let scoped_profile;
        let profile = match self.scope_database("describe", profile, args, table.unwrap_or(""))? {
            Some(sp) => {
                scoped_profile = sp;
                &scoped_profile
            }
            None => profile,
        };
        let sql = describe_query(profile.conn.driver, table)?;
        // O nome pedido passa pela armadilha e pela lista de objetos (a listagem completa é filtrada abaixo).
        if let Some(t) = table {
            self.check_object_name("describe", profile, t)?;
        }
        self.check_limits("describe", profile, &sql)?;
        // Defesa em profundidade: o describe também passa pela guarda.
        if profile.write_policy() != WritePolicy::Allow && strict::agent_is_write(profile.conn.driver, &sql) {
            return Err("describe refused: the generated command is not a read".into());
        }
        let timeout = profile.agent_timeout_secs();
        self.run("describe", profile, sql, MAX_ROWS_CAP as usize, key, timeout, false, None).await
    }

    /// Sessão do agente para a conexão. Leitura: reaproveitada enquanto a
    /// impressão digital (política + destino) não mudar. Escrita aprovada:
    /// sempre nova (e fechada pelo `run` ao terminar).
    async fn session_for(&self, p: &StoredProfile, writable: bool) -> Result<String, String> {
        if writable {
            let conn = profiles::with_password(p, true)?;
            return self.manager.create_session(conn).await.map_err(|e| format!("«{}»: {e}", p.name));
        }
        let print = session_fingerprint(p);
        // Uma sessão por (Gate, banco): PostgreSQL não troca de banco dentro da sessão.
        let skey = match &p.session_db {
            Some(db) => format!("{}{DB_SEP}{db}", p.id),
            None => p.id.clone(),
        };
        let mut sessions = self.sessions.lock().await;
        if let Some((fp, id)) = sessions.get(&skey) {
            if *fp == print {
                return Ok(id.clone());
            }
            // A conexão mudou no app (política, host, banco…): refaz a sessão.
            self.manager.close_session(id);
            sessions.remove(&skey);
        }
        let conn = profiles::with_password(p, false)?;
        let id = self
            .manager
            .create_session(conn)
            .await
            .map_err(|e| format!("«{}»: {e}", p.name))?;
        sessions.insert(skey, (print, id.clone()));
        Ok(id)
    }

    /// Recusa argumentos que o `inputSchema` da tool não declara (o schema já diz `additionalProperties: false`).
    fn check_args(&self, name: &str, args: &Value) -> Result<(), String> {
        let Some(obj) = args.as_object() else { return Ok(()) };
        let mut tools = self.db_tools(&[]).as_array().cloned().unwrap_or_default();
        tools.extend(doc_tools());
        let Some(tool) = tools.iter().find(|t| t["name"] == name) else { return Ok(()) };
        let accepted: Vec<&str> = tool["inputSchema"]["properties"]
            .as_object()
            .map(|m| m.keys().map(String::as_str).collect())
            .unwrap_or_default();
        match obj.keys().find(|k| !accepted.contains(&k.as_str())) {
            None => Ok(()),
            Some(k) if accepted.is_empty() => Err(format!("unknown argument «{k}»: «{name}» takes no arguments")),
            Some(k) => Err(format!("unknown argument «{k}» for «{name}»; it accepts: {}", accepted.join(", "))),
        }
    }

    /// `database` pedido pelo agente → o Gate com a sessão apontada para esse banco (`None` = o padrão).
    /// Recusa (e audita) banco fora da lista do Gate ou engine sem escolha de banco.
    fn scope_database(&self, tool: &str, p: &StoredProfile, args: &Value, text: &str) -> Result<Option<StoredProfile>, String> {
        let requested = args.get("database").and_then(Value::as_str);
        match pick_database(p, requested) {
            Ok(None) => Ok(None),
            Ok(Some(db)) => {
                let mut scoped = p.clone();
                scoped.conn.database = Some(db.clone());
                scoped.session_db = Some(db);
                Ok(Some(scoped))
            }
            Err(msg) => {
                self.audit(tool, p, text, Status::Blocked, None, 0, Some(&msg));
                Err(msg)
            }
        }
    }

    /// `list_databases`: o que este Gate permite escolher. Com lista, é a config; Gate sem banco fixo
    /// pergunta ao servidor (o que o usuário do Gate enxerga).
    async fn list_databases(&self, args: &Value) -> Result<Value, String> {
        let name = args.get("connection").and_then(Value::as_str).unwrap_or("").trim();
        let ps = self.visible()?;
        let p = self.resolve_audited("list_databases", &ps, name, "")?;
        if !supports_database_choice(p.conn.driver) {
            return Err(format!("«{}» ({}) doesn't have several databases to choose from", p.name, driver_name(p.conn.driver)));
        }
        let mut databases = allowed_databases(p);
        if p.agent_any_database {
            if let Some(sql) = server_databases_query(p.conn.driver) {
                let session = self.session_for(p, false).await?;
                let out = self.manager.execute(&session, sql.to_string(), 1000).await.map_err(|e| format!("«{}»: {e}", p.name))?;
                for row in out.result_sets.first().map(|r| r.rows.as_slice()).unwrap_or_default() {
                    if let Some(d) = row.first().and_then(Value::as_str).filter(|d| !d.is_empty()) {
                        if !databases.iter().any(|x| x == d) {
                            databases.push(d.to_string());
                        }
                    }
                }
            }
        }
        Ok(json!({
            "connection": p.name,
            "default": default_database(p),
            "databases": databases,
            "any_database": p.agent_any_database.then_some(true),
            "how_to_use": "pass one of `databases` as the `database` argument of query / describe",
        }))
    }

    /// Gates que ESTE agente enxerga: os ligados, filtrados pelo cliente MCP quando o Gate restringe
    /// (`agentClients`, nome autodeclarado no `initialize`).
    fn visible(&self) -> Result<Vec<StoredProfile>, String> {
        let client = self.client.lock().unwrap().clone().unwrap_or_default().to_lowercase();
        Ok(agent_profiles()?
            .into_iter()
            .filter(|p| p.agent_clients.is_empty() || p.agent_clients.iter().any(|c| client.contains(&c.to_lowercase())))
            .collect())
    }

    /// `resolve` + auditoria da recusa: chamar um Gate inexistente, desligado, expirado ou restrito a
    /// outro agente é sinal (agente mal configurado ou tentando algo) e entra no log.
    fn resolve_audited<'a>(
        &self,
        tool: &str,
        ps: &'a [StoredProfile],
        name: &str,
        text: &str,
    ) -> Result<&'a StoredProfile, String> {
        let err = match resolve(ps, name) {
            Ok(p) => return Ok(p),
            Err(e) => e,
        };
        let now = now_ms();
        let all = gates::load().ok().flatten().unwrap_or_default();
        let hit = all.iter().find(|g| g.name.eq_ignore_ascii_case(name.trim()));
        let (id, shown, driver, env, msg) = match hit {
            Some(g) => {
                let why = g.unavailable_reason(now).unwrap_or("not available to this agent");
                (
                    g.id.clone(),
                    g.name.clone(),
                    driver_name(g.conn.driver),
                    g.environment.clone(),
                    format!("gate «{}» is {why}; ask the user to change it in belt.ran → Agents", g.name),
                )
            }
            None => ("unknown".to_string(), audit::clip(name), String::new(), None, err),
        };
        audit::append(&audit::Entry {
            ts: now,
            client: self.client.lock().unwrap().clone(),
            tool: tool.to_string(),
            connection: shown,
            connection_id: id,
            database: None,
            driver,
            environment: env,
            query: audit::clip(text),
            status: Status::Blocked,
            rows: None,
            affected: None,
            elapsed_ms: 0,
            error: Some(audit::clip(&msg)),
            approval: None,
            flags: Vec::new(),
        });
        Err(msg)
    }

    /// Limites por hora do Gate (janela móvel de 60 min, contada no log de auditoria). Estourou:
    /// a chamada vira «bloqueada» (auditada) com o motivo e quando abre vaga.
    fn check_limits(&self, tool: &str, p: &StoredProfile, text: &str) -> Result<(), String> {
        if p.agent_max_queries_per_hour.is_none() && p.agent_max_rows_per_hour.is_none() {
            return Ok(());
        }
        const HOUR_MS: i64 = 3_600_000;
        let Some(path) = audit::log_path() else { return Ok(()) };
        let now = now_ms();
        let u = audit::usage_since(&path, &p.id, now - HOUR_MS, 5_000);
        let reset_min = u.oldest.map_or(60, |o| ((o + HOUR_MS - now).max(0) / 60_000 + 1) as i64);
        let msg = if p.agent_max_queries_per_hour.is_some_and(|m| u.calls >= m) {
            Some(format!(
                "rate limit: «{}» allows {} calls per hour and {} were used; try again in about {} min (change the limit in belt.ran → Agents)",
                p.name, p.agent_max_queries_per_hour.unwrap(), u.calls, reset_min
            ))
        } else if p.agent_max_rows_per_hour.is_some_and(|m| u.rows >= m) {
            Some(format!(
                "rate limit: «{}» allows {} rows per hour and {} were returned; try again in about {} min",
                p.name, p.agent_max_rows_per_hour.unwrap(), u.rows, reset_min
            ))
        } else {
            None
        };
        match msg {
            Some(m) => {
                self.audit(tool, p, text, Status::Blocked, None, 0, Some(&m));
                Err(m)
            }
            None => Ok(()),
        }
    }

    /// Fecha as sessões de Gates que deixaram de existir ou foram desligados (botão vermelho do
    /// app, política do time, exclusão): a conexão com o banco cai na hora, sem esperar uma
    /// chamada nova do agente. Uma consulta em andamento naquela sessão é interrompida.
    pub async fn prune_sessions(&self) {
        let active: HashSet<String> = agent_profiles().unwrap_or_default().into_iter().map(|p| p.id).collect();
        let gone: Vec<String> = {
            let mut sessions = self.sessions.lock().await;
            let ids: Vec<String> = sessions
                .keys()
                .filter(|k| !active.contains(k.split(DB_SEP).next().unwrap_or(k)))
                .cloned()
                .collect();
            ids.iter().filter_map(|id| sessions.remove(id).map(|(_, session)| session)).collect()
        };
        // Escrita APROVADA em curso usa sessão própria (fora de `sessions`): cancela pelo Gate de origem.
        let running: Vec<String> =
            self.inflight.lock().unwrap().values().filter(|(_, gate)| !active.contains(gate)).map(|(s, _)| s.clone()).collect();
        for session in running {
            match self.manager.cancel(&session).await {
                Ok(()) => eprintln!("beltran mcp: gate turned off — cancelled a running query ({session})"),
                Err(e) => eprintln!("beltran mcp: gate turned off — couldn't cancel a running query: {e}"),
            }
        }
        for session in gone {
            // Fechar a sessão só solta o handle: a consulta que está rodando continuaria até o
            // fim. Cancela NO SERVIDOR (como o botão Cancelar) antes de fechar.
            let _ = self.manager.cancel(&session).await;
            self.manager.close_session(&session);
        }
    }

    /// `notifications/cancelled`: cancelamento real no servidor (o mesmo do
    /// botão Cancelar do app). Pedido desconhecido/já terminado: ignora.
    pub async fn cancel(&self, key: &str) {
        // Esperando aprovação: a espera vê a marca e tira o pedido da fila.
        if self.waiting.lock().unwrap().contains(key) {
            self.cancelled.lock().unwrap().insert(key.to_string());
            return;
        }
        let session = self.inflight.lock().unwrap().get(key).map(|(s, _)| s.clone());
        if let Some(session_id) = session {
            self.cancelled.lock().unwrap().insert(key.to_string());
            let start = std::time::Instant::now();
            match self.manager.cancel(&session_id).await {
                Ok(()) => eprintln!("beltran mcp: request {key} cancelled in {} ms", start.elapsed().as_millis()),
                Err(e) => eprintln!("beltran mcp: failed to cancel {key}: {e}"),
            }
        }
    }
}

/// O que, se mudar no app, exige uma sessão nova: o modo somente-leitura
/// efetivo e o destino da conexão.
fn session_fingerprint(p: &StoredProfile) -> String {
    format!(
        "{}|{:?}|{}|{}|{:?}|{}|{:?}",
        p.agent_read_only(),
        p.conn.driver,
        p.conn.host,
        p.conn.port,
        p.conn.database,
        p.conn.user,
        p.conn.options.iter().collect::<std::collections::BTreeMap<_, _>>()
    )
}

/// Acha a conexão pelo nome (exato; depois sem diferenciar maiúsculas).
fn resolve<'a>(ps: &'a [StoredProfile], name: &str) -> Result<&'a StoredProfile, String> {
    let exact: Vec<_> = ps.iter().filter(|p| p.name == name).collect();
    let found = if exact.is_empty() {
        ps.iter().filter(|p| p.name.eq_ignore_ascii_case(name)).collect()
    } else {
        exact
    };
    match found.as_slice() {
        [one] => Ok(one),
        [] => {
            let names: Vec<_> = ps.iter().map(|p| format!("«{}»", p.name)).collect();
            Err(if names.is_empty() {
                "No gate is enabled for agents. In belt.ran, open «Agents» and create a gate.".into()
            } else {
                format!("connection «{name}» not found. Available: {}", names.join(", "))
            })
        }
        _ => Err(format!("more than one connection is named «{name}»; rename one in belt.ran")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ps() -> Vec<StoredProfile> {
        profiles::parse_profiles(
            r#"[
              {"id":"a","name":"Demo","driver":"sqlite","host":"","port":0,"user":"","password":"","database":":memory:","agentAccess":true},
              {"id":"b","name":"prod","driver":"postgres","host":"h","port":5432,"user":"u","password":"","environment":"production","agentAccess":true},
              {"id":"c","name":"cache","driver":"redis","host":"h","port":6379,"user":"","password":"","agentAccess":true}
            ]"#,
        )
        .unwrap()
    }

    fn gate_pg(extra: &str) -> StoredProfile {
        profiles::parse_profiles(&format!(
            r#"[{{"id":"g","name":"loja","driver":"postgres","host":"h","port":5432,"user":"u","password":"","database":"demo_loja"{extra}}}]"#
        ))
        .unwrap()
        .remove(0)
    }

    #[test]
    fn banco_pedido_so_dentro_da_lista_do_gate() {
        let p = gate_pg(r#","agentDatabases":["demo_rh","demo_financeiro"]"#);
        assert_eq!(pick_database(&p, None).unwrap(), None);
        assert_eq!(pick_database(&p, Some("  ")).unwrap(), None);
        assert_eq!(pick_database(&p, Some("demo_loja")).unwrap(), None, "o padrão do Gate não troca de sessão");
        assert_eq!(pick_database(&p, Some("demo_rh")).unwrap(), Some("demo_rh".into()));
        let err = pick_database(&p, Some("loja")).unwrap_err();
        assert!(err.contains("not allowed") && err.contains("«demo_loja»") && err.contains("«demo_rh»"), "{err}");
        // sem extras: só o próprio banco
        assert!(pick_database(&gate_pg(""), Some("demo_rh")).is_err());
        assert_eq!(allowed_databases(&p), ["demo_loja", "demo_rh", "demo_financeiro"]);
        // extra repetindo o padrão não duplica
        assert_eq!(allowed_databases(&gate_pg(r#","agentDatabases":["demo_loja","x"]"#)), ["demo_loja", "x"]);
    }

    #[test]
    fn postgres_sem_banco_no_gate_usa_postgres_como_padrao() {
        let p = profiles::parse_profiles(
            r#"[{"id":"g","name":"n","driver":"postgres","host":"h","port":5432,"user":"u","password":"","agentDatabases":["a"]}]"#,
        )
        .unwrap()
        .remove(0);
        assert_eq!(default_database(&p).as_deref(), Some("postgres"));
        assert_eq!(allowed_databases(&p), ["postgres", "a"]);
        assert_eq!(pick_database(&p, Some("postgres")).unwrap(), None);
    }

    #[test]
    fn gate_sem_banco_fixo_aceita_qualquer_banco() {
        let mut p = profiles::parse_profiles(r#"[{"id":"g","name":"n","driver":"postgres","host":"h","port":5432,"user":"u","password":""}]"#)
            .unwrap()
            .remove(0);
        assert!(pick_database(&p, Some("demo_rh")).is_err(), "perfil comum sem banco continua só no padrão");
        p.agent_any_database = true;
        assert_eq!(pick_database(&p, Some("demo_rh")).unwrap(), Some("demo_rh".into()));
        assert_eq!(pick_database(&p, Some("postgres")).unwrap(), None, "o padrão não troca de sessão");
        assert_eq!(pick_database(&p, None).unwrap(), None);
    }

    #[test]
    fn engine_sem_varios_bancos_recusa_o_argumento() {
        let p = profiles::parse_profiles(r#"[{"id":"r","name":"cache","driver":"redis","host":"h","port":6379,"user":"","password":""}]"#)
            .unwrap()
            .remove(0);
        let err = pick_database(&p, Some("x")).unwrap_err();
        assert!(err.contains("doesn't have several databases"), "{err}");
        assert_eq!(pick_database(&p, None).unwrap(), None);
    }

    #[tokio::test]
    async fn argumento_desconhecido_vira_erro_em_vez_de_ser_ignorado() {
        let agent = Agent::default();
        for (tool, args) in [
            ("query", json!({"connection":"x","query":"select 1","banco":"y"})),
            ("describe", json!({"connection":"x","tabela":"t"})),
            ("list_connections", json!({"qualquer":1})),
            ("list_databases", json!({"connection":"x","extra":true})),
            ("run_doc", json!({"path":"a.md","bloco":1})),
        ] {
            let r = agent.call(tool, &args, "k").await.unwrap();
            assert_eq!(r["isError"], true, "{tool}");
            let msg = r["content"][0]["text"].as_str().unwrap();
            assert!(msg.starts_with("unknown argument «"), "{tool}: {msg}");
        }
        // a mensagem diz o que a tool aceita
        let r = agent.call("query", &json!({"connection":"x","query":"select 1","banco":"y"}), "k").await.unwrap();
        let msg = r["content"][0]["text"].as_str().unwrap();
        assert!(msg.contains("«banco»") && msg.contains("database") && msg.contains("max_rows"), "{msg}");
        // `list_connections` não aceita nada
        let r = agent.call("list_connections", &json!({"x":1}), "k").await.unwrap();
        assert!(r["content"][0]["text"].as_str().unwrap().contains("takes no arguments"));
        // os argumentos válidos passam pela validação
        assert!(agent.check_args("query", &json!({"connection":"x","query":"q","database":"d","max_rows":5,"timeout_seconds":3})).is_ok());
        assert!(agent.check_args("describe", &json!({"connection":"x","table":"t","database":"d"})).is_ok());
        assert!(agent.check_args("list_databases", &json!({"connection":"x"})).is_ok());
        assert!(agent.check_args("list_connections", &json!({})).is_ok());
    }

    #[test]
    fn resolve_por_nome_exato_ou_sem_caixa() {
        let ps = ps();
        assert_eq!(resolve(&ps, "prod").unwrap().id, "b");
        assert_eq!(resolve(&ps, "DEMO").unwrap().id, "a");
        let err = resolve(&ps, "nope").unwrap_err();
        assert!(err.contains("«Demo»") && err.contains("«cache»"), "{err}");
    }

    #[test]
    fn descricao_traz_so_os_engines_presentes() {
        let d = query_description(&ps());
        assert!(d.contains("- sqlite:") && d.contains("- postgres:") && d.contains("- redis:"));
        assert!(!d.contains("- kafka:"));
    }

    #[tokio::test]
    async fn describe_recusa_nome_que_e_comando() {
        let agent = Agent::default();
        for bad in ["users.deleteMany({} //", "t; drop table x", "a b", "x')--"] {
            let r = agent.call("describe", &json!({"connection":"qualquer","table":bad}), "d").await.unwrap();
            assert_eq!(r["isError"], true, "{bad}");
            assert!(r["content"][0]["text"].as_str().unwrap().starts_with("invalid object name"), "{bad}: {r}");
        }
    }

    #[test]
    fn describe_query_por_engine() {
        use DriverKind::*;
        assert!(describe_query(Postgres, None).unwrap().contains("information_schema.tables"));
        assert!(describe_query(Postgres, Some("users")).unwrap().contains("table_name = 'users'"));
        assert_eq!(describe_query(Mysql, None).unwrap(), "SHOW TABLES");
        assert_eq!(describe_query(Clickhouse, Some("t")).unwrap(), "DESCRIBE TABLE `t`");
        assert_eq!(describe_query(Sqlite, Some("t")).unwrap(), "PRAGMA table_info('t')");
        assert_eq!(describe_query(Redis, None).unwrap(), "keys *");
        // Aspas escapadas (não quebra nem injeta).
        assert!(describe_query(Postgres, Some("a'b")).unwrap().contains("'a''b'"));
        // Engine de comando com `table` não faz sentido → erro claro.
        assert!(describe_query(Redis, Some("k")).is_err());
    }

    // multi_thread como o `beltran mcp` real: o SQLite executa de forma síncrona
    // na task da sessão, e o timer do tempo limite precisa de outra thread.
    #[test]
    fn consulta_ponta_a_ponta_no_sqlite_em_memoria() {
        // O corpo é uma `async fn` gigante (cada cenário acrescenta estado ao future): na pilha padrão
        // de 2 MB da thread de teste ela estourava. Roda numa thread com pilha folgada.
        std::thread::Builder::new()
            .stack_size(256 << 20)
            .spawn(|| {
                tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(2)
                    .enable_all()
                    .build()
                    .unwrap()
                    .block_on(consulta_ponta_a_ponta_corpo());
            })
            .unwrap()
            .join()
            .unwrap();
    }

    async fn consulta_ponta_a_ponta_corpo() {
        let dir = std::env::temp_dir().join(format!("beltran-agent-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("gates.json"),
            r#"[{"id":"a","name":"Demo","driver":"sqlite","host":"","port":0,"user":"","password":"","database":":memory:","writes":"allow"},
                {"id":"r","name":"ro","driver":"sqlite","host":"","port":0,"user":"","password":"","database":":memory:","readOnly":true}]"#,
        )
        .unwrap();
        // Conexão do dev, mesmo com o antigo `agentAccess`: o agente não a enxerga.
        std::fs::write(
            dir.join("profiles.json"),
            r#"[{"id":"z","name":"escondida","driver":"sqlite","host":"","port":0,"user":"","password":"","database":":memory:","agentAccess":true}]"#,
        )
        .unwrap();
        std::env::set_var(profiles::CONFIG_DIR_ENV, &dir);
        let agent = Agent::default();

        // Só os Gates aparecem.
        let list = agent.call("list_connections", &json!({}), "1").await.unwrap();
        let text = list["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("\"Demo\"") && text.contains("\"ro\"") && !text.contains("escondida"), "{text}");

        // Leitura + escrita numa conexão read-write, reusando a mesma sessão.
        let r = agent
            .call("query", &json!({"connection":"Demo","query":"create table t(a int); insert into t values (1),(2),(3)"}), "2")
            .await
            .unwrap();
        assert_eq!(r["isError"], false, "{r}");
        let r = agent
            .call("query", &json!({"connection":"Demo","query":"select a from t order by a","max_rows":2}), "3")
            .await
            .unwrap();
        let body: Value = serde_json::from_str(r["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(body["result_sets"][0]["columns"], json!(["a"]));
        assert_eq!(body["result_sets"][0]["rows"].as_array().unwrap().len(), 2);
        assert_eq!(body["result_sets"][0]["truncated"], true);

        // Escrita bloqueada em somente-leitura; leitura passa.
        let r = agent.call("query", &json!({"connection":"ro","query":"create table x(a int)"}), "4").await.unwrap();
        assert_eq!(r["isError"], true);
        assert!(r["content"][0]["text"].as_str().unwrap().starts_with("write blocked"));
        let r = agent.call("query", &json!({"connection":"ro","query":"select 1"}), "5").await.unwrap();
        assert_eq!(r["isError"], false, "{r}");

        // Conexão não liberada não é alcançável.
        let r = agent.call("query", &json!({"connection":"escondida","query":"select 1"}), "6").await.unwrap();
        assert_eq!(r["isError"], true);

        // describe: lista os objetos (a tabela `t` criada acima) e as colunas dela,
        // sem o agente escrever SQL de metadados.
        let r = agent.call("describe", &json!({"connection":"Demo"}), "7").await.unwrap();
        assert_eq!(r["isError"], false, "{r}");
        let body: Value = serde_json::from_str(r["content"][0]["text"].as_str().unwrap()).unwrap();
        let names: Vec<String> = body["result_sets"][0]["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row[0].as_str().unwrap_or("").to_string())
            .collect();
        assert!(names.contains(&"t".to_string()), "{names:?}");

        let r = agent.call("describe", &json!({"connection":"Demo","table":"t"}), "8").await.unwrap();
        assert_eq!(r["isError"], false, "{r}");
        let body: Value = serde_json::from_str(r["content"][0]["text"].as_str().unwrap()).unwrap();
        assert!(!body["result_sets"][0]["rows"].as_array().unwrap().is_empty(), "colunas de t");

        // Tempo limite: a query longa é cancelada no servidor (sqlite3_interrupt)
        // e a sessão segue utilizável.
        let started = std::time::Instant::now();
        let r = agent
            .call(
                "query",
                &json!({"connection":"Demo","timeout_seconds":1,
                        "query":"with recursive c(x) as (select 1 union all select x+1 from c) select count(*) from c"}),
                "9",
            )
            .await
            .unwrap();
        assert_eq!(r["isError"], true, "{r}");
        assert!(r["content"][0]["text"].as_str().unwrap().starts_with("timed out after 1s"), "{r}");
        assert!(started.elapsed() < std::time::Duration::from_secs(4), "cancelou no servidor, não esperou a query");
        let r = agent.call("query", &json!({"connection":"Demo","query":"select 42"}), "10").await.unwrap();
        assert_eq!(r["isError"], false, "sessão livre depois do timeout: {r}");

        // Auditoria: uma linha por query/describe, com o desfecho certo.
        agent.set_client("claude-code", "2.1.0");
        let _ = agent.call("query", &json!({"connection":"Demo","query":"select 7"}), "11").await;
        let log = audit::read_recent(&dir.join("agent-audit.jsonl"), 100);
        let status: Vec<Status> = log.iter().rev().map(|e| e.status).collect();
        assert_eq!(
            status,
            [Status::Ok, Status::Ok, Status::Blocked, Status::Ok, Status::Blocked, Status::Ok, Status::Ok, Status::Timeout, Status::Ok, Status::Ok],
            "{log:#?}"
        );
        let blocked = log.iter().find(|e| e.status == Status::Blocked && e.connection == "ro").unwrap();
        // Chamar um Gate inexistente também é auditado (sinal de agente mal configurado).
        let unknown = log.iter().find(|e| e.connection_id == "unknown").unwrap();
        assert_eq!((unknown.connection.as_str(), unknown.status), ("escondida", Status::Blocked));
        assert!(unknown.error.as_deref().unwrap().contains("not found"));
        assert_eq!((blocked.connection.as_str(), blocked.query.as_str()), ("ro", "create table x(a int)"));
        assert!(blocked.error.as_deref().unwrap().starts_with("write blocked"));
        assert_eq!(log[0].client.as_deref(), Some("claude-code 2.1.0"));
        assert_eq!(log[0].rows, Some(1));
        assert!(log.iter().any(|e| e.tool == "describe"));

        // Mascaramento: o agente recebe o e-mail mascarado e não consegue
        // renomeá-lo nem filtrar por ele.
        let r = agent
            .call("query", &json!({"connection":"Demo","query":"create table cli(id int, email text); insert into cli values (1,'joao@empresa.com')"}), "30")
            .await
            .unwrap();
        assert_eq!(r["isError"], false, "{r}");
        let r = agent.call("query", &json!({"connection":"Demo","query":"select * from cli"}), "31").await.unwrap();
        let body: Value = serde_json::from_str(r["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(body["result_sets"][0]["rows"][0][1], json!("j***@***.com"), "{body}");
        let r = agent.call("query", &json!({"connection":"Demo","query":"update cli set id = length(email)"}), "35").await.unwrap();
        assert!(r["content"][0]["text"].as_str().unwrap().starts_with("write mentions masked column «email»"), "{r}");
        for (k, q) in [("32", "select email as e from cli"), ("33", "select id from cli where email like 'j%'"), ("34", "select upper(email) from cli")] {
            let r = agent.call("query", &json!({"connection":"Demo","query":q}), k).await.unwrap();
            assert_eq!(r["isError"], true, "{q}: {r}");
            assert!(r["content"][0]["text"].as_str().unwrap().starts_with("column «email» is masked"), "{q}: {r}");
        }

        // Cadernos (biblioteca em pasta): opt-in. Desligado = sem tools e erro claro.
        // A biblioteca mora no banco interno: o app grava, o servidor lê.
        let put_doc = |id: &str, name: &str, conn: Option<&str>, tags: &[&str], cell_conn: Option<&str>, sql: &str| {
            let mut db = crate::store::open_in(&dir).unwrap();
            crate::library::upsert_folder(&db, &crate::library::Folder {
                id: "rb".into(), name: "Runbooks".into(), parent_id: None, color: None, created_at: 1,
            })
            .unwrap();
            let mut cell = json!({ "id": "c1", "kind": "sql", "text": sql });
            if let Some(c) = cell_conn {
                cell["connLabel"] = json!(c);
            }
            crate::library::upsert(&mut db, &crate::library::SavedQuery {
                id: id.into(), name: name.into(), kind: "doc".into(), emoji: None, driver: None,
                created_at: 1, updated_at: 1, folder_id: Some("rb".into()),
                tags: tags.iter().map(|t| t.to_string()).collect(), description: None, starred: false, params: None,
                versions: vec![crate::library::Version { sql: String::new(), cells: Some(json!([cell])), saved_at: 1 }],
                conn: conn.map(Into::into), position: 0,
            })
            .unwrap();
        };
        let set_docs = |on: bool| crate::library::set_agent_docs(&crate::store::open_in(&dir).unwrap(), on).unwrap();
        put_doc("d1", "Recompra", Some("Demo"), &[], None, "select 1");
        let names = |agent: &Agent| -> Vec<String> {
            agent.tool_list().as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect()
        };
        set_docs(false);
        assert!(!names(&agent).contains(&"list_docs".to_string()));
        let r = agent.call("list_docs", &json!({}), "12").await.unwrap();
        assert_eq!(r["isError"], true);
        assert!(r["content"][0]["text"].as_str().unwrap().contains("Agents can read"), "{r}");

        set_docs(true);
        let tools = names(&agent);
        assert!(tools.contains(&"list_docs".to_string()) && tools.contains(&"read_doc".to_string()), "{tools:?}");
        let r = agent.call("list_docs", &json!({}), "13").await.unwrap();
        let body: Value = serde_json::from_str(r["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(body, json!([{"path":"Runbooks/Recompra.md","name":"Recompra","kind":"notebook","connection":"Demo"}]));
        let r = agent.call("read_doc", &json!({"path":"Runbooks/Recompra.md"}), "14").await.unwrap();
        let body: Value = serde_json::from_str(r["content"][0]["text"].as_str().unwrap()).unwrap();
        assert!(body["content"].as_str().unwrap().contains("```sql\nselect 1"), "{body}");
        let r = agent.call("read_doc", &json!({"path":"../profiles.json"}), "15").await.unwrap();
        assert_eq!(r["isError"], true, "só o que está na biblioteca: {r}");
        let log = audit::read_recent(&dir.join("agent-audit.jsonl"), 100);
        let docs_log: Vec<(&str, Status)> =
            log.iter().filter(|e| e.driver == "docs").map(|e| (e.tool.as_str(), e.status)).collect();
        assert_eq!(
            docs_log,
            [("read_doc", Status::Error), ("read_doc", Status::Ok), ("list_docs", Status::Ok), ("list_docs", Status::Error)],
            "auditoria das chamadas aos cadernos (mais recente primeiro)"
        );

        // Ao vivo: a query aparece em agent-live/ enquanto roda; o app pede o
        // cancelamento e ela é interrompida no servidor (não espera o timeout).
        let started = std::time::Instant::now();
        let long_args = json!({"connection":"Demo","query":"with recursive c(x) as (select 1 union all select x+1 from c) select count(*) from c"});
        let long_q = agent.call("query", &long_args, "50");
        let app_side = async {
            let ldir = live::dir().unwrap();
            for _ in 0..100 {
                if let Some(r) = live::list(&ldir).into_iter().next() {
                    assert_eq!(r.connection, "Demo");
                    assert!(r.query.starts_with("with recursive"));
                    live::request_cancel(&ldir, &r.id).unwrap();
                    return;
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
            panic!("a query não apareceu como em andamento");
        };
        let (r, ()) = tokio::join!(long_q, app_side);
        let r = r.unwrap();
        assert_eq!(r["isError"], true, "{r}");
        assert!(r["content"][0]["text"].as_str().unwrap().starts_with("cancelled by the user in belt.ran"), "{r}");
        assert!(started.elapsed() < std::time::Duration::from_secs(10), "cancelou na hora, não no timeout");
        assert!(live::list(&live::dir().unwrap()).is_empty(), "registro limpo ao terminar");
        let r = agent.call("query", &json!({"connection":"Demo","query":"select 1"}), "51").await.unwrap();
        assert_eq!(r["isError"], false, "sessão livre depois do cancelamento: {r}");

        // Runbooks: só os com a tag `agent` rodam; parâmetros viram literais;
        // conexão «só runbook» recusa query livre.
        put_doc("rb1", "Contagem", None, &["agent"], Some("Demo"), "select count(*) as n from t where a >= :min");
        let r = agent.call("list_docs", &json!({"filter":"contagem"}), "40").await.unwrap();
        let body: Value = serde_json::from_str(r["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(body[0]["runnable"], true, "{body}");
        assert_eq!(body[0]["params"], json!(["min"]));
        let r = agent.call("run_doc", &json!({"path":"Runbooks/Contagem.md","params":{"min":"2"}}), "41").await.unwrap();
        assert_eq!(r["isError"], false, "{r}");
        let body: Value = serde_json::from_str(r["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(body["blocks"][0]["result"]["result_sets"][0]["rows"][0][0], json!("2"), "a >= 2 em (1,2,3): {body}");
        let r = agent.call("run_doc", &json!({"path":"Runbooks/Contagem.md"}), "42").await.unwrap();
        assert!(r["content"][0]["text"].as_str().unwrap().contains("missing params: min"), "{r}");
        let r = agent.call("run_doc", &json!({"path":"Runbooks/Recompra.md"}), "43").await.unwrap();
        assert!(r["content"][0]["text"].as_str().unwrap().contains("is not a runbook agents may run"), "{r}");
        let r = agent.call("run_doc", &json!({"path":"../profiles.json"}), "44").await.unwrap();
        assert_eq!(r["isError"], true, "não sai da pasta");
        let mut list: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(dir.join("gates.json")).unwrap()).unwrap();
        list.push(json!({"id":"rb","name":"so-runbook","driver":"sqlite","host":"","port":0,"user":"","password":"",
            "database":":memory:","runbookOnly":true}));
        std::fs::write(dir.join("gates.json"), serde_json::to_string(&list).unwrap()).unwrap();
        let r = agent.call("query", &json!({"connection":"so-runbook","query":"select 1"}), "45").await.unwrap();
        assert!(r["content"][0]["text"].as_str().unwrap().contains("only runs the team's runbooks"), "{r}");
        put_doc("rb2", "Um", None, &["agent"], Some("so-runbook"), "select 1 as um");
        let r = agent.call("run_doc", &json!({"path":"Runbooks/Um.md"}), "46").await.unwrap();
        assert_eq!(r["isError"], false, "runbook roda na conexão «só runbook»: {r}");

        // Aprovação humana: produção com «pedir aprovação». A escrita espera a
        // fila; aprovada, roda numa sessão de escrita; recusada, não roda. As
        // leituras seguem na sessão somente-leitura do banco.
        let db = dir.join("aprov.db");
        let mut list: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(dir.join("gates.json")).unwrap()).unwrap();
        list.push(json!({"id":"w","name":"aprov","driver":"sqlite","host":"","port":0,"user":"","password":"",
            "database": db.to_string_lossy(),"environment":"production","writes":"approve"}));
        std::fs::write(dir.join("gates.json"), serde_json::to_string(&list).unwrap()).unwrap();
        let conns = agent.call("list_connections", &json!({}), "20").await.unwrap();
        assert!(conns["content"][0]["text"].as_str().unwrap().contains("write-with-approval"), "{conns}");
        let mut list2: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(dir.join("gates.json")).unwrap()).unwrap();
        list2.last_mut().unwrap()["description"] = json!("ERP de produção — use só para relatórios");
        std::fs::write(dir.join("gates.json"), serde_json::to_string(&list2).unwrap()).unwrap();
        let conns = agent.call("list_connections", &json!({}), "20b").await.unwrap();
        let body: Value = serde_json::from_str(conns["content"][0]["text"].as_str().unwrap()).unwrap();
        let aprov = body.as_array().unwrap().iter().find(|c| c["name"] == "aprov").unwrap();
        assert_eq!(aprov["description"], "ERP de produção — use só para relatórios");

        let qdir = approval::dir().unwrap();
        let decide_next = |approve: bool| {
            let qdir = qdir.clone();
            tokio::spawn(async move {
                for _ in 0..80 {
                    if let Some(r) = approval::pending(&qdir).into_iter().next() {
                        assert_eq!(r.connection, "aprov");
                        approval::decide(&qdir, &r.id, approve).unwrap();
                        return r.query;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                }
                panic!("nenhum pedido de aprovação apareceu");
            })
        };
        let who = decide_next(true);
        let r = agent.call("query", &json!({"connection":"aprov","query":"create table a(x int)"}), "21").await.unwrap();
        assert_eq!(r["isError"], false, "aprovada roda: {r}");
        assert_eq!(who.await.unwrap(), "create table a(x int)");
        let r = agent.call("query", &json!({"connection":"aprov","query":"select count(*) from a"}), "22").await.unwrap();
        assert_eq!(r["isError"], false, "leitura sem pedir aprovação: {r}");

        let _ = decide_next(false);
        let r = agent.call("query", &json!({"connection":"aprov","query":"insert into a values (1)"}), "23").await.unwrap();
        assert_eq!(r["isError"], true);
        assert!(r["content"][0]["text"].as_str().unwrap().starts_with("write denied by the user"), "{r}");
        let r = agent.call("query", &json!({"connection":"aprov","query":"select count(*) as n from a"}), "24").await.unwrap();
        let body: Value = serde_json::from_str(r["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(body["result_sets"][0]["rows"][0][0], json!("0"), "recusada não rodou: {body}");

        let log = audit::read_recent(&dir.join("agent-audit.jsonl"), 200);
        let approvals: Vec<Option<&str>> =
            log.iter().filter(|e| e.connection == "aprov" && e.approval.is_some()).map(|e| e.approval.as_deref()).collect();
        assert_eq!(approvals, [Some("denied"), Some("approved")], "auditoria (mais recente primeiro)");

        // Gates: com `gates.json` presente, o agente enxerga SÓ os Gates — as conexões
        // do dev (mesmo com o antigo agentAccess) somem, e o Gate sem `writes` é somente-leitura.
        std::fs::write(
            dir.join("gates.json"),
            r#"[{"id":"g1","name":"analista","description":"leitura","driver":"sqlite","host":"","port":0,
                 "user":"","password":"","database":":memory:"}]"#,
        )
        .unwrap();
        let list = agent.call("list_connections", &json!({}), "40").await.unwrap();
        let text = list["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("\"analista\"") && !text.contains("Demo") && !text.contains("aprov"), "{text}");
        assert!(text.contains("read-only"), "{text}");
        let r = agent.call("query", &json!({"connection":"Demo","query":"select 1"}), "41").await.unwrap();
        assert_eq!(r["isError"], true, "perfil do dev não é alcançável: {r}");
        let r = agent.call("query", &json!({"connection":"analista","query":"create table g(a int)"}), "42").await.unwrap();
        assert!(r["content"][0]["text"].as_str().unwrap().starts_with("write blocked"), "{r}");
        let r = agent.call("query", &json!({"connection":"analista","query":"select 1"}), "43").await.unwrap();
        assert_eq!(r["isError"], false, "{r}");

        // Botão vermelho: o Gate é desligado no gates.json → a sessão aberta cai e a chamada falha.
        assert!(!agent.sessions.lock().await.is_empty(), "o Gate tem sessão aberta");
        std::fs::write(
            dir.join("gates.json"),
            r#"[{"id":"g1","name":"analista","enabled":false,"driver":"sqlite","host":"","port":0,
                 "user":"","password":"","database":":memory:"}]"#,
        )
        .unwrap();
        agent.prune_sessions().await;
        assert!(agent.sessions.lock().await.is_empty(), "Gate desligado: nenhuma sessão fica aberta");
        let r = agent.call("query", &json!({"connection":"analista","query":"select 1"}), "44b").await.unwrap();
        assert_eq!(r["isError"], true, "Gate desligado não responde: {r}");

        // Limites por hora: 2 chamadas por hora → a 3ª é bloqueada (e auditada); outro Gate não é afetado.
        std::fs::write(
            dir.join("gates.json"),
            r#"[{"id":"lim","name":"limitado","driver":"sqlite","host":"","port":0,"user":"","password":"",
                 "database":":memory:","maxQueriesPerHour":2},
                {"id":"livre","name":"livre","driver":"sqlite","host":"","port":0,"user":"","password":"","database":":memory:"},
                {"id":"rows","name":"poucas-linhas","driver":"sqlite","host":"","port":0,"user":"","password":"",
                 "database":":memory:","maxRowsPerHour":3}]"#,
        )
        .unwrap();
        for (i, q) in ["select 1", "select 2"].iter().enumerate() {
            let r = agent.call("query", &json!({"connection":"limitado","query":q}), &format!("50{i}")).await.unwrap();
            assert_eq!(r["isError"], false, "dentro do limite: {r}");
        }
        let r = agent.call("query", &json!({"connection":"limitado","query":"select 3"}), "502").await.unwrap();
        assert_eq!(r["isError"], true);
        let msg = r["content"][0]["text"].as_str().unwrap();
        assert!(msg.starts_with("rate limit: «limitado» allows 2 calls per hour and 2 were used"), "{msg}");
        let r = agent.call("describe", &json!({"connection":"limitado"}), "503").await.unwrap();
        assert!(r["content"][0]["text"].as_str().unwrap().starts_with("rate limit"), "describe também conta: {r}");
        let r = agent.call("query", &json!({"connection":"livre","query":"select 1"}), "504").await.unwrap();
        assert_eq!(r["isError"], false, "outro Gate não é afetado: {r}");
        let log = audit::read_recent(&dir.join("agent-audit.jsonl"), 500);
        let blocked: Vec<_> = log.iter().filter(|e| e.connection_id == "lim" && e.status == Status::Blocked).collect();
        assert_eq!(blocked.len(), 2, "as bloqueadas ficam no log (e NÃO contam no uso): {log:#?}");

        // Linhas por hora: 4 linhas > teto de 3 → a próxima é bloqueada.
        let r = agent
            .call("query", &json!({"connection":"poucas-linhas","query":"select 1 union all select 2 union all select 3 union all select 4"}), "510")
            .await
            .unwrap();
        assert_eq!(r["isError"], false, "{r}");
        let r = agent.call("query", &json!({"connection":"poucas-linhas","query":"select 1"}), "511").await.unwrap();
        assert!(r["content"][0]["text"].as_str().unwrap().contains("rows per hour"), "{r}");

        // Prazo: Gate expirado some para o agente.
        let past = chrono::Utc::now().timestamp_millis() - 1_000;
        std::fs::write(
            dir.join("gates.json"),
            format!(
                r#"[{{"id":"exp","name":"vencido","driver":"sqlite","host":"","port":0,"user":"","password":"","database":":memory:","expiresAt":{past}}},
                    {{"id":"ok","name":"valido","driver":"sqlite","host":"","port":0,"user":"","password":"","database":":memory:","expiresAt":{}}}]"#,
                past + 3_600_000
            ),
        )
        .unwrap();
        let list = agent.call("list_connections", &json!({}), "520").await.unwrap();
        let text = list["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("\"valido\"") && !text.contains("vencido"), "{text}");
        let r = agent.call("query", &json!({"connection":"vencido","query":"select 1"}), "521").await.unwrap();
        assert_eq!(r["isError"], true, "Gate expirado não responde: {r}");

        // Gate por agente: só o Cursor enxerga o «so-cursor»; o Claude Code não (e a tentativa é auditada).
        std::fs::write(
            dir.join("gates.json"),
            r#"[{"id":"cur","name":"so-cursor","clients":["cursor"],"driver":"sqlite","host":"","port":0,"user":"","password":"","database":":memory:"},
                {"id":"todos","name":"para-todos","driver":"sqlite","host":"","port":0,"user":"","password":"","database":":memory:"},
                {"id":"off","name":"desligado","enabled":false,"driver":"sqlite","host":"","port":0,"user":"","password":"","database":":memory:"}]"#,
        )
        .unwrap();
        agent.set_client("claude-code", "2.1.0");
        let list = agent.call("list_connections", &json!({}), "600").await.unwrap();
        let text = list["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("para-todos") && !text.contains("so-cursor"), "{text}");
        let r = agent.call("query", &json!({"connection":"so-cursor","query":"select 1"}), "601").await.unwrap();
        assert!(r["content"][0]["text"].as_str().unwrap().contains("not available to this agent"), "{r}");
        agent.set_client("Cursor", "0.45");
        let list = agent.call("list_connections", &json!({}), "602").await.unwrap();
        assert!(list["content"][0]["text"].as_str().unwrap().contains("so-cursor"), "o nome do cliente casa sem diferenciar caixa");
        let r = agent.call("query", &json!({"connection":"so-cursor","query":"select 1"}), "603").await.unwrap();
        assert_eq!(r["isError"], false, "{r}");

        // Gate desligado: o aviso diz o motivo e a tentativa é auditada com o id do Gate.
        let r = agent.call("query", &json!({"connection":"desligado","query":"select 1"}), "604").await.unwrap();
        assert!(r["content"][0]["text"].as_str().unwrap().contains("is turned off"), "{r}");
        let log = audit::read_recent(&dir.join("agent-audit.jsonl"), 20);
        let tentativa = log.iter().find(|e| e.connection_id == "off").unwrap();
        assert_eq!(tentativa.status, Status::Blocked);

        std::env::remove_var(profiles::CONFIG_DIR_ENV);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
