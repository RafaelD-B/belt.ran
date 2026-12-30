//! Driver MongoDB (leitura/exploração — v1).
//!
//! O Mongo não fala SQL nem devolve linha×coluna. Para caber no contrato do
//! belt.ran (`QueryOutcome { result_sets: [ResultSet { columns, rows }] }`),
//! projetamos os documentos numa tabela: cada documento é uma linha, as colunas
//! são a UNIÃO dos campos de topo (`_id` primeiro) e valores aninhados
//! (objeto/array) viram JSON na célula.
//!
//! A "query" chega como texto no estilo shell: `db.colecao.find({...})` /
//! `db.colecao.aggregate([...])`, com um `use <db>;` opcional na frente para
//! escolher a base (o front prefixa conforme a coleção/база ativa).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use futures::StreamExt;
use mongodb::bson::{Bson, Document};
use mongodb::options::{ClientOptions, Credential, ServerAddress, Tls, TlsOptions};
use mongodb::Client;
use serde_json::Value;
use tokio::sync::mpsc;
use tokio::sync::Notify;

use super::driver::{CancelHandle, DbSession};
use super::types::{
    ColumnInfo, ConnectionProfile, EngineError, QueryOutcome, ResultSet, StreamPage, TlsMode,
};

fn default_db_of(profile: &ConnectionProfile) -> String {
    profile
        .database
        .clone()
        .filter(|d| !d.is_empty())
        .unwrap_or_else(|| "test".to_string())
}

/// Sessão MongoDB: um `Client` (pool próprio) + a base padrão para o `db.`.
/// Contador global para gerar um `comment` único por execução — o `killOp` acha a
/// operação no servidor por esse marcador via `$currentOp`.
static OP_SEQ: AtomicU64 = AtomicU64::new(0);

pub struct MongoSession {
    client: Client,
    default_db: String,
    /// `comment` da execução atual (marcador para o cancelamento server-side).
    op_marker: Arc<Mutex<String>>,
    /// Sinaliza o cancelamento: aborta a espera do cliente na hora.
    notify: Arc<Notify>,
}

impl MongoSession {
    pub async fn connect(profile: &ConnectionProfile) -> Result<Self, EngineError> {
        let client = build_client(profile).await?;
        // Valida conectividade/credenciais já no connect.
        client
            .database("admin")
            .run_command(mongodb::bson::doc! { "ping": 1 })
            .await
            .map_err(|e| EngineError::Connect(e.to_string()))?;
        let default_db = default_db_of(profile);
        Ok(Self {
            client,
            default_db,
            op_marker: Arc::new(Mutex::new(String::new())),
            notify: Arc::new(Notify::new()),
        })
    }
}

/// Conexão `mongodb+srv://` (opção «srv» do perfil, marcada ao colar uma URL +srv).
pub(crate) fn srv_enabled(profile: &ConnectionProfile) -> bool {
    profile.options.get("srv").is_some_and(|v| v == "true")
}

pub(crate) async fn build_client(profile: &ConnectionProfile) -> Result<Client, EngineError> {
    let mut opts = if srv_enabled(profile) {
        // `mongodb+srv://` (Atlas e afins): o host é um nome DNS de cluster, não um servidor —
        // a lista de membros (SRV) e as opções padrão (TXT: replicaSet, authSource) vêm do DNS.
        if profile.ssh.is_some() {
            return Err(EngineError::Connect(
                "mongodb+srv não funciona por túnel SSH: use o endereço de um membro (mongodb://) ou desligue o SSH".into(),
            ));
        }
        let host = profile.host.trim();
        ClientOptions::parse(format!("mongodb+srv://{host}/"))
            .await
            .map_err(|e| EngineError::Connect(e.to_string()))?
    } else {
        let (host, port) = super::tunnel::effective_endpoint(profile).await?;
        let mut o = ClientOptions::default();
        o.hosts = vec![ServerAddress::Tcp {
            host,
            port: Some(port),
        }];
        o
    };
    opts.app_name = Some("belt.ran".to_string());
    opts.connect_timeout = Some(Duration::from_secs(10));
    opts.server_selection_timeout = Some(Duration::from_secs(10));
    if !profile.user.is_empty() {
        let builder = Credential::builder()
            .username(profile.user.clone())
            .password(profile.password.clone());
        // authSource (banco onde o usuário está definido; padrão do Mongo é "admin").
        let cred = match profile.options.get("authSource").filter(|s| !s.is_empty()) {
            Some(src) => builder.source(src.clone()).build(),
            None => builder.build(),
        };
        opts.credential = Some(cred);
    }
    if profile.tls != TlsMode::Disable {
        opts.tls = Some(Tls::Enabled(
            TlsOptions::builder()
                // Require aceita self-signed (semântica dos outros drivers).
                .allow_invalid_certificates(profile.tls == TlsMode::Require)
                .build(),
        ));
    }
    Client::with_options(opts).map_err(|e| EngineError::Connect(e.to_string()))
}

#[async_trait]
impl DbSession for MongoSession {
    async fn execute(&mut self, sql: &str, max_rows: usize) -> Result<QueryOutcome, EngineError> {
        let start = std::time::Instant::now();
        // Script com vários comandos (uma linha por comando, como no mongosh): roda em ordem,
        // um conjunto de resultado por comando; `use <db>` vale para os seguintes.
        let stmts = split_script(sql);
        // «Linha N» só faz sentido com mais de um comando de verdade (o `use` sozinho não conta).
        let multi = stmts.iter().filter(|(_, s)| !split_use(s, "").1.trim().is_empty()).count() > 1;
        let mut db_name = self.default_db.clone();
        let mut result_sets = Vec::new();
        for (line, stmt) in stmts {
            let (db, command) = split_use(&stmt, &db_name);
            db_name = db;
            if command.trim().is_empty() {
                continue; // só `use <db>`
            }
            let rs = self.run_one(&db_name, command, max_rows).await.map_err(|e| match e {
                // Erro de um comando do script: diz em qual linha, para achar no editor.
                EngineError::Query(m) if multi => EngineError::Query(format!("line {line}: {m}")),
                other => other,
            })?;
            result_sets.push(rs);
        }
        // `use <db>` vale para a sessão, como no mongosh (o banco pode nem existir ainda: o Mongo
        // o cria na primeira escrita). Só `use`, sem comando: não é erro, só troca o banco.
        let mut messages = Vec::new();
        if self.default_db != db_name {
            messages.push(format!("switched to db {db_name}"));
            self.default_db = db_name;
        }
        if result_sets.is_empty() && messages.is_empty() && !sql.trim().to_lowercase().starts_with("use ") {
            return Err(EngineError::Query(mongo_help()));
        }
        Ok(QueryOutcome {
            result_sets,
            elapsed_ms: start.elapsed().as_millis() as u64,
            messages,
            reconnected: false,
        })
    }

    async fn ping(&mut self) -> Result<(), EngineError> {
        self.client
            .database("admin")
            .run_command(mongodb::bson::doc! { "ping": 1 })
            .await
            .map(|_| ())
            .map_err(|e| EngineError::Connect(e.to_string()))
    }

    fn is_closed(&self) -> bool {
        false // o Client mantém o pool; reconecta sozinho
    }

    fn cancel_handle(&self) -> Box<dyn CancelHandle> {
        Box::new(MongoCancel {
            client: self.client.clone(),
            marker: self.op_marker.clone(),
            notify: self.notify.clone(),
        })
    }
}

impl MongoSession {
    /// Um comando (já sem o `use`), cancelável.
    async fn run_one(&self, db_name: &str, command: &str, max_rows: usize) -> Result<ResultSet, EngineError> {
        let cmd = parse_command(command)?;
        // Marcador único desta execução: vai como `comment` nas operações longas
        // (find/aggregate/count) para o `killOp` achá-las no servidor via $currentOp.
        let marker = format!("beltran-cancel-{}", OP_SEQ.fetch_add(1, Ordering::Relaxed));
        if let Ok(mut m) = self.op_marker.lock() {
            *m = marker.clone();
        }
        // Corre a operação contra o sinal de cancelamento. Se o cancelamento vencer,
        // o future é descartado (o controle volta na hora) — e o `killOp` disparado
        // em paralelo mata a operação no servidor de verdade.
        let notify = self.notify.clone();
        let notified = notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        tokio::select! {
            r = run_command(&self.client, db_name, cmd, max_rows, &marker) => r,
            _ = &mut notified => Err(EngineError::Cancelled),
        }
    }
}

/// Cancelamento do Mongo: (1) `notify_waiters()` aborta a espera do cliente na hora;
/// (2) `killOp` mata a operação no servidor de verdade — acha o `opid` no
/// `$currentOp` pelo `comment` (marcador) que taggeamos na operação.
struct MongoCancel {
    client: Client,
    marker: Arc<Mutex<String>>,
    notify: Arc<Notify>,
}

#[async_trait]
impl CancelHandle for MongoCancel {
    async fn cancel(&self) -> Result<(), EngineError> {
        self.notify.notify_waiters();
        // Lê o marcador da execução atual (o guard é solto antes do await).
        let marker = self.marker.lock().map(|m| m.clone()).unwrap_or_default();
        if !marker.is_empty() {
            let _ = kill_op_by_comment(&self.client, &marker).await;
        }
        Ok(())
    }
}

/// Varre o `$currentOp` procurando a operação cujo `command.comment` casa com o
/// marcador e dispara `killOp` no `opid` dela. Best-effort: se a op já terminou
/// (ou não apareceu), não há nada a matar.
async fn kill_op_by_comment(client: &Client, marker: &str) -> Result<(), EngineError> {
    let admin = client.database("admin");
    let co = admin
        .run_command(mongodb::bson::doc! { "currentOp": 1, "$all": true })
        .await
        .map_err(|e| EngineError::Query(e.to_string()))?;
    let Ok(inprog) = co.get_array("inprog") else {
        return Ok(());
    };
    for op in inprog {
        let Bson::Document(d) = op else { continue };
        let matches = d
            .get_document("command")
            .ok()
            .and_then(|c| c.get_str("comment").ok())
            .map(|c| c == marker)
            .unwrap_or(false);
        if matches {
            if let Some(opid) = d.get("opid") {
                let _ = admin
                    .run_command(mongodb::bson::doc! { "killOp": 1, "op": opid.clone() })
                    .await;
            }
        }
    }
    Ok(())
}

/* ----------------------------- Parsing ------------------------------- */

/// Comando reconhecido do "shell" Mongo.
pub(crate) enum MongoCmd {
    ShowDbs,
    ShowCollections,
    Find { coll: String, filter: Document, projection: Option<Document> },
    Aggregate { coll: String, pipeline: Vec<Document> },
    CountDocuments { coll: String, filter: Document },
    GetIndexes { coll: String },
    // --- Monitor ---
    ServerStatus,
    CurrentOp,
    CollStats,
    KillOp { opid: i64 },
    MonitorNote,
    // --- Escrita (fatia 3) ---
    InsertOne { coll: String, doc: Document },
    InsertMany { coll: String, docs: Vec<Document> },
    UpdateOne { coll: String, filter: Document, update: Document },
    UpdateMany { coll: String, filter: Document, update: Document },
    ReplaceOne { coll: String, filter: Document, replacement: Document },
    DeleteOne { coll: String, filter: Document },
    DeleteMany { coll: String, filter: Document },
}

/// Separa um script em comandos, no estilo do mongosh: termina no `;` ou na quebra de linha fora de
/// ( { [ e de strings; linha que começa com `.` (encadeamento) ou anterior terminada em `,`/`:` continua.
/// Comentários `//` e `/* */` são ignorados. Devolve (linha 1-based, comando).
/// Espelho do front: `mongoStatements` em `src/mongoscript.ts`.
pub(crate) fn split_script(text: &str) -> Vec<(usize, String)> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut cur_line = 1usize;
    let mut line = 1usize;
    let (mut depth, mut quote, mut line_c, mut block_c) = (0i32, None::<char>, false, false);
    let flush = |cur: &mut String, cur_line: usize, out: &mut Vec<(usize, String)>| {
        let t = cur.trim();
        if !t.is_empty() {
            out.push((cur_line, t.to_string()));
        }
        cur.clear();
    };
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        let nx = chars.get(i + 1).copied();
        if cur.trim().is_empty() && !ch.is_whitespace() && !line_c && !block_c {
            cur_line = line;
        }
        if ch == '\n' {
            line += 1;
        }
        if line_c {
            if ch != '\n' {
                i += 1;
                continue;
            }
            line_c = false;
        } else if block_c {
            if ch == '*' && nx == Some('/') {
                block_c = false;
                i += 1;
            }
            i += 1;
            continue;
        } else if let Some(q) = quote {
            cur.push(ch);
            if ch == '\\' {
                if let Some(n) = nx {
                    cur.push(n);
                    i += 1;
                }
            } else if ch == q {
                quote = None;
            }
            i += 1;
            continue;
        } else if ch == '/' && nx == Some('/') {
            line_c = true;
            i += 2;
            continue;
        } else if ch == '/' && nx == Some('*') {
            block_c = true;
            i += 2;
            continue;
        }
        match ch {
            '"' | '\'' | '`' => quote = Some(ch),
            '(' | '{' | '[' => depth += 1,
            ')' | '}' | ']' => depth = (depth - 1).max(0),
            _ => {}
        }
        if depth == 0 && ch == ';' {
            flush(&mut cur, cur_line, &mut out);
            i += 1;
            continue;
        }
        if depth == 0 && ch == '\n' {
            let rest: String = chars[i + 1..].iter().collect();
            let continues = rest.trim_start().starts_with('.')
                || cur.trim_end().ends_with([',', '.', ':']);
            if !continues {
                flush(&mut cur, cur_line, &mut out);
                i += 1;
                continue;
            }
        }
        cur.push(ch);
        i += 1;
    }
    flush(&mut cur, cur_line, &mut out);
    out
}

/// Separa um `use <db>;` opcional na frente; devolve (db, restante).
fn split_use<'a>(sql: &'a str, default_db: &str) -> (String, &'a str) {
    let trimmed = sql.trim();
    let lower = trimmed.to_lowercase();
    if lower.starts_with("use ") {
        // use <db> ;   (o resto vem depois do ';' ou da 1ª quebra de linha)
        let after = &trimmed[4..];
        let end = after.find(|c| c == ';' || c == '\n').unwrap_or(after.len());
        let db = after[..end].trim().to_string();
        let rest = after[end..].trim_start_matches([';', '\n', ' ', '\t']);
        return (if db.is_empty() { default_db.to_string() } else { db }, rest);
    }
    (default_db.to_string(), trimmed)
}

/// Interpreta `show dbs` / `show collections` / `db.<coll>.<op>(<args>)`.
pub(crate) fn parse_command(text: &str) -> Result<MongoCmd, EngineError> {
    let t = text.trim().trim_end_matches(';').trim();
    let low = t.to_lowercase();
    if low == "show dbs" || low == "show databases" {
        return Ok(MongoCmd::ShowDbs);
    }
    if low == "show collections" || low == "show tables" {
        return Ok(MongoCmd::ShowCollections);
    }
    // Comandos de monitor (sem coleção): db.serverStatus() etc.
    let nospace = low.replace(char::is_whitespace, "");
    if nospace == "db.serverstatus()" {
        return Ok(MongoCmd::ServerStatus);
    }
    if nospace == "db.currentop()" {
        return Ok(MongoCmd::CurrentOp);
    }
    if nospace == "db.collstats()" {
        return Ok(MongoCmd::CollStats);
    }
    if nospace == "db.monitornote()" {
        return Ok(MongoCmd::MonitorNote);
    }
    if let Some(inner) = nospace.strip_prefix("db.killop(").and_then(|r| r.strip_suffix(")")) {
        let opid = inner.parse::<i64>().unwrap_or(0);
        return Ok(MongoCmd::KillOp { opid });
    }
    // db . <coll> . <op> ( <args> )
    let rest = t
        .strip_prefix("db.")
        .or_else(|| t.strip_prefix("db ."))
        .ok_or_else(|| EngineError::Query(mongo_help()))?;
    let dot = rest.find('.').ok_or_else(|| EngineError::Query(mongo_help()))?;
    let coll = rest[..dot].trim().trim_matches(['"', '\'', '`']).to_string();
    let after = rest[dot + 1..].trim();
    let paren = after.find('(').ok_or_else(|| EngineError::Query(mongo_help()))?;
    let op = after[..paren].trim().to_lowercase();
    let args = after[paren + 1..]
        .trim_end()
        .strip_suffix(')')
        .ok_or_else(|| EngineError::Query("missing ')' parenthesis".into()))?
        .trim();

    match op.as_str() {
        "find" => {
            let parts = split_top_level_args(args);
            let filter = parse_doc(parts.first().copied().unwrap_or(""))?;
            let projection = match parts.get(1) {
                Some(p) if !p.trim().is_empty() => Some(parse_doc(p)?),
                _ => None,
            };
            Ok(MongoCmd::Find { coll, filter, projection })
        }
        "aggregate" => {
            let pipeline = parse_pipeline(args)?;
            Ok(MongoCmd::Aggregate { coll, pipeline })
        }
        "countdocuments" | "count" => {
            let filter = parse_doc(split_top_level_args(args).first().copied().unwrap_or(""))?;
            Ok(MongoCmd::CountDocuments { coll, filter })
        }
        "getindexes" | "getindices" => Ok(MongoCmd::GetIndexes { coll }),
        "insertone" => Ok(MongoCmd::InsertOne { coll, doc: parse_doc(args)? }),
        "insertmany" => Ok(MongoCmd::InsertMany { coll, docs: parse_pipeline(args)? }),
        "updateone" | "updatemany" => {
            let parts = split_top_level_args(args);
            let filter = parse_doc(parts.first().copied().unwrap_or(""))?;
            let update = parse_doc(parts.get(1).copied().unwrap_or(""))?;
            if op == "updateone" {
                Ok(MongoCmd::UpdateOne { coll, filter, update })
            } else {
                Ok(MongoCmd::UpdateMany { coll, filter, update })
            }
        }
        "replaceone" => {
            let parts = split_top_level_args(args);
            let filter = parse_doc(parts.first().copied().unwrap_or(""))?;
            let replacement = parse_doc(parts.get(1).copied().unwrap_or(""))?;
            Ok(MongoCmd::ReplaceOne { coll, filter, replacement })
        }
        "deleteone" => Ok(MongoCmd::DeleteOne { coll, filter: parse_doc(args)? }),
        "deletemany" => Ok(MongoCmd::DeleteMany { coll, filter: parse_doc(args)? }),
        other => Err(EngineError::Query(format!(
            "unsupported Mongo operation: '{other}'. Use find, aggregate, countDocuments, \
             getIndexes, insertOne/Many, updateOne/Many, replaceOne, deleteOne/Many."
        ))),
    }
}

fn mongo_help() -> String {
    "invalid Mongo command. Use: db.collection.find({...}) · db.collection.aggregate([...]) · \
     show dbs · show collections"
        .to_string()
}

/// Objeto estilo mongosh (chaves sem aspas, aspas simples, `$op`) → BSON.
/// Aceita JSON estrito também (json5 é superset). Vazio vira `{}`.
fn parse_doc(s: &str) -> Result<Document, EngineError> {
    let s = s.trim();
    if s.is_empty() {
        return Ok(Document::new());
    }
    let v: Value = json5::from_str(s)
        .map_err(|e| EngineError::Query(format!("invalid filter: {e}")))?;
    let bson = resolve_ejson(mongodb::bson::to_bson(&v).map_err(|e| EngineError::Query(e.to_string()))?);
    match bson {
        Bson::Document(d) => Ok(d),
        _ => Err(EngineError::Query("o filtro deve ser um objeto { … }".into())),
    }
}

/// Interpreta o JSON estendido do Mongo que o `to_bson` genérico deixa passar:
/// `{ "$oid": "…" }` → ObjectId, `{ "$date": "…" }` → DateTime. Essencial para
/// o filtro por `_id` (edição no grid) casar com o documento real.
fn resolve_ejson(b: Bson) -> Bson {
    match b {
        Bson::Document(doc) => {
            if doc.len() == 1 {
                if let Some(Bson::String(s)) = doc.get("$oid") {
                    if let Ok(oid) = mongodb::bson::oid::ObjectId::parse_str(s) {
                        return Bson::ObjectId(oid);
                    }
                }
                if let Some(Bson::String(s)) = doc.get("$date") {
                    if let Ok(dt) = mongodb::bson::DateTime::parse_rfc3339_str(s) {
                        return Bson::DateTime(dt);
                    }
                }
            }
            let mut out = Document::new();
            for (k, v) in doc {
                out.insert(k, resolve_ejson(v));
            }
            Bson::Document(out)
        }
        Bson::Array(arr) => Bson::Array(arr.into_iter().map(resolve_ejson).collect()),
        other => other,
    }
}

/// Pipeline `[ {..}, {..} ]` (estilo mongosh) → Vec<Document>.
fn parse_pipeline(s: &str) -> Result<Vec<Document>, EngineError> {
    let s = s.trim();
    if s.is_empty() {
        return Ok(Vec::new());
    }
    let v: Value = json5::from_str(s)
        .map_err(|e| EngineError::Query(format!("invalid pipeline: {e}")))?;
    let bson = resolve_ejson(mongodb::bson::to_bson(&v).map_err(|e| EngineError::Query(e.to_string()))?);
    match bson {
        Bson::Array(arr) => arr
            .into_iter()
            .map(|b| match b {
                Bson::Document(d) => Ok(d),
                _ => Err(EngineError::Query("each pipeline stage must be an object".into())),
            })
            .collect(),
        _ => Err(EngineError::Query("o pipeline deve ser um array [ … ]".into())),
    }
}

/// Divide os argumentos de nível superior por vírgula, respeitando
/// chaves/colchetes/aspas — para `find(<filtro>, <projeção>)`.
fn split_top_level_args(s: &str) -> Vec<&str> {
    let bytes = s.as_bytes();
    let mut depth = 0i32;
    let mut quote: Option<u8> = None;
    let mut start = 0usize;
    let mut out = Vec::new();
    for (i, &b) in bytes.iter().enumerate() {
        match quote {
            Some(q) => {
                if b == q && (i == 0 || bytes[i - 1] != b'\\') {
                    quote = None;
                }
            }
            None => match b {
                b'"' | b'\'' => quote = Some(b),
                b'{' | b'[' | b'(' => depth += 1,
                b'}' | b']' | b')' => depth -= 1,
                b',' if depth == 0 => {
                    out.push(s[start..i].trim());
                    start = i + 1;
                }
                _ => {}
            },
        }
    }
    let tail = s[start..].trim();
    if !tail.is_empty() || out.is_empty() {
        out.push(tail);
    }
    out
}

/* ----------------------------- Execução ------------------------------ */

async fn run_command(
    client: &Client,
    db_name: &str,
    cmd: MongoCmd,
    max_rows: usize,
    // `comment` para taggear as operações longas (killOp via $currentOp). Vazio no
    // caminho de streaming, que tem seu próprio cancelamento.
    marker: &str,
) -> Result<ResultSet, EngineError> {
    let db = client.database(db_name);
    match cmd {
        MongoCmd::ShowDbs => {
            let names = client
                .list_database_names()
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            Ok(single_col("database", names))
        }
        MongoCmd::ShowCollections => {
            let names = db
                .list_collection_names()
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            Ok(single_col("collection", names))
        }
        MongoCmd::Find { coll, filter, projection } => {
            let coll = db.collection::<Document>(&coll);
            let mut action = coll.find(filter).limit((max_rows as i64) + 1);
            if let Some(proj) = projection {
                action = action.projection(proj);
            }
            if !marker.is_empty() {
                action = action.comment(marker.to_string());
            }
            let cursor = action.await.map_err(|e| EngineError::Query(e.to_string()))?;
            let docs = collect_docs(cursor, max_rows).await?;
            Ok(docs_to_result_set(docs, max_rows))
        }
        MongoCmd::Aggregate { coll, pipeline } => {
            let coll = db.collection::<Document>(&coll);
            let mut action = coll.aggregate(pipeline);
            if !marker.is_empty() {
                action = action.comment(marker.to_string());
            }
            let cursor = action.await.map_err(|e| EngineError::Query(e.to_string()))?;
            let docs = collect_docs(cursor, max_rows).await?;
            Ok(docs_to_result_set(docs, max_rows))
        }
        MongoCmd::CountDocuments { coll, filter } => {
            let coll = db.collection::<Document>(&coll);
            let mut action = coll.count_documents(filter);
            if !marker.is_empty() {
                action = action.comment(marker.to_string());
            }
            let n = action.await.map_err(|e| EngineError::Query(e.to_string()))?;
            Ok(single_col("count", vec![n.to_string()]))
        }
        MongoCmd::GetIndexes { coll } => {
            let coll = db.collection::<Document>(&coll);
            let mut cursor = coll
                .list_indexes()
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            let mut rows: Vec<Vec<Value>> = Vec::new();
            while let Some(next) = cursor.next().await {
                let idx = next.map_err(|e| EngineError::Query(e.to_string()))?;
                let name = idx.options.and_then(|o| o.name).unwrap_or_default();
                let keys = idx
                    .keys
                    .keys()
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(", ");
                rows.push(vec![Value::String(name), Value::String(keys)]);
            }
            Ok(ResultSet {
                columns: vec![col("name"), col("key")],
                rows,
                truncated: false,
                affected_rows: None,
            })
        }
        // --- Escrita ---
        MongoCmd::InsertOne { coll, doc } => {
            let r = db
                .collection::<Document>(&coll)
                .insert_one(doc)
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            Ok(write_summary(
                vec![("insertedId", opt_to_value(bson_cell_to_string(&r.inserted_id)))],
                Some(1),
            ))
        }
        MongoCmd::InsertMany { coll, docs } => {
            let r = db
                .collection::<Document>(&coll)
                .insert_many(docs)
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            let n = r.inserted_ids.len() as u64;
            Ok(write_summary(vec![("insertedCount", num(n))], Some(n)))
        }
        MongoCmd::UpdateOne { coll, filter, update } => {
            let r = db
                .collection::<Document>(&coll)
                .update_one(filter, update)
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            Ok(update_summary(r))
        }
        MongoCmd::UpdateMany { coll, filter, update } => {
            let r = db
                .collection::<Document>(&coll)
                .update_many(filter, update)
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            Ok(update_summary(r))
        }
        MongoCmd::ReplaceOne { coll, filter, replacement } => {
            let r = db
                .collection::<Document>(&coll)
                .replace_one(filter, replacement)
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            Ok(update_summary(r))
        }
        MongoCmd::DeleteOne { coll, filter } => {
            let r = db
                .collection::<Document>(&coll)
                .delete_one(filter)
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            Ok(write_summary(vec![("deletedCount", num(r.deleted_count))], Some(r.deleted_count)))
        }
        MongoCmd::DeleteMany { coll, filter } => {
            let r = db
                .collection::<Document>(&coll)
                .delete_many(filter)
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            Ok(write_summary(vec![("deletedCount", num(r.deleted_count))], Some(r.deleted_count)))
        }
        // --- Monitor ---
        MongoCmd::ServerStatus => {
            let ss = db
                .run_command(mongodb::bson::doc! { "serverStatus": 1 })
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            let version = client
                .database("admin")
                .run_command(mongodb::bson::doc! { "buildInfo": 1 })
                .await
                .ok()
                .and_then(|d| d.get_str("version").ok().map(String::from))
                .or_else(|| ss.get_str("version").ok().map(String::from))
                .unwrap_or_default();
            let mut p: Vec<(String, String)> = vec![("Version".into(), version)];
            if let Some(up) = dnum(&ss, "uptime") {
                p.push(("Uptime".into(), fmt_uptime(up)));
            }
            if let Ok(c) = ss.get_document("connections") {
                p.push((
                    "Connections".into(),
                    format!("{} / {} avail.", dnum(c, "current").unwrap_or(0), dnum(c, "available").unwrap_or(0)),
                ));
            }
            if let Ok(o) = ss.get_document("opcounters") {
                p.push((
                    "Ops (ins/qry/upd/del)".into(),
                    format!(
                        "{} / {} / {} / {}",
                        dnum(o, "insert").unwrap_or(0),
                        dnum(o, "query").unwrap_or(0),
                        dnum(o, "update").unwrap_or(0),
                        dnum(o, "delete").unwrap_or(0)
                    ),
                ));
            }
            if let Ok(m) = ss.get_document("mem") {
                if let Some(r) = dnum(m, "resident") {
                    p.push(("Resident memory".into(), format!("{r} MB")));
                }
            }
            if let Ok(n) = ss.get_document("network") {
                p.push((
                    "Network in / out".into(),
                    format!("{} / {}", fmt_bytes(dnum(n, "bytesIn").unwrap_or(0)), fmt_bytes(dnum(n, "bytesOut").unwrap_or(0))),
                ));
            }
            Ok(two_col_rows("metric", "value", p))
        }
        MongoCmd::CurrentOp => {
            let co = client
                .database("admin")
                .run_command(mongodb::bson::doc! { "currentOp": 1, "$all": false })
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            let mut rows: Vec<Vec<Value>> = Vec::new();
            if let Ok(inprog) = co.get_array("inprog") {
                for op in inprog {
                    if let Bson::Document(d) = op {
                        rows.push(vec![
                            sval(dnum(d, "opid").unwrap_or(0)),
                            Value::String(d.get_str("op").unwrap_or("").to_string()),
                            Value::String(d.get_str("ns").unwrap_or("").to_string()),
                            sval(dnum(d, "secs_running").unwrap_or(0)),
                            Value::String(d.get_str("desc").unwrap_or("").to_string()),
                        ]);
                    }
                }
            }
            Ok(ResultSet {
                columns: vec![col("opid"), col("op"), col("ns"), col("seconds"), col("desc")],
                rows,
                truncated: false,
                affected_rows: None,
            })
        }
        MongoCmd::CollStats => {
            let names = db
                .list_collection_names()
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            let mut scored: Vec<(i64, Vec<Value>)> = Vec::new();
            for name in names {
                let st = db
                    .run_command(mongodb::bson::doc! { "collStats": &name })
                    .await
                    .ok();
                let g = |k: &str| st.as_ref().and_then(|d| dnum(d, k)).unwrap_or(0);
                let size = g("size");
                scored.push((
                    size,
                    vec![
                        Value::String(name),
                        sval(g("count")),
                        Value::String(fmt_bytes(size)),
                        Value::String(fmt_bytes(g("storageSize"))),
                        sval(g("nindexes")),
                    ],
                ));
            }
            scored.sort_by(|a, b| b.0.cmp(&a.0));
            Ok(ResultSet {
                columns: vec![col("collection"), col("docs"), col("size"), col("storage"), col("indexes")],
                rows: scored.into_iter().take(30).map(|(_, r)| r).collect(),
                truncated: false,
                affected_rows: None,
            })
        }
        MongoCmd::KillOp { opid } => {
            client
                .database("admin")
                .run_command(mongodb::bson::doc! { "killOp": 1, "op": opid })
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            Ok(single_col("result", vec![format!("killOp {opid} sent")]))
        }
        MongoCmd::MonitorNote => Ok(single_col(
            "info",
            vec![
                "Not applicable to MongoDB: no (OLTP) row locks, and no \
                 accumulated query statistics without the profiler."
                    .into(),
            ],
        )),
    }
}

fn dnum(doc: &Document, key: &str) -> Option<i64> {
    match doc.get(key) {
        Some(Bson::Int32(n)) => Some(*n as i64),
        Some(Bson::Int64(n)) => Some(*n),
        Some(Bson::Double(f)) => Some(*f as i64),
        _ => None,
    }
}

fn sval(n: i64) -> Value {
    Value::String(n.to_string())
}

fn fmt_uptime(secs: i64) -> String {
    format!("{}h {}m {}s", secs / 3600, (secs % 3600) / 60, secs % 60)
}

fn fmt_bytes(b: i64) -> String {
    let f = b as f64;
    if f >= 1e9 {
        format!("{:.1} GB", f / 1e9)
    } else if f >= 1e6 {
        format!("{:.1} MB", f / 1e6)
    } else if f >= 1e3 {
        format!("{:.1} KB", f / 1e3)
    } else {
        format!("{b} B")
    }
}

fn two_col_rows(c1: &str, c2: &str, pairs: Vec<(String, String)>) -> ResultSet {
    ResultSet {
        columns: vec![col(c1), col(c2)],
        rows: pairs
            .into_iter()
            .map(|(a, b)| vec![Value::String(a), Value::String(b)])
            .collect(),
        truncated: false,
        affected_rows: None,
    }
}

fn num(n: u64) -> Value {
    Value::String(n.to_string())
}

/// Resultado de um write como 1 linha (colunas = métricas) + affected_rows.
fn write_summary(pairs: Vec<(&str, Value)>, affected: Option<u64>) -> ResultSet {
    let columns = pairs.iter().map(|(n, _)| col(n)).collect();
    let row = pairs.into_iter().map(|(_, v)| v).collect();
    ResultSet { columns, rows: vec![row], truncated: false, affected_rows: affected }
}

fn update_summary(r: mongodb::results::UpdateResult) -> ResultSet {
    write_summary(
        vec![
            ("matchedCount", num(r.matched_count)),
            ("modifiedCount", num(r.modified_count)),
            ("upsertedId", opt_to_value(r.upserted_id.as_ref().and_then(bson_cell_to_string))),
        ],
        Some(r.modified_count),
    )
}

/// Coleta até `max_rows` documentos do cursor (lê 1 a mais para marcar truncado).
async fn collect_docs(
    mut cursor: mongodb::Cursor<Document>,
    max_rows: usize,
) -> Result<Vec<Document>, EngineError> {
    let mut docs = Vec::new();
    while let Some(next) = cursor.next().await {
        let doc = next.map_err(|e| EngineError::Query(e.to_string()))?;
        docs.push(doc);
        if docs.len() > max_rows {
            break;
        }
    }
    Ok(docs)
}

/// Colunas de um lote: união dos campos de topo (`_id` primeiro, resto na
/// ordem de 1ª aparição); tipo = variante BSON do 1º valor não-nulo.
pub(crate) fn column_spec(docs: &[Document]) -> Vec<ColumnInfo> {
    let mut names: Vec<String> = Vec::new();
    if docs.iter().any(|d| d.contains_key("_id")) {
        names.push("_id".to_string());
    }
    for doc in docs {
        for k in doc.keys() {
            if k != "_id" && !names.iter().any(|c| c == k) {
                names.push(k.clone());
            }
        }
    }
    names
        .into_iter()
        .map(|name| {
            let type_name = docs
                .iter()
                .find_map(|d| match d.get(&name) {
                    Some(v) if !matches!(v, Bson::Null) => Some(bson_type_name(v).to_string()),
                    _ => None,
                })
                .unwrap_or_default();
            ColumnInfo { name, type_name }
        })
        .collect()
}

/// Projeta um documento na ordem das colunas dadas (campo ausente = NULL).
pub(crate) fn project(doc: &Document, cols: &[ColumnInfo]) -> Vec<Value> {
    cols.iter()
        .map(|c| opt_to_value(doc.get(&c.name).and_then(bson_cell_to_string)))
        .collect()
}

/// Projeta documentos numa tabela: colunas = união dos campos de topo
/// (`_id` primeiro, resto na ordem de 1ª aparição); aninhados viram JSON.
pub(crate) fn docs_to_result_set(mut docs: Vec<Document>, max_rows: usize) -> ResultSet {
    let truncated = docs.len() > max_rows;
    docs.truncate(max_rows);
    let columns = column_spec(&docs);
    let rows: Vec<Vec<Value>> = docs.iter().map(|doc| project(doc, &columns)).collect();
    ResultSet { columns, rows, truncated, affected_rows: None }
}

fn single_col(name: &str, values: Vec<String>) -> ResultSet {
    ResultSet {
        columns: vec![col(name)],
        rows: values.into_iter().map(|v| vec![Value::String(v)]).collect(),
        truncated: false,
        affected_rows: None,
    }
}

fn opt_to_value(o: Option<String>) -> Value {
    match o {
        Some(s) => Value::String(s),
        None => Value::Null,
    }
}

fn col(name: &str) -> ColumnInfo {
    ColumnInfo { name: name.to_string(), type_name: String::new() }
}

fn bson_type_name(v: &Bson) -> &'static str {
    match v {
        Bson::Double(_) => "double",
        Bson::String(_) => "string",
        Bson::Document(_) => "object",
        Bson::Array(_) => "array",
        Bson::Boolean(_) => "bool",
        Bson::Null => "null",
        Bson::Int32(_) => "int",
        Bson::Int64(_) => "long",
        Bson::ObjectId(_) => "objectId",
        Bson::DateTime(_) => "date",
        Bson::Decimal128(_) => "decimal",
        _ => "bson",
    }
}

/* ----------------------------- Streaming ----------------------------- */

/// Cancelamento de stream Mongo: best-effort. O cursor é fechado quando a task
/// cai (o canal fecha e o próximo send falha). O caminho não-streaming (execute)
/// usa `MongoCancel` com killOp de verdade.
pub(crate) fn stream_cancel() -> Box<dyn CancelHandle> {
    Box::new(StreamNoopCancel)
}

struct StreamNoopCancel;

#[async_trait]
impl CancelHandle for StreamNoopCancel {
    async fn cancel(&self) -> Result<(), EngineError> {
        Ok(())
    }
}

/// Task de streaming (usada por stream.rs): abre um cursor para find/aggregate
/// e pagina com backpressure. As COLUNAS são fixadas na 1ª página (o front só
/// anexa linhas) — campos que só aparecem em docs posteriores ficam de fora.
pub(crate) async fn stream_task(
    profile: ConnectionProfile,
    sql: String,
    page_size: usize,
    tx: mpsc::Sender<Result<StreamPage, EngineError>>,
) {
    let client = match build_client(&profile).await {
        Ok(c) => c,
        Err(e) => {
            let _ = tx.send(Err(e)).await;
            return;
        }
    };
    let default_db = default_db_of(&profile);
    let (db_name, command) = split_use(&sql, &default_db);
    let cmd = match parse_command(command) {
        Ok(c) => c,
        Err(e) => {
            let _ = tx.send(Err(e)).await;
            return;
        }
    };
    let db = client.database(&db_name);
    match cmd {
        MongoCmd::Find { coll, filter, projection } => {
            let coll = db.collection::<Document>(&coll);
            let mut action = coll.find(filter);
            if let Some(proj) = projection {
                action = action.projection(proj);
            }
            match action.await {
                Ok(cursor) => stream_cursor(cursor, page_size, tx).await,
                Err(e) => {
                    let _ = tx.send(Err(EngineError::Query(e.to_string()))).await;
                }
            }
        }
        MongoCmd::Aggregate { coll, pipeline } => {
            let coll = db.collection::<Document>(&coll);
            match coll.aggregate(pipeline).await {
                Ok(cursor) => stream_cursor(cursor, page_size, tx).await,
                Err(e) => {
                    let _ = tx.send(Err(EngineError::Query(e.to_string()))).await;
                }
            }
        }
        // show/count/getIndexes não têm cursor: uma página única e pronto.
        // Sem marcador: o streaming tem seu próprio caminho de cancelamento.
        other => match run_command(&client, &db_name, other, usize::MAX, "").await {
            Ok(rs) => {
                let _ = tx
                    .send(Ok(StreamPage { columns: rs.columns, rows: rs.rows, done: true }))
                    .await;
            }
            Err(e) => {
                let _ = tx.send(Err(e)).await;
            }
        },
    }
}

async fn stream_cursor(
    mut cursor: mongodb::Cursor<Document>,
    page_size: usize,
    tx: mpsc::Sender<Result<StreamPage, EngineError>>,
) {
    let mut columns: Option<Vec<ColumnInfo>> = None;
    let mut batch: Vec<Document> = Vec::new();
    loop {
        match cursor.next().await {
            Some(Ok(doc)) => {
                batch.push(doc);
                if batch.len() >= page_size {
                    let cols = columns.get_or_insert_with(|| column_spec(&batch)).clone();
                    let rows = batch.iter().map(|d| project(d, &cols)).collect();
                    batch.clear();
                    if tx.send(Ok(StreamPage { columns: cols, rows, done: false })).await.is_err() {
                        return; // consumidor encerrou; cursor cai no drop
                    }
                }
            }
            Some(Err(e)) => {
                let _ = tx.send(Err(EngineError::Query(e.to_string()))).await;
                return;
            }
            None => break,
        }
    }
    let cols = columns.get_or_insert_with(|| column_spec(&batch)).clone();
    let rows = batch.iter().map(|d| project(d, &cols)).collect();
    let _ = tx.send(Ok(StreamPage { columns: cols, rows, done: true })).await;
}

/// Valor BSON → texto de célula (None = NULL). Escalares limpos; aninhados JSON.
pub(crate) fn bson_cell_to_string(v: &Bson) -> Option<String> {
    match v {
        Bson::Null | Bson::Undefined => None,
        Bson::String(s) => Some(s.clone()),
        Bson::Double(d) => Some(d.to_string()),
        Bson::Int32(n) => Some(n.to_string()),
        Bson::Int64(n) => Some(n.to_string()),
        Bson::Boolean(b) => Some(b.to_string()),
        Bson::ObjectId(oid) => Some(oid.to_hex()),
        Bson::DateTime(dt) => Some(dt.try_to_rfc3339_string().unwrap_or_else(|_| dt.to_string())),
        Bson::Decimal128(d) => Some(d.to_string()),
        // Objetos/arrays/outros → JSON (extended relaxado).
        other => {
            let json: Value = other.clone().into_relaxed_extjson();
            Some(json.to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mongodb::bson::doc;

    fn cmd(t: &str) -> MongoCmd {
        parse_command(t).unwrap_or_else(|e| panic!("`{t}` deveria interpretar: {e:?}"))
    }
    fn err(t: &str) -> String {
        match parse_command(t) {
            Err(e) => format!("{e:?}"),
            Ok(_) => panic!("`{t}` deveria falhar"),
        }
    }

    // ---- parse_command: comandos sem coleção ----
    #[test]
    fn show_dbs_e_collections() {
        assert!(matches!(cmd("show dbs"), MongoCmd::ShowDbs));
        assert!(matches!(cmd("SHOW DATABASES;"), MongoCmd::ShowDbs));
        assert!(matches!(cmd("show collections"), MongoCmd::ShowCollections));
        assert!(matches!(cmd("show tables"), MongoCmd::ShowCollections));
    }
    #[test]
    fn comandos_de_monitor() {
        assert!(matches!(cmd("db.serverStatus()"), MongoCmd::ServerStatus));
        assert!(matches!(cmd("db.currentOp()"), MongoCmd::CurrentOp));
        assert!(matches!(cmd("db.collStats()"), MongoCmd::CollStats));
        assert!(matches!(cmd("db.monitorNote()"), MongoCmd::MonitorNote));
        assert!(matches!(cmd("db . serverStatus ( )"), MongoCmd::ServerStatus));
    }
    #[test]
    fn kill_op_le_o_id() {
        assert!(matches!(cmd("db.killOp(123)"), MongoCmd::KillOp { opid: 123 }));
        assert!(matches!(cmd("db.killOp(abc)"), MongoCmd::KillOp { opid: 0 }));
    }

    // ---- parse_command: leitura ----
    #[test]
    fn find_sem_argumentos_usa_filtro_vazio() {
        match cmd("db.users.find()") {
            MongoCmd::Find { coll, filter, projection } => {
                assert_eq!(coll, "users");
                assert!(filter.is_empty());
                assert!(projection.is_none());
            }
            _ => panic!(),
        }
    }
    #[test]
    fn find_com_filtro_estilo_mongosh() {
        match cmd("db.users.find({ age: { $gt: 18 }, nome: 'Ana' })") {
            MongoCmd::Find { filter, .. } => {
                assert_eq!(filter.get_str("nome").unwrap(), "Ana");
                assert_eq!(filter.get_document("age").unwrap().get_i64("$gt").unwrap(), 18);
            }
            _ => panic!(),
        }
    }
    #[test]
    fn find_com_projecao() {
        match cmd("db.users.find({}, { nome: 1 })") {
            MongoCmd::Find { projection, .. } => assert_eq!(projection.unwrap().get_i64("nome").unwrap(), 1),
            _ => panic!(),
        }
    }
    #[test]
    fn find_virgula_dentro_do_objeto_nao_separa_argumentos() {
        match cmd("db.c.find({ a: 1, b: 2 })") {
            MongoCmd::Find { filter, projection, .. } => {
                assert_eq!(filter.len(), 2);
                assert!(projection.is_none());
            }
            _ => panic!(),
        }
    }
    #[test]
    fn colecao_entre_aspas_e_ponto_e_virgula_final() {
        assert!(matches!(cmd("db.\"minha\".find({});"), MongoCmd::Find { coll, .. } if coll == "minha"));
    }
    #[test]
    fn operacao_em_qualquer_caixa() {
        assert!(matches!(cmd("db.c.FIND({})"), MongoCmd::Find { .. }));
        assert!(matches!(cmd("db.c.countDocuments({})"), MongoCmd::CountDocuments { .. }));
        assert!(matches!(cmd("db.c.count({})"), MongoCmd::CountDocuments { .. }));
    }
    #[test]
    fn aggregate_le_o_pipeline() {
        match cmd("db.c.aggregate([{ $match: { a: 1 } }, { $limit: 5 }])") {
            MongoCmd::Aggregate { pipeline, .. } => assert_eq!(pipeline.len(), 2),
            _ => panic!(),
        }
    }
    #[test]
    fn get_indexes_nas_duas_grafias() {
        assert!(matches!(cmd("db.c.getIndexes()"), MongoCmd::GetIndexes { .. }));
        assert!(matches!(cmd("db.c.getIndices()"), MongoCmd::GetIndexes { .. }));
    }

    // ---- parse_command: escrita ----
    #[test]
    fn insert_one_e_many() {
        assert!(matches!(cmd("db.c.insertOne({ a: 1 })"), MongoCmd::InsertOne { .. }));
        match cmd("db.c.insertMany([{a:1},{a:2},{a:3}])") {
            MongoCmd::InsertMany { docs, .. } => assert_eq!(docs.len(), 3),
            _ => panic!(),
        }
    }
    #[test]
    fn update_one_many_e_replace() {
        assert!(matches!(cmd("db.c.updateOne({a:1},{$set:{b:2}})"), MongoCmd::UpdateOne { .. }));
        assert!(matches!(cmd("db.c.updateMany({a:1},{$set:{b:2}})"), MongoCmd::UpdateMany { .. }));
        assert!(matches!(cmd("db.c.replaceOne({a:1},{b:2})"), MongoCmd::ReplaceOne { .. }));
    }
    #[test]
    fn update_separa_filtro_e_atualizacao() {
        match cmd("db.c.updateOne({ a: 1 }, { $set: { b: 2 } })") {
            MongoCmd::UpdateOne { filter, update, .. } => {
                assert_eq!(filter.get_i64("a").unwrap(), 1);
                assert!(update.contains_key("$set"));
            }
            _ => panic!(),
        }
    }
    #[test]
    fn delete_one_e_many() {
        assert!(matches!(cmd("db.c.deleteOne({a:1})"), MongoCmd::DeleteOne { .. }));
        assert!(matches!(cmd("db.c.deleteMany({})"), MongoCmd::DeleteMany { .. }));
    }

    // ---- parse_command: erros ----
    #[test]
    fn texto_sem_db_e_recusado_com_ajuda() {
        assert!(err("select 1").contains("invalid Mongo command"));
    }
    #[test]
    fn sem_ponto_ou_parenteses() {
        assert!(err("db.c").contains("invalid Mongo command"));
        assert!(err("db.c.find").contains("invalid Mongo command"));
    }
    #[test]
    fn parentese_nao_fechado() {
        assert!(err("db.c.find({a:1}").contains("missing ')'"));
    }
    #[test]
    fn operacao_desconhecida_lista_as_suportadas() {
        let e = err("db.c.drop()");
        assert!(e.contains("unsupported Mongo operation: 'drop'"));
        assert!(e.contains("deleteOne/Many"));
    }
    #[test]
    fn filtro_invalido() {
        assert!(err("db.c.find({a:)").contains("invalid filter"));
    }
    #[test]
    fn filtro_que_nao_e_objeto() {
        assert!(err("db.c.find([1,2])").contains("objeto"));
    }
    #[test]
    fn pipeline_que_nao_e_array() {
        assert!(err("db.c.aggregate({a:1})").contains("array"));
    }
    #[test]
    fn estagio_do_pipeline_precisa_ser_objeto() {
        assert!(err("db.c.aggregate([1])").contains("must be an object"));
    }

    // ---- split_use ----
    #[test]
    fn use_define_o_banco_e_devolve_o_resto() {
        let (db, rest) = split_use("use loja;\ndb.c.find({})", "padrao");
        assert_eq!(db, "loja");
        assert_eq!(rest, "db.c.find({})");
    }
    #[test]
    fn sem_use_vale_o_padrao() {
        let (db, rest) = split_use("  db.c.find({})  ", "padrao");
        assert_eq!(db, "padrao");
        assert_eq!(rest, "db.c.find({})");
    }
    #[test]
    fn use_com_quebra_de_linha_sem_ponto_e_virgula() {
        let (db, rest) = split_use("USE app\ndb.c.find({})", "x");
        assert_eq!(db, "app");
        assert_eq!(rest, "db.c.find({})");
    }
    #[test]
    fn use_vazio_cai_no_padrao() {
        assert_eq!(split_use("use ;db.c.find({})", "padrao").0, "padrao");
    }

    // ---- split_top_level_args ----
    #[test]
    fn args_de_nivel_superior() {
        assert_eq!(split_top_level_args("{a:1}, {b:2}"), vec!["{a:1}", "{b:2}"]);
        assert_eq!(split_top_level_args("{a:[1,2]}"), vec!["{a:[1,2]}"]);
        assert_eq!(split_top_level_args("'a,b', 2"), vec!["'a,b'", "2"]);
        assert_eq!(split_top_level_args(""), vec![""]);
    }

    // ---- EJSON ----
    #[test]
    fn oid_e_date_viram_tipos_bson() {
        let d = parse_doc(r#"{ _id: { "$oid": "507f1f77bcf86cd799439011" }, t: { "$date": "2024-01-02T03:04:05Z" } }"#).unwrap();
        assert!(matches!(d.get("_id"), Some(Bson::ObjectId(_))));
        assert!(matches!(d.get("t"), Some(Bson::DateTime(_))));
    }
    #[test]
    fn oid_invalido_continua_documento() {
        let d = parse_doc(r#"{ _id: { "$oid": "nao" } }"#).unwrap();
        assert!(matches!(d.get("_id"), Some(Bson::Document(_))));
    }
    #[test]
    fn oid_dentro_de_array() {
        let d = parse_doc(r#"{ ids: [ { "$oid": "507f1f77bcf86cd799439011" } ] }"#).unwrap();
        assert!(matches!(d.get_array("ids").unwrap()[0], Bson::ObjectId(_)));
    }
    #[test]
    fn doc_vazio() {
        assert!(parse_doc("  ").unwrap().is_empty());
    }

    // ---- colunas e células ----
    #[test]
    fn colunas_com_id_primeiro_e_uniao_dos_campos() {
        let docs = vec![doc! { "b": 1, "_id": 1 }, doc! { "a": "x", "_id": 2 }];
        let names: Vec<_> = column_spec(&docs).into_iter().map(|c| c.name).collect();
        assert_eq!(names, vec!["_id", "b", "a"]);
    }
    #[test]
    fn tipo_vem_do_primeiro_valor_nao_nulo() {
        let docs = vec![doc! { "x": Bson::Null }, doc! { "x": 5_i64 }];
        assert_eq!(column_spec(&docs)[0].type_name, "long");
    }
    #[test]
    fn nomes_de_tipo_bson() {
        assert_eq!(bson_type_name(&Bson::Int32(1)), "int");
        assert_eq!(bson_type_name(&Bson::Double(1.0)), "double");
        assert_eq!(bson_type_name(&Bson::String("a".into())), "string");
        assert_eq!(bson_type_name(&Bson::Boolean(true)), "bool");
        assert_eq!(bson_type_name(&Bson::Array(vec![])), "array");
        assert_eq!(bson_type_name(&Bson::Document(doc! {})), "object");
    }
    #[test]
    fn celulas_escalares_e_nulas() {
        assert_eq!(bson_cell_to_string(&Bson::Int32(7)), Some("7".into()));
        assert_eq!(bson_cell_to_string(&Bson::Boolean(false)), Some("false".into()));
        assert_eq!(bson_cell_to_string(&Bson::Null), None);
        assert_eq!(bson_cell_to_string(&Bson::String("oi".into())), Some("oi".into()));
    }
    #[test]
    fn object_id_vira_hex() {
        let oid = mongodb::bson::oid::ObjectId::parse_str("507f1f77bcf86cd799439011").unwrap();
        assert_eq!(bson_cell_to_string(&Bson::ObjectId(oid)), Some("507f1f77bcf86cd799439011".into()));
    }
    #[test]
    fn aninhados_viram_json() {
        let s = bson_cell_to_string(&Bson::Document(doc! { "a": 1 })).unwrap();
        assert!(s.contains("\"a\""));
        assert!(bson_cell_to_string(&Bson::Array(vec![Bson::Int32(1)])).unwrap().starts_with('['));
    }
    #[test]
    fn projeta_campo_ausente_como_nulo() {
        let cols = column_spec(&[doc! { "a": 1, "b": 2 }]);
        let row = project(&doc! { "a": 1 }, &cols);
        assert_eq!(row, vec![Value::String("1".into()), Value::Null]);
    }
    #[test]
    fn resultado_trunca_e_sinaliza() {
        let docs = (0..5).map(|i| doc! { "i": i }).collect();
        let rs = docs_to_result_set(docs, 3);
        assert_eq!(rs.rows.len(), 3);
        assert!(rs.truncated);
    }
    #[test]
    fn resultado_sem_truncar() {
        let rs = docs_to_result_set(vec![doc! { "i": 1 }], 10);
        assert!(!rs.truncated);
    }

    // ---- formatação ----
    #[test]
    fn bytes_legiveis() {
        assert_eq!(fmt_bytes(512), "512 B");
        assert_eq!(fmt_bytes(2_500), "2.5 KB");
        assert_eq!(fmt_bytes(3_000_000), "3.0 MB");
        assert_eq!(fmt_bytes(4_200_000_000), "4.2 GB");
    }
    #[test]
    fn uptime_legivel() {
        assert_eq!(fmt_uptime(3_725), "1h 2m 5s");
        assert_eq!(fmt_uptime(0), "0h 0m 0s");
    }
    #[test]
    fn numero_de_documento_de_varios_tipos() {
        let d = doc! { "a": 1_i32, "b": 2_i64, "c": 3.9_f64, "d": "x" };
        assert_eq!(dnum(&d, "a"), Some(1));
        assert_eq!(dnum(&d, "b"), Some(2));
        assert_eq!(dnum(&d, "c"), Some(3));
        assert_eq!(dnum(&d, "d"), None);
        assert_eq!(dnum(&d, "zz"), None);
    }
}

#[cfg(test)]
mod srv_tests {
    use super::*;

    fn profile(opts: &[(&str, &str)]) -> ConnectionProfile {
        let mut p: ConnectionProfile = serde_json::from_value(serde_json::json!({
            "id": "x", "name": "x", "driver": "mongodb", "host": "cluster0.abc.mongodb.net",
            "port": 27017, "user": "", "password": "", "tls": "require"
        }))
        .unwrap();
        for (k, v) in opts {
            p.options.insert(k.to_string(), v.to_string());
        }
        p
    }

    #[test]
    fn srv_so_com_a_opcao_ligada() {
        assert!(srv_enabled(&profile(&[("srv", "true")])));
        assert!(!srv_enabled(&profile(&[])));
        assert!(!srv_enabled(&profile(&[("srv", "")])));
    }
}

#[cfg(test)]
mod script_tests {
    use super::split_script;

    #[test]
    fn uma_linha_por_comando() {
        let s = split_script("use teste;\ndb.c.insertOne({ a: 1 })\ndb.c.find({ b: \"x;y\" })\n\ndb.c.deleteOne({})");
        assert_eq!(
            s,
            vec![
                (1, "use teste".to_string()),
                (2, "db.c.insertOne({ a: 1 })".to_string()),
                (3, "db.c.find({ b: \"x;y\" })".to_string()),
                (5, "db.c.deleteOne({})".to_string()),
            ]
        );
    }

    #[test]
    fn multilinha_encadeamento_e_comentarios() {
        let s = split_script("// topo\ndb.m.aggregate([\n  { $limit: 1 }\n])\n  .x()\n/* fim */");
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].0, 2);
        assert!(s[0].1.starts_with("db.m.aggregate(["));
    }

    #[test]
    fn use_sozinho_vira_comando() {
        assert_eq!(split_script("use loja"), vec![(1, "use loja".to_string())]);
    }
}

/// Ponta a ponta contra um Mongo de verdade: `BELTRAN_MONGO_PORT=27117 cargo test --lib mongo_live -- --ignored`.
#[cfg(test)]
mod live_tests {
    use super::*;

    #[tokio::test]
    #[ignore]
    async fn mongo_live_script_de_varias_linhas() {
        let port: u16 = std::env::var("BELTRAN_MONGO_PORT").unwrap_or("27017".into()).parse().unwrap();
        let p: ConnectionProfile = serde_json::from_value(serde_json::json!({
            "id": "x", "name": "x", "driver": "mongodb", "host": "127.0.0.1",
            "port": port, "user": "", "password": "", "tls": "disable"
        }))
        .unwrap();
        let mut s = MongoSession::connect(&p).await.unwrap();
        let script = r#"use teste_beltran;
db.clientes.deleteMany({})
db.clientes.insertOne({ nome: "Ana", cidade: "Recife", criadoEm: { $date: "2026-12-04T00:00:00Z" } })
db.clientes.insertMany([{ nome: "Bia", cidade: "SP" }, { nome: "Caio", cidade: "SP" }])
db.clientes.find({ cidade: "SP" })
db.clientes.updateOne({ nome: "Ana" }, { $set: { cidade: "Olinda" } })
db.clientes.updateMany({ cidade: "SP" }, { $set: { vip: true } })
db.clientes.deleteOne({ nome: "Caio" })"#;
        let out = s.execute(script, 100).await.unwrap();
        assert_eq!(out.result_sets.len(), 7);
        assert_eq!(out.result_sets[3].rows.len(), 2); // find SP
        // `use` sozinho (banco que ainda nem existe): troca o banco da sessão, sem erro.
        let only_use = s.execute("use banco_novo_beltran", 10).await.unwrap();
        assert!(only_use.result_sets.is_empty());
        assert_eq!(only_use.messages, vec!["switched to db banco_novo_beltran".to_string()]);
        assert_eq!(s.default_db, "banco_novo_beltran");
        let err = s.execute("use teste_beltran;\ndb.clientes.find({})\ndb.clientes.sort({})", 10).await.unwrap_err();
        assert!(err.to_string().contains("line 3:"), "{err}");
        let _ = s.execute("use teste_beltran; db.clientes.deleteMany({})", 10).await;
    }
}
