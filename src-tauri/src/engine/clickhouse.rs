use std::sync::{Arc, Mutex};
use std::time::Instant;

use async_trait::async_trait;
use futures::StreamExt;
use serde_json::Value;
use tokio::sync::mpsc;

use super::driver::{CancelHandle, DbSession};
use super::types::{
    ColumnInfo, ConnectionProfile, EngineError, QueryOutcome, ResultSet, StreamPage, TlsMode,
};

fn ch_base_url(profile: &ConnectionProfile) -> String {
    let scheme = if profile.tls == TlsMode::Disable { "http" } else { "https" };
    let port = if profile.port == 0 { 8123 } else { profile.port };
    format!("{scheme}://{}:{}/", profile.host, port)
}

fn ch_http(profile: &ConnectionProfile) -> Result<reqwest::Client, EngineError> {
    reqwest::Client::builder()
        .danger_accept_invalid_certs(profile.tls == TlsMode::Require)
        .build()
        .map_err(|e| EngineError::Connect(e.to_string()))
}

/// Handle de cancelamento de um stream (KILL QUERY do query_id via HTTP).
pub(crate) fn stream_cancel(profile: ConnectionProfile, query_id: String) -> Box<dyn CancelHandle> {
    Box::new(ChStreamCancel { profile, query_id })
}

struct ChStreamCancel {
    profile: ConnectionProfile,
    query_id: String,
}

#[async_trait]
impl CancelHandle for ChStreamCancel {
    async fn cancel(&self) -> Result<(), EngineError> {
        let http = ch_http(&self.profile)?;
        let kill = format!(
            "KILL QUERY WHERE query_id = '{}' ASYNC",
            self.query_id.replace('\'', "\\'")
        );
        let _ = http
            .post(ch_base_url(&self.profile))
            .header("X-ClickHouse-User", &self.profile.user)
            .header("X-ClickHouse-Key", &self.profile.password)
            .body(kill)
            .send()
            .await;
        Ok(())
    }
}

/// Streaming HTTP: lê o corpo por LINHAS no formato
/// JSONCompactEachRowWithNamesAndTypes (linha 1 = nomes, linha 2 = tipos, demais
/// = arrays de valores). Agrupa em páginas; o send bloqueante segura a leitura.
pub(crate) async fn stream_task(
    profile: ConnectionProfile,
    sql: String,
    query_id: String,
    page_size: usize,
    tx: mpsc::Sender<Result<StreamPage, EngineError>>,
) {
    let http = match ch_http(&profile) {
        Ok(c) => c,
        Err(e) => {
            let _ = tx.send(Err(e)).await;
            return;
        }
    };
    let mut params = vec![
        ("default_format", "JSONCompactEachRowWithNamesAndTypes".to_string()),
        ("query_id", query_id),
    ];
    if let Some(db) = profile.database.as_ref().filter(|d| !d.is_empty()) {
        params.push(("database", db.clone()));
    }
    if profile.read_only {
        params.push(("readonly", "2".to_string()));
    }
    let resp = match http
        .post(ch_base_url(&profile))
        .header("X-ClickHouse-User", &profile.user)
        .header("X-ClickHouse-Key", &profile.password)
        .query(&params)
        .body(sql)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            let _ = tx.send(Err(EngineError::Connect(e.to_string()))).await;
            return;
        }
    };
    if !resp.status().is_success() {
        let text = resp.text().await.unwrap_or_default();
        let _ = tx.send(Err(EngineError::Query(text.trim().to_string()))).await;
        return;
    }

    let mut body = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    let mut names: Vec<String> = Vec::new();
    let mut columns: Vec<ColumnInfo> = Vec::new();
    let mut header = 0u8; // 0=nomes, 1=tipos, 2=linhas
    let mut rows: Vec<Vec<Value>> = Vec::new();

    let parse_line = |line: &[u8]| -> Option<Vec<Value>> {
        serde_json::from_slice::<Vec<Value>>(line).ok()
    };

    loop {
        // processa todas as linhas completas já no buffer
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = buf.drain(..=pos).take(pos).collect();
            if line.is_empty() {
                continue;
            }
            match header {
                0 => {
                    names = parse_line(&line)
                        .map(|a| a.into_iter().map(|v| v.as_str().unwrap_or("").to_string()).collect())
                        .unwrap_or_default();
                    header = 1;
                }
                1 => {
                    let types: Vec<String> = parse_line(&line)
                        .map(|a| a.into_iter().map(|v| v.as_str().unwrap_or("").to_string()).collect())
                        .unwrap_or_default();
                    columns = names
                        .iter()
                        .enumerate()
                        .map(|(i, n)| ColumnInfo {
                            name: n.clone(),
                            type_name: types.get(i).cloned().unwrap_or_default(),
                        })
                        .collect();
                    header = 2;
                }
                _ => {
                    if let Some(arr) = parse_line(&line) {
                        rows.push(arr.iter().map(stringify).collect());
                        if rows.len() >= page_size {
                            let page = StreamPage {
                                columns: columns.clone(),
                                rows: std::mem::take(&mut rows),
                                done: false,
                            };
                            if tx.send(Ok(page)).await.is_err() {
                                return; // consumidor encerrou; conexão cai no drop
                            }
                        }
                    }
                }
            }
        }
        match body.next().await {
            Some(Ok(chunk)) => buf.extend_from_slice(&chunk),
            Some(Err(e)) => {
                let _ = tx.send(Err(EngineError::Query(e.to_string()))).await;
                return;
            }
            None => break,
        }
    }
    // última linha sem '\n' final (raro no ClickHouse)
    if header == 2 && !buf.is_empty() {
        if let Some(arr) = parse_line(&buf) {
            rows.push(arr.iter().map(stringify).collect());
        }
    }
    let _ = tx.send(Ok(StreamPage { columns, rows, done: true })).await;
}

/// Sessão ClickHouse via interface HTTP nativa (stateless): cada execute é um
/// POST com a query no corpo e `default_format=JSONCompact`.
pub struct ChSession {
    http: reqwest::Client,
    url: String,
    user: String,
    password: String,
    database: Option<String>,
    /// query_id da execução em andamento — para `KILL QUERY` out-of-band.
    current: Arc<Mutex<Option<String>>>,
    /// Sessão HTTP persistente: sem isto o `SET` não sobrevive entre requests
    /// (cada POST seria uma sessão nova). O painel "Sessão" depende disto.
    /// execute e ping são serializados pelo session_task, então o lock de
    /// sessão do ClickHouse nunca é disputado por dois requests ao mesmo tempo.
    session_id: String,
    /// Perfil somente-leitura: toda query vai com `readonly=2` (o servidor recusa
    /// escrita; ainda deixa o painel Sessão mudar settings).
    read_only: bool,
}

impl ChSession {
    pub async fn connect(profile: &ConnectionProfile) -> Result<Self, EngineError> {
        let scheme = if profile.tls == TlsMode::Disable { "http" } else { "https" };
        let port = if profile.port == 0 { 8123 } else { profile.port };
        let url = format!("{scheme}://{}:{}/", profile.host, port);
        let http = reqwest::Client::builder()
            .danger_accept_invalid_certs(profile.tls == TlsMode::Require)
            .build()
            .map_err(|e| EngineError::Connect(e.to_string()))?;
        let session = Self {
            http,
            url,
            user: profile.user.clone(),
            password: profile.password.clone(),
            database: profile.database.clone().filter(|d| !d.is_empty()),
            current: Arc::new(Mutex::new(None)),
            session_id: uuid::Uuid::new_v4().to_string(),
            read_only: profile.read_only,
        };
        // Valida credenciais/conectividade já no connect.
        session.run("SELECT 1", None).await.map_err(|e| match e {
            EngineError::Query(m) => EngineError::Connect(m),
            other => other,
        })?;
        Ok(session)
    }

    /// POST da query; devolve o corpo (JSON para SELECT, vazio para DDL/INSERT).
    /// `query_id` permite cancelar depois via KILL QUERY.
    async fn run(&self, sql: &str, query_id: Option<&str>) -> Result<String, EngineError> {
        let mut req = self
            .http
            .post(&self.url)
            .header("X-ClickHouse-User", &self.user)
            .header("X-ClickHouse-Key", &self.password)
            .query(&[("default_format", "JSONCompact")])
            // session_id: mantém a sessão HTTP viva entre requests (SET persiste).
            .query(&[("session_id", self.session_id.as_str()), ("session_timeout", "3600")])
            .body(sql.to_string());
        if let Some(db) = &self.database {
            req = req.query(&[("database", db.as_str())]);
        }
        if self.read_only {
            req = req.query(&[("readonly", "2")]);
        }
        if let Some(id) = query_id {
            req = req.query(&[("query_id", id)]);
        }
        let resp = req.send().await.map_err(|e| EngineError::Connect(e.to_string()))?;
        let status = resp.status();
        let text = resp.text().await.map_err(|e| EngineError::Query(e.to_string()))?;
        if !status.is_success() {
            // ClickHouse devolve a mensagem de erro no corpo.
            return Err(EngineError::Query(text.trim().to_string()));
        }
        Ok(text)
    }
}

#[async_trait]
impl DbSession for ChSession {
    async fn execute(&mut self, sql: &str, max_rows: usize) -> Result<QueryOutcome, EngineError> {
        let start = Instant::now();
        let mut result_sets = Vec::new();
        // A interface HTTP aceita UM statement por requisição: roda em sequência, na mesma sessão.
        for stmt in split_statements(sql) {
            let id = uuid::Uuid::new_v4().to_string();
            *self.current.lock().unwrap() = Some(id.clone());
            let result = self.run(&stmt, Some(&id)).await;
            *self.current.lock().unwrap() = None;
            let body = result?;
            if body.trim().is_empty() {
                continue; // DDL/INSERT — comando concluído sem resultado
            }
            if let Ok(json) = serde_json::from_str::<Value>(&body) {
                result_sets.push(parse_json_compact(&json, max_rows));
            }
        }

        Ok(QueryOutcome {
            result_sets,
            elapsed_ms: start.elapsed().as_millis() as u64,
            messages: Vec::new(),
            reconnected: false,
        })
    }

    async fn ping(&mut self) -> Result<(), EngineError> {
        self.run("SELECT 1", None).await.map(|_| ())
    }

    fn is_closed(&self) -> bool {
        false // HTTP stateless: nunca "fechado"
    }

    fn cancel_handle(&self) -> Box<dyn CancelHandle> {
        Box::new(ChCancel {
            http: self.http.clone(),
            url: self.url.clone(),
            user: self.user.clone(),
            password: self.password.clone(),
            current: Arc::clone(&self.current),
        })
    }
}

/// Cancela via `KILL QUERY WHERE query_id = ...` (HTTP out-of-band). Best effort.
struct ChCancel {
    http: reqwest::Client,
    url: String,
    user: String,
    password: String,
    current: Arc<Mutex<Option<String>>>,
}

#[async_trait]
impl CancelHandle for ChCancel {
    async fn cancel(&self) -> Result<(), EngineError> {
        let id = self.current.lock().unwrap().clone();
        let Some(id) = id else { return Ok(()) };
        let kill = format!("KILL QUERY WHERE query_id = '{}' ASYNC", id.replace('\'', "\\'"));
        let _ = self
            .http
            .post(&self.url)
            .header("X-ClickHouse-User", &self.user)
            .header("X-ClickHouse-Key", &self.password)
            .body(kill)
            .send()
            .await;
        Ok(())
    }
}

/// Divide o script em statements por ';' fora de aspas, crases e comentários (`--`, `#`, `/* */`).
fn split_statements(sql: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let b: Vec<char> = sql.chars().collect();
    let mut i = 0;
    let push = |cur: &mut String, out: &mut Vec<String>| {
        // só comentários/espaços não é statement
        let has_code = cur
            .lines()
            .map(|l| l.trim())
            .any(|l| !l.is_empty() && !l.starts_with("--") && !l.starts_with('#'));
        if has_code {
            out.push(cur.trim().to_string());
        }
        cur.clear();
    };
    while i < b.len() {
        let c = b[i];
        match c {
            '\'' | '"' | '`' => {
                cur.push(c);
                i += 1;
                while i < b.len() {
                    cur.push(b[i]);
                    if b[i] == '\\' && i + 1 < b.len() {
                        i += 1;
                        cur.push(b[i]);
                    } else if b[i] == c {
                        break;
                    }
                    i += 1;
                }
            }
            '-' if b.get(i + 1) == Some(&'-') => {
                while i < b.len() && b[i] != '\n' {
                    cur.push(b[i]);
                    i += 1;
                }
                continue;
            }
            '#' => {
                while i < b.len() && b[i] != '\n' {
                    cur.push(b[i]);
                    i += 1;
                }
                continue;
            }
            '/' if b.get(i + 1) == Some(&'*') => {
                while i < b.len() && !(b[i] == '*' && b.get(i + 1) == Some(&'/')) {
                    cur.push(b[i]);
                    i += 1;
                }
                if i < b.len() {
                    cur.push_str("*/");
                    i += 1;
                }
            }
            ';' => push(&mut cur, &mut out),
            _ => cur.push(c),
        }
        i += 1;
    }
    push(&mut cur, &mut out);
    out
}

/// Formato JSONCompact do ClickHouse: { meta: [{name,type}], data: [[..],..] }.
fn parse_json_compact(json: &Value, max_rows: usize) -> ResultSet {
    let columns: Vec<ColumnInfo> = json["meta"]
        .as_array()
        .map(|m| {
            m.iter()
                .map(|c| ColumnInfo {
                    name: c["name"].as_str().unwrap_or("").to_string(),
                    type_name: c["type"].as_str().unwrap_or("").to_string(),
                })
                .collect()
        })
        .unwrap_or_default();

    let all = json["data"].as_array();
    let total = all.map(|a| a.len()).unwrap_or(0);
    let rows: Vec<Vec<Value>> = all
        .map(|a| {
            a.iter()
                .take(max_rows)
                .map(|row| {
                    row.as_array()
                        .map(|cells| cells.iter().map(stringify).collect())
                        .unwrap_or_default()
                })
                .collect()
        })
        .unwrap_or_default();

    ResultSet {
        columns,
        truncated: total > rows.len(),
        rows,
        affected_rows: None,
    }
}

/// Valores tipados do JSON → string (como os demais drivers), null preservado.
fn stringify(v: &Value) -> Value {
    match v {
        Value::Null => Value::Null,
        Value::String(s) => Value::String(s.clone()),
        Value::Bool(b) => Value::String(b.to_string()),
        Value::Number(n) => Value::String(n.to_string()),
        other => Value::String(other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::split_statements;

    #[test]
    fn divide_varios_selects() {
        assert_eq!(split_statements("select 1; select 2;"), vec!["select 1", "select 2"]);
    }

    #[test]
    fn ignora_ponto_e_virgula_em_texto_e_comentario() {
        let v = split_statements("select 'a;b'; -- x; y\nselect `c;d` /* ; */ from t");
        assert_eq!(v.len(), 2);
        assert!(v[0].contains("'a;b'"));
        assert!(v[1].contains("`c;d`"));
    }

    #[test]
    fn script_sem_ponto_e_virgula_e_comentario_solto() {
        assert_eq!(split_statements("select 1").len(), 1);
        assert!(split_statements("-- nada\n;  ;").is_empty());
    }
}
