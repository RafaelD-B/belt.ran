//! Driver Kafka (fatia 1: conectar + listar tópicos + consumir).
//!
//! Kafka não é banco: a "conexão" é um cluster de brokers e não há query SQL.
//! Para caber no belt.ran, o driver interpreta comandos de "shell" e projeta o
//! resultado no `ResultSet` (cada MENSAGEM vira uma linha), igual ao Mongo:
//!   topics                                   → lista de tópicos
//!   consume <topico> [from earliest|latest]  → mensagens (partition/offset/
//!            [limit N] [offset <n>]             timestamp/key/value/headers)
//!
//! Backend rskafka (puro Rust). v1: PLAINTEXT + SASL PLAIN. TLS vem depois.

use std::collections::HashMap;

use std::collections::BTreeMap;
use std::sync::Arc;

use apache_avro::Schema as AvroSchema;
use async_trait::async_trait;
use base64::Engine as _;
use chrono::Utc;
use rskafka::client::partition::{Compression, OffsetAt, UnknownTopicHandling};
use rskafka::client::{Client, ClientBuilder, Credentials, SaslConfig};
use rskafka::record::Record;
use serde_json::Value;
use tokio::sync::Notify;

use super::driver::{CancelHandle, DbSession};
use super::types::{ColumnInfo, ConnectionProfile, EngineError, QueryOutcome, ResultSet};

pub struct KafkaSession {
    client: Client,
    registry: Option<SchemaRegistry>,
    /// Alvo do admin protocol (ACLs + metadata) — conexão TCP própria.
    admin: super::kafka_admin::AdminTarget,
    /// Sinaliza o cancelamento: aborta a espera do consumo/admin in-flight.
    notify: Arc<Notify>,
}

impl KafkaSession {
    pub async fn connect(profile: &ConnectionProfile) -> Result<Self, EngineError> {
        let brokers = brokers_of(profile);
        let mut builder = ClientBuilder::new(brokers).client_id("belt.ran");
        // SASL: ativa quando há usuário e a segurança não é PLAINTEXT explícito.
        // Mecanismo via options: PLAIN (padrão), SCRAM-SHA-256, SCRAM-SHA-512.
        let security = profile.options.get("security").map(|s| s.as_str()).unwrap_or("");
        if !profile.user.is_empty() && security != "PLAINTEXT" {
            let creds = Credentials::new(profile.user.clone(), profile.password.clone());
            let sasl = match profile.options.get("saslMechanism").map(|s| s.as_str()) {
                Some("SCRAM-SHA-256") => SaslConfig::ScramSha256(creds),
                Some("SCRAM-SHA-512") => SaslConfig::ScramSha512(creds),
                _ => SaslConfig::Plain(creds),
            };
            builder = builder.sasl_config(sasl);
        }
        // TLS (SASL_SSL / SSL): reusa o rustls do resto do app (require aceita
        // autoassinado; verifyfull valida a CA do sistema). SASL_SSL liga TLS
        // por padrão mesmo sem escolher o modo (via effective_tls).
        let tls_mode = super::kafka_admin::effective_tls(profile);
        if !matches!(tls_mode, super::types::TlsMode::Disable) {
            let cfg = super::postgres::rustls_config(tls_mode)?;
            builder = builder.tls_config(std::sync::Arc::new(cfg));
        }
        let client = builder
            .build()
            .await
            .map_err(|e| EngineError::Connect(e.to_string()))?;
        let registry = profile
            .options
            .get("schemaRegistryUrl")
            .map(|s| s.trim().trim_end_matches('/'))
            .filter(|s| !s.is_empty())
            .map(|base| {
                // Basic auth: Confluent Cloud usa API key:secret; Redpanda/self-hosted
                // aceitam usuário/senha. Sem usuário → sem cabeçalho.
                let user = profile.options.get("schemaRegistryUser").cloned().unwrap_or_default();
                let pass = profile.options.get("schemaRegistryPassword").cloned().unwrap_or_default();
                let auth = (!user.trim().is_empty()).then(|| (user, pass));
                SchemaRegistry { http: reqwest::Client::new(), base: base.to_string(), auth }
            });
        let admin = super::kafka_admin::AdminTarget::from_profile(profile);
        Ok(Self { client, registry, admin, notify: Arc::new(Notify::new()) })
    }
}

/* ------------------------- Schema Registry --------------------------- */

/// Cliente HTTP do Schema Registry (Confluent/Redpanda). Decodifica o "wire
/// format" das mensagens: [0x00][schema id u32 BE][payload].
struct SchemaRegistry {
    http: reqwest::Client,
    base: String,
    /// Basic auth (usuário, senha) quando o registry exige autenticação.
    auth: Option<(String, String)>,
}

/// Schema resolvido para um id (cacheado por consumo).
enum Resolved {
    Avro(Box<AvroSchema>),
    Json,
    Unsupported,
}

impl SchemaRegistry {
    /// GET com Basic auth aplicado (quando configurado).
    fn get(&self, url: &str) -> reqwest::RequestBuilder {
        let rb = self.http.get(url);
        match &self.auth {
            Some((user, pass)) => rb.basic_auth(user, Some(pass)),
            None => rb,
        }
    }

    async fn resolve(&self, id: u32) -> Resolved {
        let url = format!("{}/schemas/ids/{id}", self.base);
        let Ok(resp) = self.get(&url).send().await else {
            return Resolved::Unsupported;
        };
        if !resp.status().is_success() {
            return Resolved::Unsupported;
        }
        let Ok(text) = resp.text().await else {
            return Resolved::Unsupported;
        };
        let Ok(body) = serde_json::from_str::<serde_json::Value>(&text) else {
            return Resolved::Unsupported;
        };
        let stype = body.get("schemaType").and_then(|v| v.as_str()).unwrap_or("AVRO");
        let schema_str = body.get("schema").and_then(|v| v.as_str()).unwrap_or("");
        match stype {
            "JSON" => Resolved::Json,
            "AVRO" => match AvroSchema::parse_str(schema_str) {
                Ok(s) => Resolved::Avro(Box::new(s)),
                Err(_) => Resolved::Unsupported,
            },
            _ => Resolved::Unsupported, // PROTOBUF ainda não
        }
    }

    async fn subjects(&self) -> Result<Vec<String>, EngineError> {
        let url = format!("{}/subjects", self.base);
        let resp = self
            .get(&url)
            .send()
            .await
            .map_err(|e| EngineError::Query(format!("Schema Registry: {e}")))?;
        let status = resp.status();
        let text = resp.text().await.map_err(|e| EngineError::Query(format!("Schema Registry: {e}")))?;
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(EngineError::Query(format!(
                "Schema Registry: authentication refused ({status}). Check the registry user/password."
            )));
        }
        serde_json::from_str::<Vec<String>>(&text)
            .map_err(|e| EngineError::Query(format!("Schema Registry: {e}")))
    }
}

/// Schema id do wire format (magic byte 0), se houver.
fn schema_id_of(bytes: &[u8]) -> Option<u32> {
    if bytes.len() >= 5 && bytes[0] == 0 {
        Some(u32::from_be_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]))
    } else {
        None
    }
}

/// Brokers a partir do perfil: host com ':' ou ',' é lista pronta; senão host:porta.
fn brokers_of(profile: &ConnectionProfile) -> Vec<String> {
    let host = profile.host.trim();
    if host.contains(',') || host.contains(':') {
        host.split(',')
            .map(|b| b.trim().to_string())
            .filter(|b| !b.is_empty())
            .collect()
    } else {
        vec![format!("{host}:{}", profile.port)]
    }
}

#[async_trait]
impl DbSession for KafkaSession {
    async fn execute(&mut self, sql: &str, max_rows: usize) -> Result<QueryOutcome, EngineError> {
        let start = std::time::Instant::now();
        let cmd = parse_command(sql)?;
        // Corre a operação contra o sinal de cancelamento. Kafka não tem "kill"
        // server-side; ao cancelar, o future é descartado — o consumo/fetch para de
        // esperar e o controle volta ao usuário. `enable()` fecha a corrida.
        let notify = self.notify.clone();
        let notified = notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        let compute = async {
            let rs = match cmd {
                KafkaCmd::Topics => list_topics(&self.client).await?,
                KafkaCmd::Consume { topic, from, limit } => {
                    consume(&self.client, &topic, from, limit.min(max_rows.max(1)), self.registry.as_ref()).await?
                }
                KafkaCmd::Schemas => {
                    let reg = self.registry.as_ref().ok_or_else(|| {
                        EngineError::Query("set the Schema Registry URL in the connection".into())
                    })?;
                    let subjects = reg.subjects().await?;
                    single_col("subject", subjects)
                }
                KafkaCmd::Produce { topic, key, value } => produce(&self.client, &topic, key, value).await?,
                KafkaCmd::Groups => consumer_groups(&self.client).await?,
                KafkaCmd::Lag { group } => group_lag(&self.client, &group).await?,
                KafkaCmd::LagAll => lag_all(&self.client).await?,
                KafkaCmd::Cluster => cluster_result(&self.client, &self.admin).await?,
                KafkaCmd::Brokers => brokers_result(&self.admin).await?,
                KafkaCmd::Acls => acls_result(&self.admin).await?,
                KafkaCmd::Grant(spec) => grant_result(&self.admin, spec).await?,
                KafkaCmd::Revoke(spec) => revoke_result(&self.admin, spec).await?,
            };
            Ok::<ResultSet, EngineError>(rs)
        };
        let rs = tokio::select! {
            r = compute => r?,
            _ = &mut notified => return Err(EngineError::Query("consulta cancelada".into())),
        };
        Ok(QueryOutcome {
            result_sets: vec![rs],
            elapsed_ms: start.elapsed().as_millis() as u64,
            messages: Vec::new(),
            reconnected: false,
        })
    }

    async fn ping(&mut self) -> Result<(), EngineError> {
        self.client
            .list_topics()
            .await
            .map(|_| ())
            .map_err(|e| EngineError::Connect(e.to_string()))
    }

    fn is_closed(&self) -> bool {
        false // rskafka reconecta internamente
    }

    fn cancel_handle(&self) -> Box<dyn CancelHandle> {
        cancel_for(self.notify.clone())
    }
}

/// Cancelamento da operação in-flight: acorda o waiter em `execute()`, que descarta
/// o future do consumo/admin (para de esperar e devolve o controle). Sem operação
/// em voo, `notify_waiters()` é no-op — não afeta a próxima.
pub(crate) fn cancel_for(notify: Arc<Notify>) -> Box<dyn CancelHandle> {
    Box::new(KafkaCancel { notify })
}

struct KafkaCancel {
    notify: Arc<Notify>,
}

#[async_trait]
impl CancelHandle for KafkaCancel {
    async fn cancel(&self) -> Result<(), EngineError> {
        self.notify.notify_waiters();
        Ok(())
    }
}

/* ----------------------------- Parsing ------------------------------- */

enum From {
    Earliest,
    Latest,
    Offset(i64),
}

enum KafkaCmd {
    Topics,
    Schemas,
    Groups,
    Lag { group: String },
    LagAll,
    Cluster,
    Brokers,
    Consume { topic: String, from: From, limit: usize },
    Produce { topic: String, key: Option<String>, value: String },
    Acls,
    Grant(super::kafka_admin::AclSpec),
    Revoke(super::kafka_admin::AclSpec),
}

fn parse_command(text: &str) -> Result<KafkaCmd, EngineError> {
    let t = text.trim().trim_end_matches(';').trim();
    let toks: Vec<&str> = t.split_whitespace().collect();
    let head = toks.first().map(|s| s.to_lowercase()).unwrap_or_default();

    if head == "topics" || (head == "show" && toks.get(1).map(|s| s.eq_ignore_ascii_case("topics")) == Some(true)) {
        return Ok(KafkaCmd::Topics);
    }
    if head == "schemas" || head == "subjects" {
        return Ok(KafkaCmd::Schemas);
    }
    if head == "groups" || head == "consumer-groups" {
        return Ok(KafkaCmd::Groups);
    }
    if head == "cluster" || head == "overview" {
        return Ok(KafkaCmd::Cluster);
    }
    if head == "brokers" {
        return Ok(KafkaCmd::Brokers);
    }
    if head == "acls" || (head == "show" && toks.get(1).map(|s| s.eq_ignore_ascii_case("acls")) == Some(true)) {
        return Ok(KafkaCmd::Acls);
    }
    if head == "grant" {
        let spec = super::kafka_admin::parse_acl_spec(&toks[1..])?;
        return Ok(KafkaCmd::Grant(spec));
    }
    if head == "revoke" {
        let spec = super::kafka_admin::parse_acl_spec(&toks[1..])?;
        return Ok(KafkaCmd::Revoke(spec));
    }
    if head == "lag" {
        // `lag` (sem grupo) = resumo de todos os grupos; `lag <grupo>` = detalhe.
        match toks.get(1).map(|s| s.trim_matches(['"', '\'', '`']).to_string()).filter(|s| !s.is_empty()) {
            Some(group) => return Ok(KafkaCmd::Lag { group }),
            None => return Ok(KafkaCmd::LagAll),
        }
    }
    if head == "produce" {
        // produce <topico> [key <k>] [value] <mensagem…>
        let after = t[head.len()..].trim_start();
        let (topic_raw, rest) = after.split_once(char::is_whitespace).unwrap_or((after, ""));
        let topic = topic_raw.trim_matches(['"', '\'', '`']).to_string();
        if topic.is_empty() {
            return Err(EngineError::Query("usage: produce <topic> [key <k>] value <message>".into()));
        }
        let rest = rest.trim();
        let low = rest.to_lowercase();
        let (key, value) = if low.starts_with("key ") {
            let after_key = rest[4..].trim_start();
            let (k, v) = after_key.split_once(char::is_whitespace).unwrap_or((after_key, ""));
            let v = v.trim_start();
            let v = v.strip_prefix("value ").or_else(|| v.strip_prefix("VALUE ")).unwrap_or(v).trim();
            (Some(k.to_string()), v.to_string())
        } else if low.starts_with("value ") {
            (None, rest[6..].trim().to_string())
        } else {
            (None, rest.to_string())
        };
        if value.is_empty() {
            return Err(EngineError::Query("empty message — usage: produce <topic> value <message>".into()));
        }
        return Ok(KafkaCmd::Produce { topic, key, value });
    }
    if head == "consume" {
        let topic = toks
            .get(1)
            .map(|s| s.trim_matches(['"', '\'', '`']).to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| EngineError::Query("usage: consume <topic> [from earliest|latest] [limit N]".into()))?;
        let mut from = From::Latest;
        let mut limit = 200usize;
        let mut i = 2;
        while i < toks.len() {
            match toks[i].to_lowercase().as_str() {
                "from" => {
                    match toks.get(i + 1).map(|s| s.to_lowercase()) {
                        Some(ref m) if m == "earliest" || m == "begin" => from = From::Earliest,
                        Some(ref m) if m == "latest" || m == "end" => from = From::Latest,
                        _ => {}
                    }
                    i += 2;
                }
                "offset" => {
                    if let Some(n) = toks.get(i + 1).and_then(|s| s.parse::<i64>().ok()) {
                        from = From::Offset(n);
                    }
                    i += 2;
                }
                "limit" => {
                    if let Some(n) = toks.get(i + 1).and_then(|s| s.parse::<usize>().ok()) {
                        limit = n.clamp(1, 100_000);
                    }
                    i += 2;
                }
                _ => i += 1,
            }
        }
        return Ok(KafkaCmd::Consume { topic, from, limit });
    }
    Err(EngineError::Query(
        "invalid Kafka command. Use: topics · schemas · groups · lag [group] · cluster · brokers · consume <topic> [from earliest|latest] [limit N] · produce <topic> [key <k>] value <msg> · acls · grant/revoke <principal> <op> on <topic|group|cluster> <name> [allow|deny]".into(),
    ))
}

/// Publica uma mensagem (partição 0 na v1 — sem partitioner por hash de chave).
async fn produce(client: &Client, topic: &str, key: Option<String>, value: String) -> Result<ResultSet, EngineError> {
    let pc = client
        .partition_client(topic.to_string(), 0, UnknownTopicHandling::Error)
        .await
        .map_err(|e| EngineError::Query(e.to_string()))?;
    let rec = Record {
        key: key.map(|k| k.into_bytes()),
        value: Some(value.into_bytes()),
        headers: BTreeMap::new(),
        timestamp: Utc::now(),
    };
    let offsets = pc
        .produce(vec![rec], Compression::NoCompression)
        .await
        .map_err(|e| EngineError::Query(e.to_string()))?;
    let offset = offsets.first().copied().unwrap_or(-1);
    Ok(ResultSet {
        columns: vec![col("topic"), col("partition"), col("offset")],
        rows: vec![vec![
            Value::String(topic.to_string()),
            Value::String("0".to_string()),
            Value::String(offset.to_string()),
        ]],
        truncated: false,
        affected_rows: Some(1),
    })
}

/* ----------------------------- Execução ------------------------------ */

async fn list_topics(client: &Client) -> Result<ResultSet, EngineError> {
    let mut topics = client
        .list_topics()
        .await
        .map_err(|e| EngineError::Query(e.to_string()))?;
    topics.sort_by(|a, b| a.name.cmp(&b.name));
    let rows = topics
        .into_iter()
        .map(|t| {
            vec![
                Value::String(t.name),
                Value::String(t.partitions.len().to_string()),
            ]
        })
        .collect();
    Ok(ResultSet {
        columns: vec![col("topic"), col("partitions")],
        rows,
        truncated: false,
        affected_rows: None,
    })
}

struct Msg {
    partition: i32,
    offset: i64,
    ts: chrono::DateTime<chrono::Utc>,
    key: Option<Vec<u8>>,
    value: Option<Vec<u8>>,
    headers: std::collections::BTreeMap<String, Vec<u8>>,
}

async fn consume(
    client: &Client,
    topic: &str,
    from: From,
    limit: usize,
    registry: Option<&SchemaRegistry>,
) -> Result<ResultSet, EngineError> {
    let topics = client
        .list_topics()
        .await
        .map_err(|e| EngineError::Query(e.to_string()))?;
    let t = topics
        .into_iter()
        .find(|t| t.name == topic)
        .ok_or_else(|| EngineError::Query(format!("topic '{topic}' not found")))?;

    let parts: Vec<i32> = t.partitions.iter().copied().collect();
    let per = (limit / parts.len().max(1)).max(1);
    let mut msgs: Vec<Msg> = Vec::new();

    for p in parts {
        let pc = client
            .partition_client(topic.to_string(), p, UnknownTopicHandling::Error)
            .await
            .map_err(|e| EngineError::Query(e.to_string()))?;
        let earliest = pc.get_offset(OffsetAt::Earliest).await.map_err(|e| EngineError::Query(e.to_string()))?;
        let latest = pc.get_offset(OffsetAt::Latest).await.map_err(|e| EngineError::Query(e.to_string()))?;
        if latest <= earliest {
            continue; // partição vazia
        }
        let mut off = match from {
            From::Earliest => earliest,
            From::Latest => (latest - per as i64).max(earliest),
            From::Offset(o) => o.max(earliest),
        };
        let mut got = 0usize;
        while off < latest && got < per {
            let (recs, _hw) = pc
                .fetch_records(off, 1..1_048_576, 250)
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            if recs.is_empty() {
                break;
            }
            for ro in recs {
                off = ro.offset + 1;
                msgs.push(Msg {
                    partition: p,
                    offset: ro.offset,
                    ts: ro.record.timestamp,
                    key: ro.record.key,
                    value: ro.record.value,
                    headers: ro.record.headers,
                });
                got += 1;
                if off >= latest || got >= per {
                    break;
                }
            }
        }
    }

    // Ordem cronológica; para "latest" fica com as MAIS recentes.
    msgs.sort_by(|a, b| a.ts.cmp(&b.ts).then(a.partition.cmp(&b.partition)).then(a.offset.cmp(&b.offset)));
    if matches!(from, From::Latest) && msgs.len() > limit {
        msgs.drain(0..msgs.len() - limit);
    } else {
        msgs.truncate(limit);
    }

    // Schema Registry: resolve (uma vez) todos os schema ids presentes.
    let mut schemas: HashMap<u32, Resolved> = HashMap::new();
    if let Some(reg) = registry {
        let mut ids: Vec<u32> = msgs
            .iter()
            .flat_map(|m| [m.value.as_deref().and_then(schema_id_of), m.key.as_deref().and_then(schema_id_of)])
            .flatten()
            .collect();
        ids.sort_unstable();
        ids.dedup();
        for id in ids {
            schemas.insert(id, reg.resolve(id).await);
        }
    }
    let with_schema = registry.is_some();

    let rows = msgs
        .into_iter()
        .map(|m| {
            let mut row = vec![
                Value::String(m.partition.to_string()),
                Value::String(m.offset.to_string()),
                Value::String(m.ts.to_rfc3339()),
                decode_field(&m.key, &schemas),
                decode_field(&m.value, &schemas),
                headers_to_value(&m.headers),
            ];
            if with_schema {
                let id = m.value.as_deref().and_then(schema_id_of).or_else(|| m.key.as_deref().and_then(schema_id_of));
                row.push(match id {
                    Some(i) => Value::String(format!("#{i}")),
                    None => Value::Null,
                });
            }
            row
        })
        .collect();

    let mut columns = vec![
        col("partition"),
        col("offset"),
        col("timestamp"),
        col("key"),
        col("value"),
        col("headers"),
    ];
    if with_schema {
        columns.push(col("schema"));
    }
    Ok(ResultSet { columns, rows, truncated: false, affected_rows: None })
}

/// Decodifica um campo: se for wire-format com schema resolvido, vira JSON
/// legível (Avro→JSON, JSON Schema→o próprio JSON); senão UTF-8/base64.
fn decode_field(bytes: &Option<Vec<u8>>, schemas: &HashMap<u32, Resolved>) -> Value {
    let Some(b) = bytes else { return Value::Null };
    if let Some(id) = schema_id_of(b) {
        let payload = &b[5..];
        match schemas.get(&id) {
            Some(Resolved::Avro(schema)) => {
                if let Ok(v) = apache_avro::from_avro_datum(schema, &mut &payload[..], None) {
                    if let Ok(j) = serde_json::Value::try_from(v) {
                        return Value::String(j.to_string());
                    }
                }
            }
            Some(Resolved::Json) => {
                if let Ok(s) = std::str::from_utf8(payload) {
                    return Value::String(s.to_string());
                }
            }
            _ => {}
        }
    }
    Value::String(bytes_to_string(b))
}

fn single_col(name: &str, values: Vec<String>) -> ResultSet {
    ResultSet {
        columns: vec![col(name)],
        rows: values.into_iter().map(|v| vec![Value::String(v)]).collect(),
        truncated: false,
        affected_rows: None,
    }
}

/* ------------------------------- ACLs -------------------------------- */

fn acl_columns() -> Vec<ColumnInfo> {
    ["principal", "host", "type", "resource", "pattern", "operation", "permission"]
        .iter()
        .map(|c| col(c))
        .collect()
}

fn acl_row(a: &super::kafka_admin::Acl) -> Vec<Value> {
    vec![
        Value::String(a.principal.clone()),
        Value::String(a.host.clone()),
        Value::String(a.resource_type.clone()),
        Value::String(a.resource_name.clone()),
        Value::String(a.pattern.clone()),
        Value::String(a.operation.clone()),
        Value::String(a.permission.clone()),
    ]
}

/// `acls` — lista todas as ACLs do cluster.
async fn acls_result(target: &super::kafka_admin::AdminTarget) -> Result<ResultSet, EngineError> {
    let acls = super::kafka_admin::describe_acls(target).await?;
    Ok(ResultSet {
        columns: acl_columns(),
        rows: acls.iter().map(acl_row).collect(),
        truncated: false,
        affected_rows: None,
    })
}

/// `grant …` — cria a ACL e devolve a linha criada (affected_rows = 1).
async fn grant_result(
    target: &super::kafka_admin::AdminTarget,
    spec: super::kafka_admin::AclSpec,
) -> Result<ResultSet, EngineError> {
    super::kafka_admin::create_acl(target, &spec).await?;
    // relê para mostrar a ACL efetiva.
    let acl = super::kafka_admin::Acl {
        principal: spec.principal.clone(),
        host: spec.host.clone(),
        resource_type: super::kafka_admin::res_name(spec.resource_type),
        resource_name: spec.resource_name.clone(),
        pattern: super::kafka_admin::pattern_name(spec.pattern_type),
        operation: super::kafka_admin::op_name(spec.operation),
        permission: super::kafka_admin::perm_name(spec.permission),
    };
    Ok(ResultSet {
        columns: acl_columns(),
        rows: vec![acl_row(&acl)],
        truncated: false,
        affected_rows: Some(1),
    })
}

/// `revoke …` — remove as ACLs que casam e devolve as removidas.
async fn revoke_result(
    target: &super::kafka_admin::AdminTarget,
    spec: super::kafka_admin::AclSpec,
) -> Result<ResultSet, EngineError> {
    let removed = super::kafka_admin::delete_acls(target, &spec).await?;
    let n = removed.len();
    Ok(ResultSet {
        columns: acl_columns(),
        rows: removed.iter().map(acl_row).collect(),
        truncated: false,
        affected_rows: Some(n as u64),
    })
}

/* --------------------- Consumer groups / lag ------------------------ */
/* rskafka não tem API de grupos: decodificamos o tópico interno
 * __consumer_offsets (protocolo Kafka) para obter os offsets commitados. */

/// Leitor de primitivos do protocolo Kafka (big-endian).
struct Rdr<'a> {
    b: &'a [u8],
    pos: usize,
}
impl<'a> Rdr<'a> {
    fn new(b: &'a [u8]) -> Self {
        Self { b, pos: 0 }
    }
    fn i16(&mut self) -> Option<i16> {
        let s = self.b.get(self.pos..self.pos + 2)?;
        self.pos += 2;
        Some(i16::from_be_bytes([s[0], s[1]]))
    }
    fn i32(&mut self) -> Option<i32> {
        let s = self.b.get(self.pos..self.pos + 4)?;
        self.pos += 4;
        Some(i32::from_be_bytes(s.try_into().ok()?))
    }
    fn i64(&mut self) -> Option<i64> {
        let s = self.b.get(self.pos..self.pos + 8)?;
        self.pos += 8;
        Some(i64::from_be_bytes(s.try_into().ok()?))
    }
    fn string(&mut self) -> Option<String> {
        let len = self.i16()?;
        if len < 0 {
            return Some(String::new());
        }
        let s = self.b.get(self.pos..self.pos + len as usize)?;
        self.pos += len as usize;
        Some(String::from_utf8_lossy(s).into_owned())
    }
}

enum GroupKey {
    Offset { group: String, topic: String, partition: i32 },
    Meta { group: String },
}

/// Chave do __consumer_offsets: v0/v1 = commit de offset; v2 = metadata do grupo.
fn parse_group_key(b: &[u8]) -> Option<GroupKey> {
    let mut r = Rdr::new(b);
    match r.i16()? {
        0 | 1 => Some(GroupKey::Offset {
            group: r.string()?,
            topic: r.string()?,
            partition: r.i32()?,
        }),
        2 => Some(GroupKey::Meta { group: r.string()? }),
        _ => None,
    }
}

/// Valor do commit: o offset é sempre o 1º campo depois da versão (int16).
fn parse_offset_value(b: &[u8]) -> Option<i64> {
    let mut r = Rdr::new(b);
    let _ver = r.i16()?;
    r.i64()
}

type OffsetMap = std::collections::HashMap<(String, String, i32), i64>;

/// Lê todo o __consumer_offsets e devolve os offsets commitados por
/// (grupo, tópico, partição) e o conjunto de grupos vistos.
async fn read_group_offsets(
    client: &Client,
) -> Result<(OffsetMap, std::collections::BTreeSet<String>), EngineError> {
    let mut offsets: OffsetMap = std::collections::HashMap::new();
    let mut groups = std::collections::BTreeSet::new();
    let mut budget = 200_000usize; // teto de registros lidos
    // __consumer_offsets é interno e some do list_topics — sondamos as partições
    // (p=0,1,2…) até dar erro (partição inexistente = fim).
    let mut p = 0i32;
    while p < 512 {
        let pc = match client
            .partition_client("__consumer_offsets".to_string(), p, UnknownTopicHandling::Error)
            .await
        {
            Ok(pc) => pc,
            Err(_) => break, // partição não existe → acabaram (ou tópico ausente)
        };
        p += 1;
        let earliest = pc.get_offset(OffsetAt::Earliest).await.map_err(|e| EngineError::Query(e.to_string()))?;
        let latest = pc.get_offset(OffsetAt::Latest).await.map_err(|e| EngineError::Query(e.to_string()))?;
        let mut off = earliest;
        while off < latest && budget > 0 {
            let (recs, _hw) = pc
                .fetch_records(off, 1..1_048_576, 250)
                .await
                .map_err(|e| EngineError::Query(e.to_string()))?;
            if recs.is_empty() {
                break;
            }
            for ro in recs {
                off = ro.offset + 1;
                budget = budget.saturating_sub(1);
                if let Some(key) = ro.record.key.as_deref().and_then(parse_group_key) {
                    match key {
                        GroupKey::Offset { group, topic, partition } => {
                            groups.insert(group.clone());
                            match ro.record.value.as_deref() {
                                // compactação: o último valor vence.
                                Some(v) => {
                                    if let Some(o) = parse_offset_value(v) {
                                        offsets.insert((group, topic, partition), o);
                                    }
                                }
                                None => {
                                    offsets.remove(&(group, topic, partition)); // tombstone
                                }
                            }
                        }
                        GroupKey::Meta { group } => {
                            groups.insert(group);
                        }
                    }
                }
                if budget == 0 {
                    break;
                }
            }
        }
    }
    Ok((offsets, groups))
}

async fn consumer_groups(client: &Client) -> Result<ResultSet, EngineError> {
    let (offsets, groups) = read_group_offsets(client).await?;
    // Por grupo: quantos tópicos e quantas partições commitadas.
    use std::collections::{BTreeMap, BTreeSet};
    let mut per: BTreeMap<String, (BTreeSet<String>, usize)> = BTreeMap::new();
    for g in &groups {
        per.entry(g.clone()).or_default();
    }
    for ((g, t, _p), _o) in &offsets {
        let e = per.entry(g.clone()).or_default();
        e.0.insert(t.clone());
        e.1 += 1;
    }
    let rows = per
        .into_iter()
        .map(|(g, (topics, parts))| {
            vec![
                Value::String(g),
                Value::String(topics.len().to_string()),
                Value::String(parts.to_string()),
            ]
        })
        .collect();
    Ok(ResultSet {
        columns: vec![col("consumer group"), col("topics"), col("partitions")],
        rows,
        truncated: false,
        affected_rows: None,
    })
}

async fn group_lag(client: &Client, group: &str) -> Result<ResultSet, EngineError> {
    let (offsets, _groups) = read_group_offsets(client).await?;
    // (tópico, partição) → offset commitado, só do grupo pedido.
    let mut entries: Vec<((String, i32), i64)> = offsets
        .into_iter()
        .filter(|((g, _, _), _)| g == group)
        .map(|((_, t, p), o)| ((t, p), o))
        .collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));

    let mut rows: Vec<Vec<Value>> = Vec::new();
    for ((topic, partition), committed) in entries {
        // Log-end (high watermark) da partição → lag.
        let end = match client
            .partition_client(topic.clone(), partition, UnknownTopicHandling::Error)
            .await
        {
            Ok(pc) => pc.get_offset(OffsetAt::Latest).await.unwrap_or(-1),
            Err(_) => -1,
        };
        let lag = if end >= 0 { (end - committed).max(0) } else { -1 };
        rows.push(vec![
            Value::String(topic),
            Value::String(partition.to_string()),
            Value::String(committed.to_string()),
            Value::String(end.to_string()),
            Value::String(lag.to_string()),
        ]);
    }
    Ok(ResultSet {
        columns: vec![col("topic"), col("partition"), col("committed"), col("log_end"), col("lag")],
        rows,
        truncated: false,
        affected_rows: None,
    })
}

/// Log-end (high watermark) de cada (tópico, partição), buscado uma vez (cache).
async fn log_ends(
    client: &Client,
    keys: &std::collections::BTreeSet<(String, i32)>,
) -> std::collections::HashMap<(String, i32), i64> {
    let mut m = std::collections::HashMap::new();
    for (t, p) in keys {
        let end = match client
            .partition_client(t.clone(), *p, UnknownTopicHandling::Error)
            .await
        {
            Ok(pc) => pc.get_offset(OffsetAt::Latest).await.unwrap_or(-1),
            Err(_) => -1,
        };
        m.insert((t.clone(), *p), end);
    }
    m
}

/// `lag` (sem grupo) — lag total por consumer group (resumo do cluster).
async fn lag_all(client: &Client) -> Result<ResultSet, EngineError> {
    use std::collections::{BTreeMap, BTreeSet};
    let (offsets, groups) = read_group_offsets(client).await?;
    let keys: BTreeSet<(String, i32)> = offsets.keys().map(|(_, t, p)| (t.clone(), *p)).collect();
    let ends = log_ends(client, &keys).await;

    // grupo → (tópicos distintos, partições, lag total)
    let mut per: BTreeMap<String, (BTreeSet<String>, usize, i64)> = BTreeMap::new();
    for g in &groups {
        per.entry(g.clone()).or_default();
    }
    for ((g, t, p), committed) in &offsets {
        let e = per.entry(g.clone()).or_default();
        e.0.insert(t.clone());
        e.1 += 1;
        if let Some(&end) = ends.get(&(t.clone(), *p)) {
            if end >= 0 {
                e.2 += (end - committed).max(0);
            }
        }
    }
    let rows = per
        .into_iter()
        .map(|(g, (topics, parts, lag))| {
            vec![
                Value::String(g),
                Value::String(topics.len().to_string()),
                Value::String(parts.to_string()),
                Value::String(lag.to_string()),
                Value::String(if lag > 0 { "lagging".into() } else { "up to date".into() }),
            ]
        })
        .collect();
    Ok(ResultSet {
        columns: vec![col("consumer group"), col("topics"), col("partitions"), col("lag_total"), col("status")],
        rows,
        truncated: false,
        affected_rows: None,
    })
}

fn kpi(metrica: &str, valor: impl ToString) -> Vec<Value> {
    vec![Value::String(metrica.to_string()), Value::String(valor.to_string())]
}

/// `cluster`/`overview` — KPIs do cluster (Visão geral do monitor).
async fn cluster_result(
    client: &Client,
    admin: &super::kafka_admin::AdminTarget,
) -> Result<ResultSet, EngineError> {
    use std::collections::BTreeSet;
    let meta = super::kafka_admin::cluster_metadata(admin).await?;
    let (offsets, groups) = read_group_offsets(client).await?;
    let keys: BTreeSet<(String, i32)> = offsets.keys().map(|(_, t, p)| (t.clone(), *p)).collect();
    let ends = log_ends(client, &keys).await;
    let mut total_lag: i64 = 0;
    for ((_, t, p), committed) in &offsets {
        if let Some(&end) = ends.get(&(t.clone(), *p)) {
            if end >= 0 {
                total_lag += (end - committed).max(0);
            }
        }
    }
    let user_topics = meta.user_topics().count();
    let user_parts: usize = meta.user_topics().map(|t| t.partitions.len()).sum();
    let rows = vec![
        kpi("Brokers", meta.brokers.len()),
        kpi("Controller", format!("broker {}", meta.controller_id)),
        kpi("Topics", user_topics),
        kpi("Partitions", user_parts),
        kpi("Under-replicated", meta.under_replicated()),
        kpi("Consumer groups", groups.len()),
        kpi("Total lag", total_lag),
    ];
    Ok(ResultSet {
        columns: vec![col("metric"), col("value")],
        rows,
        truncated: false,
        affected_rows: None,
    })
}

/// `brokers` — lista os brokers do cluster (com o controller marcado).
async fn brokers_result(
    admin: &super::kafka_admin::AdminTarget,
) -> Result<ResultSet, EngineError> {
    let meta = super::kafka_admin::cluster_metadata(admin).await?;
    let rows = meta
        .brokers
        .iter()
        .map(|b| {
            vec![
                Value::String(b.node_id.to_string()),
                Value::String(b.host.clone()),
                Value::String(b.port.to_string()),
                Value::String(if b.rack.is_empty() { "—".into() } else { b.rack.clone() }),
                Value::String(if b.node_id == meta.controller_id { "controller".into() } else { String::new() }),
            ]
        })
        .collect();
    Ok(ResultSet {
        columns: vec![col("id"), col("host"), col("port"), col("rack"), col("role")],
        rows,
        truncated: false,
        affected_rows: None,
    })
}

fn col(name: &str) -> ColumnInfo {
    ColumnInfo { name: name.to_string(), type_name: String::new() }
}

/// Bytes → texto: UTF-8 quando válido, senão base64 (prefixado).
fn bytes_to_string(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => format!("base64:{}", base64::engine::general_purpose::STANDARD.encode(bytes)),
    }
}

fn headers_to_value(headers: &std::collections::BTreeMap<String, Vec<u8>>) -> Value {
    if headers.is_empty() {
        return Value::Null;
    }
    let obj: serde_json::Map<String, Value> = headers
        .iter()
        .map(|(k, v)| (k.clone(), Value::String(bytes_to_string(v))))
        .collect();
    Value::String(Value::Object(obj).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::types::{DriverKind, TlsMode};

    fn ok(t: &str) -> KafkaCmd {
        parse_command(t).unwrap_or_else(|e| panic!("`{t}` deveria interpretar: {e:?}"))
    }
    fn fail(t: &str) -> String {
        match parse_command(t) {
            Err(e) => format!("{e:?}"),
            Ok(_) => panic!("`{t}` deveria falhar"),
        }
    }
    fn profile(host: &str, port: u16) -> ConnectionProfile {
        ConnectionProfile {
            driver: DriverKind::Kafka,
            host: host.into(),
            port,
            user: String::new(),
            password: String::new(),
            database: None,
            tls: TlsMode::Disable,
            ssh: None,
            options: Default::default(),
            read_only: false,
        }
    }

    // ---- comandos simples ----
    #[test]
    fn comandos_de_listagem() {
        assert!(matches!(ok("topics"), KafkaCmd::Topics));
        assert!(matches!(ok("SHOW TOPICS"), KafkaCmd::Topics));
        assert!(matches!(ok("schemas"), KafkaCmd::Schemas));
        assert!(matches!(ok("subjects"), KafkaCmd::Schemas));
        assert!(matches!(ok("groups"), KafkaCmd::Groups));
        assert!(matches!(ok("consumer-groups"), KafkaCmd::Groups));
        assert!(matches!(ok("cluster"), KafkaCmd::Cluster));
        assert!(matches!(ok("overview"), KafkaCmd::Cluster));
        assert!(matches!(ok("brokers"), KafkaCmd::Brokers));
        assert!(matches!(ok("acls"), KafkaCmd::Acls));
        assert!(matches!(ok("show acls"), KafkaCmd::Acls));
    }
    #[test]
    fn ponto_e_virgula_e_espacos_sao_ignorados() {
        assert!(matches!(ok("  topics ;  "), KafkaCmd::Topics));
    }

    // ---- lag ----
    #[test]
    fn lag_sem_grupo_resume_todos() {
        assert!(matches!(ok("lag"), KafkaCmd::LagAll));
    }
    #[test]
    fn lag_com_grupo() {
        assert!(matches!(ok("lag meu-grupo"), KafkaCmd::Lag { group } if group == "meu-grupo"));
    }
    #[test]
    fn lag_tira_aspas_do_grupo() {
        assert!(matches!(ok("lag 'g1'"), KafkaCmd::Lag { group } if group == "g1"));
        assert!(matches!(ok("lag \"\""), KafkaCmd::LagAll));
    }

    // ---- consume ----
    #[test]
    fn consume_padrao_ultimas_200() {
        match ok("consume pedidos") {
            KafkaCmd::Consume { topic, from, limit } => {
                assert_eq!(topic, "pedidos");
                assert!(matches!(from, From::Latest));
                assert_eq!(limit, 200);
            }
            _ => panic!(),
        }
    }
    #[test]
    fn consume_from_earliest_e_limit() {
        match ok("consume t from earliest limit 50") {
            KafkaCmd::Consume { from, limit, .. } => {
                assert!(matches!(from, From::Earliest));
                assert_eq!(limit, 50);
            }
            _ => panic!(),
        }
    }
    #[test]
    fn consume_apelidos_begin_e_end() {
        assert!(matches!(ok("consume t from begin"), KafkaCmd::Consume { from: From::Earliest, .. }));
        assert!(matches!(ok("consume t from end"), KafkaCmd::Consume { from: From::Latest, .. }));
    }
    #[test]
    fn consume_por_offset() {
        assert!(matches!(ok("consume t offset 42"), KafkaCmd::Consume { from: From::Offset(42), .. }));
    }
    #[test]
    fn consume_limit_e_limitado_entre_1_e_100000() {
        assert!(matches!(ok("consume t limit 0"), KafkaCmd::Consume { limit: 1, .. }));
        assert!(matches!(ok("consume t limit 999999999"), KafkaCmd::Consume { limit: 100_000, .. }));
    }
    #[test]
    fn consume_ignora_palavras_desconhecidas_e_valores_invalidos() {
        match ok("consume t xpto limit abc") {
            KafkaCmd::Consume { limit, .. } => assert_eq!(limit, 200),
            _ => panic!(),
        }
    }
    #[test]
    fn consume_tira_aspas_do_topico() {
        assert!(matches!(ok("consume \"meu.topico\""), KafkaCmd::Consume { topic, .. } if topic == "meu.topico"));
    }
    #[test]
    fn consume_sem_topico_e_erro_de_uso() {
        assert!(fail("consume").contains("usage: consume"));
        assert!(fail("consume ''").contains("usage: consume"));
    }

    // ---- produce ----
    #[test]
    fn produce_so_valor() {
        match ok("produce t olá mundo") {
            KafkaCmd::Produce { topic, key, value } => {
                assert_eq!(topic, "t");
                assert!(key.is_none());
                assert_eq!(value, "olá mundo");
            }
            _ => panic!(),
        }
    }
    #[test]
    fn produce_com_value_explicito() {
        assert!(matches!(ok("produce t value {\"a\":1}"), KafkaCmd::Produce { key: None, value, .. } if value == "{\"a\":1}"));
    }
    #[test]
    fn produce_com_chave_e_valor() {
        match ok("produce t key k1 value corpo da mensagem") {
            KafkaCmd::Produce { key, value, .. } => {
                assert_eq!(key.as_deref(), Some("k1"));
                assert_eq!(value, "corpo da mensagem");
            }
            _ => panic!(),
        }
    }
    #[test]
    fn produce_com_chave_sem_a_palavra_value() {
        assert!(matches!(ok("produce t key k1 corpo"), KafkaCmd::Produce { key: Some(k), value, .. } if k == "k1" && value == "corpo"));
    }
    #[test]
    fn produce_sem_topico_ou_mensagem() {
        assert!(fail("produce").contains("usage: produce"));
        assert!(fail("produce t").contains("empty message"));
        assert!(fail("produce t key k").contains("empty message"));
    }

    // ---- inválido ----
    #[test]
    fn comando_desconhecido_lista_os_validos() {
        let e = fail("select 1");
        assert!(e.contains("invalid Kafka command"));
        assert!(e.contains("consume <topic>"));
    }
    #[test]
    fn vazio_e_invalido() {
        assert!(fail("").contains("invalid Kafka command"));
    }

    // ---- schema id (wire format) ----
    #[test]
    fn schema_id_do_wire_format() {
        assert_eq!(schema_id_of(&[0, 0, 0, 0, 7, 1, 2]), Some(7));
        assert_eq!(schema_id_of(&[0, 0, 0, 1, 0]), Some(256));
    }
    #[test]
    fn sem_magic_byte_ou_curto_demais() {
        assert_eq!(schema_id_of(&[1, 0, 0, 0, 7]), None);
        assert_eq!(schema_id_of(&[0, 0, 0, 0]), None);
        assert_eq!(schema_id_of(&[]), None);
    }

    // ---- brokers ----
    #[test]
    fn host_simples_vira_host_porta() {
        assert_eq!(brokers_of(&profile("kafka.local", 9092)), vec!["kafka.local:9092"]);
    }
    #[test]
    fn lista_de_brokers_pronta() {
        assert_eq!(brokers_of(&profile("a:9092, b:9093 ,", 1)), vec!["a:9092", "b:9093"]);
    }
    #[test]
    fn host_com_porta_embutida_nao_recebe_outra() {
        assert_eq!(brokers_of(&profile("a:19092", 9092)), vec!["a:19092"]);
    }

    // ---- bytes e cabeçalhos ----
    #[test]
    fn utf8_valido_vira_texto() {
        assert_eq!(bytes_to_string("olá".as_bytes()), "olá");
    }
    #[test]
    fn binario_vira_base64_prefixado() {
        assert_eq!(bytes_to_string(&[0xff, 0xfe]), "base64://4=");
    }
    #[test]
    fn campo_nulo_e_nulo() {
        assert_eq!(decode_field(&None, &HashMap::new()), Value::Null);
    }
    #[test]
    fn campo_sem_schema_resolvido_vira_texto() {
        assert_eq!(decode_field(&Some(b"abc".to_vec()), &HashMap::new()), Value::String("abc".into()));
        // wire format com id desconhecido cai no texto do conteúdo todo
        let v = decode_field(&Some(vec![0, 0, 0, 0, 9, b'x']), &HashMap::new());
        assert!(matches!(v, Value::String(_)));
    }
    #[test]
    fn campo_json_schema_devolve_o_payload() {
        let mut m = HashMap::new();
        m.insert(3u32, Resolved::Json);
        let mut bytes = vec![0, 0, 0, 0, 3];
        bytes.extend_from_slice(br#"{"a":1}"#);
        assert_eq!(decode_field(&Some(bytes), &m), Value::String(r#"{"a":1}"#.into()));
    }
    #[test]
    fn cabecalhos_vazios_sao_nulos() {
        assert_eq!(headers_to_value(&std::collections::BTreeMap::new()), Value::Null);
    }
    #[test]
    fn cabecalhos_viram_json() {
        let mut h = std::collections::BTreeMap::new();
        h.insert("trace".to_string(), b"abc".to_vec());
        assert_eq!(headers_to_value(&h), Value::String(r#"{"trace":"abc"}"#.into()));
    }

    // ---- __consumer_offsets ----
    fn s16(s: &str) -> Vec<u8> {
        let mut v = (s.len() as i16).to_be_bytes().to_vec();
        v.extend_from_slice(s.as_bytes());
        v
    }
    #[test]
    fn chave_de_commit_v1() {
        let mut b = 1i16.to_be_bytes().to_vec();
        b.extend(s16("grupo"));
        b.extend(s16("topico"));
        b.extend(3i32.to_be_bytes());
        match parse_group_key(&b) {
            Some(GroupKey::Offset { group, topic, partition }) => {
                assert_eq!((group.as_str(), topic.as_str(), partition), ("grupo", "topico", 3));
            }
            _ => panic!(),
        }
    }
    #[test]
    fn chave_de_metadata_v2() {
        let mut b = 2i16.to_be_bytes().to_vec();
        b.extend(s16("grupo"));
        assert!(matches!(parse_group_key(&b), Some(GroupKey::Meta { group }) if group == "grupo"));
    }
    #[test]
    fn chave_com_versao_desconhecida_ou_truncada() {
        assert!(parse_group_key(&9i16.to_be_bytes()).is_none());
        assert!(parse_group_key(&[0]).is_none());
        let mut b = 1i16.to_be_bytes().to_vec();
        b.extend(s16("g"));
        assert!(parse_group_key(&b).is_none()); // faltam tópico e partição
    }
    #[test]
    fn valor_do_commit_traz_o_offset() {
        let mut b = 1i16.to_be_bytes().to_vec();
        b.extend(12345i64.to_be_bytes());
        assert_eq!(parse_offset_value(&b), Some(12345));
        assert_eq!(parse_offset_value(&[0, 1, 2]), None);
    }
    #[test]
    fn leitor_de_string_com_tamanho_negativo_e_vazio() {
        let b = (-1i16).to_be_bytes();
        assert_eq!(Rdr::new(&b).string(), Some(String::new()));
    }
    #[test]
    fn leitor_nao_passa_do_fim() {
        let mut r = Rdr::new(&[0, 5, b'a']);
        assert_eq!(r.string(), None);
    }

    // ---- tabelas ----
    #[test]
    fn coluna_unica() {
        let rs = single_col("topic", vec!["a".into(), "b".into()]);
        assert_eq!(rs.columns[0].name, "topic");
        assert_eq!(rs.rows.len(), 2);
    }
    #[test]
    fn colunas_de_acl() {
        let names: Vec<_> = acl_columns().into_iter().map(|c| c.name).collect();
        assert_eq!(names, vec!["principal", "host", "type", "resource", "pattern", "operation", "permission"]);
    }
    #[test]
    fn linha_de_kpi() {
        assert_eq!(kpi("brokers", 3), vec![Value::String("brokers".into()), Value::String("3".into())]);
    }
}
