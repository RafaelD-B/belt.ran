//! Engine DynamoDB (AWS): a "conexão" é o serviço DynamoDB de uma região, não
//! um socket de banco. Autenticação por **AWS SigV4** (feita à mão, com
//! sha2/hmac) sobre HTTPS. A "query" é uma DSL de shell + **PartiQL**:
//!   tables                      → ListTables
//!   describe <tabela>           → DescribeTable (chaves + índices)
//!   scan <tabela> [limit N]     → Scan (itens)
//!   SELECT/INSERT/UPDATE/DELETE → PartiQL (ExecuteStatement)
//!
//! Credenciais: Access Key ID (usuário) + Secret Access Key (senha/Keychain);
//! região, endpoint (DynamoDB Local) e session token vêm das options.

use std::sync::Arc;

use async_trait::async_trait;
use hmac::{Hmac, Mac};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use tokio::sync::Notify;

use super::driver::{CancelHandle, DbSession};
use super::types::{ColumnInfo, ConnectionProfile, EngineError, QueryOutcome, ResultSet};

type HmacSha256 = Hmac<Sha256>;

fn conn_err(s: impl std::fmt::Display) -> EngineError {
    EngineError::Connect(s.to_string())
}
fn query_err(s: impl std::fmt::Display) -> EngineError {
    EngineError::Query(s.to_string())
}

pub struct DynamoSession {
    http: reqwest::Client,
    access_key: String,
    secret_key: String,
    session_token: Option<String>,
    region: String,
    /// Endpoint completo (https://dynamodb.<region>.amazonaws.com ou local).
    endpoint: String,
    /// Host para o header/assinatura (sem esquema).
    host: String,
    raw: Vec<String>,
    closed: bool,
    /// Sinaliza o cancelamento do request in-flight (abortado out-of-band).
    notify: Arc<Notify>,
}

impl DynamoSession {
    pub async fn connect(profile: &ConnectionProfile) -> Result<Self, EngineError> {
        let opt = |k: &str| profile.options.get(k).map(|s| s.trim().to_string()).unwrap_or_default();
        let access_key = profile.user.trim().to_string();
        let secret_key = profile.password.clone();
        if access_key.is_empty() || secret_key.is_empty() {
            return Err(conn_err("DynamoDB: enter the Access Key ID (user) and the Secret Access Key (password)"));
        }
        let region = {
            let r = opt("region");
            if r.is_empty() { "us-east-1".to_string() } else { r }
        };
        let endpoint = {
            let e = opt("endpoint");
            if e.is_empty() {
                format!("https://dynamodb.{region}.amazonaws.com")
            } else {
                e.trim_end_matches('/').to_string()
            }
        };
        let host = endpoint
            .split("://")
            .nth(1)
            .unwrap_or(&endpoint)
            .to_string();
        let session_token = {
            let t = opt("sessionToken");
            if t.is_empty() { None } else { Some(t) }
        };

        let mut s = Self {
            http: reqwest::Client::new(),
            access_key,
            secret_key,
            session_token,
            region,
            endpoint,
            host,
            raw: Vec::new(),
            closed: false,
            notify: Arc::new(Notify::new()),
        };
        // Valida credenciais/endpoint com um ListTables leve.
        s.call("ListTables", json!({ "Limit": 1 })).await.map_err(|e| conn_err(e.to_string()))?;
        s.raw.clear();
        Ok(s)
    }

    /// Uma chamada à API DynamoDB (JSON 1.0), assinada com SigV4.
    async fn call(&mut self, target: &str, body: Value) -> Result<Value, EngineError> {
        let body_str = serde_json::to_string(&body).unwrap();
        self.raw.push(format!("→ {target} {body_str}"));
        let amz_target = format!("DynamoDB_20120810.{target}");
        let (auth, amz_date) = self.sign(&amz_target, &body_str)?;

        let mut req = self
            .http
            .post(&self.endpoint)
            .header("content-type", "application/x-amz-json-1.0")
            .header("x-amz-target", &amz_target)
            .header("x-amz-date", &amz_date)
            .header("authorization", auth)
            .body(body_str);
        if let Some(tok) = &self.session_token {
            req = req.header("x-amz-security-token", tok);
        }
        // Corre o request contra o sinal de cancelamento. Se o cancelamento vencer,
        // o future do request é descartado — o reqwest aborta a chamada e derruba a
        // conexão (DynamoDB não tem "kill" server-side; este é o cancelamento real
        // possível: parar de esperar e soltar o socket). `enable()` registra o
        // waiter antes do select, fechando a corrida com um notify concorrente.
        let notified = self.notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        let (status, text) = tokio::select! {
            r = async {
                let resp = req.send().await.map_err(conn_err)?;
                let status = resp.status();
                let text = resp.text().await.map_err(conn_err)?;
                Ok::<_, EngineError>((status, text))
            } => r?,
            _ = &mut notified => return Err(query_err("query cancelled")),
        };
        let val: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        if !status.is_success() {
            let msg = val
                .get("message")
                .or_else(|| val.get("Message"))
                .and_then(|m| m.as_str())
                .unwrap_or(&text);
            let kind = val.get("__type").and_then(|t| t.as_str()).unwrap_or("");
            return Err(query_err(format!("DynamoDB {status}: {kind} {msg}")));
        }
        self.raw.push(format!("← {status}"));
        Ok(val)
    }

    /// Assinatura AWS SigV4 → (header Authorization, x-amz-date). Assina host,
    /// content-type, x-amz-date, x-amz-target e (se houver) o security token.
    fn sign(&self, amz_target: &str, body: &str) -> Result<(String, String), EngineError> {
        let now = chrono::Utc::now();
        let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
        let date_stamp = now.format("%Y%m%d").to_string();
        let service = "dynamodb";

        let payload_hash = hex(&sha256(body.as_bytes()));

        // Cabeçalhos canônicos (ordenados por nome minúsculo).
        let mut headers: Vec<(String, String)> = vec![
            ("content-type".into(), "application/x-amz-json-1.0".into()),
            ("host".into(), self.host.clone()),
            ("x-amz-date".into(), amz_date.clone()),
            ("x-amz-target".into(), amz_target.to_string()),
        ];
        if let Some(tok) = &self.session_token {
            headers.push(("x-amz-security-token".into(), tok.clone()));
        }
        headers.sort_by(|a, b| a.0.cmp(&b.0));
        let canonical_headers: String =
            headers.iter().map(|(k, v)| format!("{k}:{v}\n")).collect();
        let signed_headers: String =
            headers.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>().join(";");

        let canonical_request = format!(
            "POST\n/\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
        );
        let scope = format!("{date_stamp}/{}/{service}/aws4_request", self.region);
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
            hex(&sha256(canonical_request.as_bytes()))
        );

        // Chave de assinatura derivada (cadeia de HMAC).
        let k_date = hmac(format!("AWS4{}", self.secret_key).as_bytes(), date_stamp.as_bytes());
        let k_region = hmac(&k_date, self.region.as_bytes());
        let k_service = hmac(&k_region, service.as_bytes());
        let k_signing = hmac(&k_service, b"aws4_request");
        let signature = hex(&hmac(&k_signing, string_to_sign.as_bytes()));

        let auth = format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed_headers}, Signature={signature}",
            self.access_key
        );
        Ok((auth, amz_date))
    }
}

fn sha256(data: &[u8]) -> Vec<u8> {
    let mut h = Sha256::new();
    h.update(data);
    h.finalize().to_vec()
}
fn hmac(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut m = <HmacSha256 as Mac>::new_from_slice(key).expect("HMAC aceita qualquer tamanho de chave");
    m.update(data);
    m.finalize().into_bytes().to_vec()
}
fn hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

/* --------------------- unmarshal de itens ---------------------------- */

/// Converte um attribute-value do DynamoDB ({"S":…},{"N":…},{"M":…}) em JSON.
fn unmarshal(av: &Value) -> Value {
    let Some(obj) = av.as_object() else { return av.clone() };
    let Some((t, v)) = obj.iter().next() else { return Value::Null };
    match t.as_str() {
        "S" => v.clone(),
        "N" => v.as_str().and_then(|s| serde_json::from_str(s).ok()).unwrap_or_else(|| v.clone()),
        "BOOL" => v.clone(),
        "NULL" => Value::Null,
        "M" => {
            let m = v.as_object().cloned().unwrap_or_default();
            Value::Object(m.iter().map(|(k, x)| (k.clone(), unmarshal(x))).collect())
        }
        "L" => Value::Array(v.as_array().map(|a| a.iter().map(unmarshal).collect()).unwrap_or_default()),
        "SS" | "NS" | "BS" => v.clone(),
        "B" => Value::String("[binary]".into()),
        _ => av.clone(),
    }
}

fn cell(v: &Value) -> Value {
    match v {
        Value::String(_) | Value::Number(_) | Value::Bool(_) | Value::Null => v.clone(),
        _ => Value::String(v.to_string()), // objetos/arrays viram JSON
    }
}

/// Itens do DynamoDB → grade: colunas = união das chaves de topo (ordem estável).
fn items_result(items: &[Value]) -> ResultSet {
    let unmarshalled: Vec<Map<String, Value>> = items
        .iter()
        .map(|it| {
            it.as_object()
                .map(|o| o.iter().map(|(k, v)| (k.clone(), unmarshal(v))).collect())
                .unwrap_or_default()
        })
        .collect();

    let mut columns: Vec<String> = Vec::new();
    for item in &unmarshalled {
        for k in item.keys() {
            if !columns.contains(k) {
                columns.push(k.clone());
            }
        }
    }
    let rows = unmarshalled
        .iter()
        .map(|item| columns.iter().map(|c| item.get(c).map(cell).unwrap_or(Value::Null)).collect())
        .collect();
    ResultSet {
        columns: columns.into_iter().map(|c| ColumnInfo { name: c, type_name: String::new() }).collect(),
        rows,
        truncated: false,
        affected_rows: None,
    }
}

fn one_col(name: &str, values: Vec<Value>) -> ResultSet {
    ResultSet {
        columns: vec![ColumnInfo { name: name.into(), type_name: String::new() }],
        rows: values.into_iter().map(|v| vec![v]).collect(),
        truncated: false,
        affected_rows: None,
    }
}

impl DynamoSession {
    async fn run(&mut self, sql: &str) -> Result<ResultSet, EngineError> {
        let t = sql.trim().trim_end_matches(';').trim();
        let lower = t.to_lowercase();
        let (head, rest) = t.split_once(char::is_whitespace).unwrap_or((t, ""));
        match head.to_lowercase().as_str() {
            "" => Err(query_err("empty command")),
            "tables" => {
                let r = self.call("ListTables", json!({})).await?;
                let names = r
                    .get("TableNames")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().cloned().collect())
                    .unwrap_or_default();
                Ok(one_col("table", names))
            }
            "describe" => {
                let name = rest.trim();
                if name.is_empty() {
                    return Err(query_err("usage: describe <table>"));
                }
                let r = self.call("DescribeTable", json!({ "TableName": name })).await?;
                let table = r.get("Table").cloned().unwrap_or(Value::Null);
                let mut rows = Vec::new();
                if let Some(keys) = table.get("KeySchema").and_then(|k| k.as_array()) {
                    for k in keys {
                        rows.push(vec![
                            Value::String(k.get("AttributeName").and_then(|a| a.as_str()).unwrap_or("").into()),
                            Value::String(k.get("KeyType").and_then(|a| a.as_str()).unwrap_or("").into()),
                        ]);
                    }
                }
                Ok(ResultSet {
                    columns: vec![
                        ColumnInfo { name: "atributo".into(), type_name: String::new() },
                        ColumnInfo { name: "papel".into(), type_name: String::new() },
                    ],
                    rows,
                    truncated: false,
                    affected_rows: None,
                })
            }
            "scan" => {
                let mut parts = rest.split_whitespace();
                let name = parts.next().ok_or_else(|| query_err("usage: scan <table> [limit N]"))?;
                let mut body = json!({ "TableName": name });
                // scan <t> limit N
                let toks: Vec<&str> = rest.split_whitespace().collect();
                if let Some(pos) = toks.iter().position(|w| w.eq_ignore_ascii_case("limit")) {
                    if let Some(n) = toks.get(pos + 1).and_then(|s| s.parse::<i64>().ok()) {
                        body["Limit"] = json!(n);
                    }
                }
                let r = self.call("Scan", body).await?;
                let items = r.get("Items").and_then(|i| i.as_array()).cloned().unwrap_or_default();
                Ok(items_result(&items))
            }
            _ if lower.starts_with("select")
                || lower.starts_with("insert")
                || lower.starts_with("update")
                || lower.starts_with("delete") =>
            {
                // PartiQL.
                let r = self.call("ExecuteStatement", json!({ "Statement": t })).await?;
                let items = r.get("Items").and_then(|i| i.as_array()).cloned().unwrap_or_default();
                if items.is_empty() {
                    Ok(one_col("result", vec![Value::String("OK (0 items)".into())]))
                } else {
                    Ok(items_result(&items))
                }
            }
            _ => Err(query_err(
                "invalid command. Use: tables · describe <table> · scan <table> [limit N] · or PartiQL (SELECT/INSERT/UPDATE/DELETE)",
            )),
        }
    }
}

#[async_trait]
impl DbSession for DynamoSession {
    async fn execute(&mut self, sql: &str, _max_rows: usize) -> Result<QueryOutcome, EngineError> {
        let start = std::time::Instant::now();
        self.raw.clear();
        let rs = self.run(sql).await?;
        Ok(QueryOutcome {
            result_sets: vec![rs],
            elapsed_ms: start.elapsed().as_millis() as u64,
            messages: std::mem::take(&mut self.raw),
            reconnected: false,
        })
    }

    async fn ping(&mut self) -> Result<(), EngineError> {
        self.call("ListTables", json!({ "Limit": 1 })).await.map(|_| ()).map_err(|e| {
            self.closed = true;
            e
        })
    }

    fn is_closed(&self) -> bool {
        self.closed
    }

    fn cancel_handle(&self) -> Box<dyn CancelHandle> {
        cancel_for(self.notify.clone())
    }
}

/// Cancelamento do request in-flight: acorda o waiter em `call()`, que descarta o
/// future do request (reqwest aborta a chamada e fecha a conexão). Se nenhuma
/// chamada estiver em voo, `notify_waiters()` é um no-op — não afeta a próxima.
pub(crate) fn cancel_for(notify: Arc<Notify>) -> Box<dyn CancelHandle> {
    Box::new(DynamoCancel { notify })
}

struct DynamoCancel {
    notify: Arc<Notify>,
}

#[async_trait]
impl CancelHandle for DynamoCancel {
    async fn cancel(&self) -> Result<(), EngineError> {
        self.notify.notify_waiters();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unmarshal_tipos() {
        assert_eq!(unmarshal(&json!({"S": "oi"})), json!("oi"));
        assert_eq!(unmarshal(&json!({"N": "42"})), json!(42));
        assert_eq!(unmarshal(&json!({"BOOL": true})), json!(true));
        assert_eq!(unmarshal(&json!({"NULL": true})), Value::Null);
        assert_eq!(unmarshal(&json!({"M": {"a": {"S": "b"}}})), json!({"a": "b"}));
        assert_eq!(unmarshal(&json!({"L": [{"N": "1"}, {"S": "x"}]})), json!([1, "x"]));
    }

    #[test]
    fn items_result_uniao_de_colunas() {
        let items = vec![
            json!({"id": {"N": "1"}, "nome": {"S": "a"}}),
            json!({"id": {"N": "2"}, "ativo": {"BOOL": true}}),
        ];
        let rs = items_result(&items);
        let cols: Vec<&str> = rs.columns.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(cols, vec!["id", "nome", "ativo"]);
        assert_eq!(rs.rows[1][2], json!(true)); // ativo do 2º item
        assert_eq!(rs.rows[0][2], Value::Null); // 1º item não tem ativo
    }

    #[test]
    fn hex_e_sha() {
        // SHA-256 de "" conhecido.
        assert_eq!(hex(&sha256(b"")), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    }
}
