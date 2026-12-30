//! Engine MCP (Model Context Protocol): a "conexão" é um servidor MCP, falado
//! por **JSON-RPC 2.0** sobre **stdio** (subprocesso) ou **HTTP** (Streamable).
//!
//! A "query" é uma DSL de shell (igual Kafka/Mongo):
//!   info                       → servidor: nome, versão, capabilities
//!   tools                      → lista as tools (nome · descrição)
//!   call <tool> {json}         → invoca a tool; devolve o conteúdo
//!   resources                  → lista os resources (uri · nome · mime)
//!   read <uri>                 → lê o conteúdo do resource
//!   templates                  → resource templates (uriTemplate)
//!   prompts                    → lista os prompts
//!   prompt <nome> {json}       → renderiza o prompt (mensagens)
//!   ping                       → healthcheck
//!
//! Cada `execute` inclui o JSON-RPC CRU (request/response) em `messages`, para
//! o inspector — depurar o servidor é ver a conversa.

use std::collections::HashMap;
use std::sync::Arc;

use async_trait::async_trait;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Notify;

use super::driver::{CancelHandle, DbSession};
use super::types::{ColumnInfo, ConnectionProfile, EngineError, QueryOutcome, ResultSet};

const PROTOCOL_VERSION: &str = "2025-06-18";

fn conn_err(s: impl std::fmt::Display) -> EngineError {
    EngineError::Connect(s.to_string())
}
fn query_err(s: impl std::fmt::Display) -> EngineError {
    EngineError::Query(s.to_string())
}

/* --------------------------- transporte ------------------------------ */

enum Transport {
    Stdio {
        // `_child` mantém o processo vivo; dropar encerra o servidor.
        _child: Child,
        stdin: ChildStdin,
        stdout: BufReader<ChildStdout>,
    },
    Http {
        client: reqwest::Client,
        url: String,
        headers: HashMap<String, String>,
        session_id: Option<String>,
    },
}

pub struct McpSession {
    transport: Transport,
    next_id: i64,
    server_info: Value,
    /// JSON-RPC cru da última execução (para o inspector).
    raw: Vec<String>,
    closed: bool,
    /// Sinaliza o cancelamento da chamada JSON-RPC in-flight (abortada out-of-band).
    notify: Arc<Notify>,
}

impl McpSession {
    pub async fn connect(profile: &ConnectionProfile) -> Result<Self, EngineError> {
        let opt = |k: &str| profile.options.get(k).map(|s| s.as_str()).unwrap_or("");
        let mode = if opt("mode").is_empty() {
            if opt("url").is_empty() { "stdio" } else { "http" }
        } else {
            opt("mode")
        };

        let transport = match mode {
            "http" => {
                let url = opt("url").trim().to_string();
                if url.is_empty() {
                    return Err(conn_err("MCP HTTP: enter the server URL"));
                }
                let mut headers = HashMap::new();
                for line in opt("headers").lines() {
                    if let Some((k, v)) = line.split_once(':') {
                        headers.insert(k.trim().to_string(), v.trim().to_string());
                    }
                }
                Transport::Http {
                    client: reqwest::Client::new(),
                    url,
                    headers,
                    session_id: None,
                }
            }
            _ => {
                let command = opt("command").trim();
                if command.is_empty() {
                    return Err(conn_err("MCP stdio: enter the server command"));
                }
                let mut cmd = Command::new(command);
                for arg in opt("args").lines().map(str::trim).filter(|a| !a.is_empty()) {
                    cmd.arg(arg);
                }
                for line in opt("env").lines() {
                    if let Some((k, v)) = line.split_once('=') {
                        cmd.env(k.trim(), v.trim());
                    }
                }
                cmd.stdin(std::process::Stdio::piped())
                    .stdout(std::process::Stdio::piped())
                    .stderr(std::process::Stdio::null());
                let mut child = cmd.spawn().map_err(|e| conn_err(format!("starting the MCP server: {e}")))?;
                let stdin = child.stdin.take().ok_or_else(|| conn_err("sem stdin"))?;
                let stdout = child.stdout.take().ok_or_else(|| conn_err("sem stdout"))?;
                Transport::Stdio {
                    _child: child,
                    stdin,
                    stdout: BufReader::new(stdout),
                }
            }
        };

        let mut s = Self {
            transport,
            next_id: 0,
            server_info: Value::Null,
            raw: Vec::new(),
            closed: false,
            notify: Arc::new(Notify::new()),
        };
        s.initialize().await?;
        Ok(s)
    }

    async fn initialize(&mut self) -> Result<(), EngineError> {
        let params = json!({
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": { "name": "belt.ran", "version": env!("CARGO_PKG_VERSION") },
        });
        let resp = self.request("initialize", params).await.map_err(|e| conn_err(e.to_string()))?;
        if let Some(err) = resp.get("error") {
            return Err(conn_err(format!("initialize: {err}")));
        }
        self.server_info = resp.get("result").cloned().unwrap_or(Value::Null);
        // Notificação obrigatória: o cliente terminou de inicializar.
        self.notify("notifications/initialized", json!({})).await.map_err(|e| conn_err(e.to_string()))?;
        Ok(())
    }

    /// Uma chamada JSON-RPC (request/response), gravando o cru no inspector.
    async fn request(&mut self, method: &str, params: Value) -> Result<Value, EngineError> {
        self.next_id += 1;
        let id = self.next_id;
        let req = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let req_str = serde_json::to_string(&req).unwrap();
        self.raw.push(format!("→ {req_str}"));

        let resp = match &mut self.transport {
            Transport::Stdio { stdin, stdout, .. } => {
                stdin_write(stdin, &req_str).await?;
                stdio_read_response(stdout, id, &mut self.raw).await?
            }
            Transport::Http { client, url, headers, session_id } => {
                http_request(client, url, headers, session_id, &req_str).await?
            }
        };
        self.raw.push(format!("← {}", serde_json::to_string(&resp).unwrap()));
        Ok(resp)
    }

    async fn notify(&mut self, method: &str, params: Value) -> Result<(), EngineError> {
        let msg = json!({ "jsonrpc": "2.0", "method": method, "params": params });
        let s = serde_json::to_string(&msg).unwrap();
        match &mut self.transport {
            Transport::Stdio { stdin, .. } => stdin_write(stdin, &s).await,
            Transport::Http { client, url, headers, session_id } => {
                let _ = http_post(client, url, headers, session_id, &s).await;
                Ok(())
            }
        }
    }

    /// O servidor anunciou esta capability no `initialize`? (ex.: "resources",
    /// "prompts", "tools"). Servidores que não a expõem devolvem -32601 se
    /// chamados — então nem chamamos: retornamos lista vazia.
    fn has_cap(&self, key: &str) -> bool {
        self.server_info.get("capabilities").and_then(|c| c.get(key)).is_some()
    }

    /// Result do JSON-RPC ou erro com a mensagem do servidor.
    fn result_of(resp: Value) -> Result<Value, EngineError> {
        if let Some(err) = resp.get("error") {
            let msg = err.get("message").and_then(|m| m.as_str()).unwrap_or("erro");
            let code = err.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
            return Err(query_err(format!("MCP erro {code}: {msg}")));
        }
        Ok(resp.get("result").cloned().unwrap_or(Value::Null))
    }
}

async fn stdin_write(stdin: &mut ChildStdin, line: &str) -> Result<(), EngineError> {
    stdin.write_all(line.as_bytes()).await.map_err(conn_err)?;
    stdin.write_all(b"\n").await.map_err(conn_err)?;
    stdin.flush().await.map_err(conn_err)?;
    Ok(())
}

/// Lê linhas do stdout até achar a resposta com nosso `id` (ignora
/// notificações/logs do servidor, guardando-os no inspector).
async fn stdio_read_response(
    stdout: &mut BufReader<ChildStdout>,
    id: i64,
    raw: &mut Vec<String>,
) -> Result<Value, EngineError> {
    let timeout = std::time::Duration::from_secs(30);
    loop {
        let mut line = String::new();
        let read = tokio::time::timeout(timeout, stdout.read_line(&mut line)).await;
        match read {
            Ok(Ok(0)) => return Err(conn_err("MCP server closed stdout")),
            Ok(Ok(_)) => {}
            Ok(Err(e)) => return Err(conn_err(e)),
            Err(_) => return Err(conn_err("timed out waiting for the MCP server's response")),
        }
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(t) else {
            continue; // linha não-JSON (log do servidor)
        };
        if v.get("id") == Some(&json!(id)) {
            return Ok(v);
        }
        // Notificação/outra mensagem: registra no inspector e segue.
        raw.push(format!("↩ {t}"));
    }
}

async fn http_request(
    client: &reqwest::Client,
    url: &str,
    headers: &HashMap<String, String>,
    session_id: &mut Option<String>,
    body: &str,
) -> Result<Value, EngineError> {
    let resp = http_post(client, url, headers, session_id, body).await?;
    Ok(resp)
}

/// POST JSON-RPC; aceita resposta application/json OU text/event-stream (pega o
/// 1º `data:` com a resposta). Captura o Mcp-Session-Id.
async fn http_post(
    client: &reqwest::Client,
    url: &str,
    headers: &HashMap<String, String>,
    session_id: &mut Option<String>,
    body: &str,
) -> Result<Value, EngineError> {
    let mut req = client
        .post(url)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream");
    if let Some(sid) = session_id.as_deref() {
        req = req.header("Mcp-Session-Id", sid);
    }
    for (k, v) in headers {
        req = req.header(k.as_str(), v.as_str());
    }
    let resp = req.body(body.to_string()).send().await.map_err(conn_err)?;
    if let Some(sid) = resp.headers().get("Mcp-Session-Id").and_then(|h| h.to_str().ok()) {
        *session_id = Some(sid.to_string());
    }
    let ct = resp
        .headers()
        .get("Content-Type")
        .and_then(|h| h.to_str().ok())
        .unwrap_or("")
        .to_string();
    let text = resp.text().await.map_err(conn_err)?;
    if text.trim().is_empty() {
        return Ok(Value::Null); // notificação (202/sem corpo)
    }
    if ct.contains("text/event-stream") {
        // pega o 1º `data:` que parseia como JSON-RPC.
        for line in text.lines() {
            if let Some(data) = line.strip_prefix("data:") {
                if let Ok(v) = serde_json::from_str::<Value>(data.trim()) {
                    return Ok(v);
                }
            }
        }
        return Err(query_err("resposta SSE sem data JSON-RPC"));
    }
    serde_json::from_str(&text).map_err(|e| query_err(format!("invalid MCP response: {e}")))
}

/* ------------------------------ DbSession ---------------------------- */

#[async_trait]
impl DbSession for McpSession {
    async fn execute(&mut self, sql: &str, _max_rows: usize) -> Result<QueryOutcome, EngineError> {
        let start = std::time::Instant::now();
        self.raw.clear();
        let cmd = parse_command(sql)?;
        // Corre a chamada contra o sinal de cancelamento. Se o cancelamento vencer,
        // o future de `run` é descartado — a espera pela resposta é abortada e o
        // controle volta ao usuário. No stdio, uma resposta atrasada da chamada
        // cancelada é descartada na próxima query pelo casamento de `id`
        // (stdio_read_response); no HTTP, o request do reqwest é abortado no drop.
        // MCP não expõe um "kill" server-side out-of-band aqui — este é o
        // cancelamento real possível. `enable()` fecha a corrida com um notify.
        let notify = self.notify.clone();
        let notified = notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        let rs = tokio::select! {
            r = self.run(cmd) => r?,
            _ = &mut notified => return Err(query_err("consulta cancelada")),
        };
        Ok(QueryOutcome {
            result_sets: vec![rs],
            elapsed_ms: start.elapsed().as_millis() as u64,
            messages: std::mem::take(&mut self.raw),
            reconnected: false,
        })
    }

    async fn ping(&mut self) -> Result<(), EngineError> {
        self.request("ping", json!({})).await.map(|_| ()).map_err(|e| {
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

/// Cancelamento da chamada in-flight: acorda o waiter em `execute()`, que descarta
/// o future de `run` (aborta a espera pela resposta e, no HTTP, o request do
/// reqwest). Sem chamada em voo, `notify_waiters()` é no-op — não afeta a próxima.
pub(crate) fn cancel_for(notify: Arc<Notify>) -> Box<dyn CancelHandle> {
    Box::new(McpCancel { notify })
}

struct McpCancel {
    notify: Arc<Notify>,
}

#[async_trait]
impl CancelHandle for McpCancel {
    async fn cancel(&self) -> Result<(), EngineError> {
        self.notify.notify_waiters();
        Ok(())
    }
}

/* ------------------------------- DSL --------------------------------- */

enum McpCmd {
    Info,
    Tools,
    Call { name: String, args: Value },
    Resources,
    Read { uri: String },
    Templates,
    Prompts,
    Prompt { name: String, args: Value },
    Ping,
}

fn parse_command(text: &str) -> Result<McpCmd, EngineError> {
    let t = text.trim().trim_end_matches(';').trim();
    if t.is_empty() {
        return Err(query_err("empty command. Use: info · tools · call <tool> {…} · resources · read <uri> · prompts · prompt <name> {…} · ping"));
    }
    let (head, rest) = t.split_once(char::is_whitespace).unwrap_or((t, ""));
    let rest = rest.trim();
    let parse_args = |s: &str| -> Result<Value, EngineError> {
        if s.is_empty() {
            return Ok(json!({}));
        }
        json5::from_str::<Value>(s).map_err(|e| query_err(format!("invalid JSON arguments: {e}")))
    };
    Ok(match head.to_lowercase().as_str() {
        "info" | "server" => McpCmd::Info,
        "tools" => McpCmd::Tools,
        "resources" => McpCmd::Resources,
        "templates" | "resource-templates" => McpCmd::Templates,
        "prompts" => McpCmd::Prompts,
        "ping" => McpCmd::Ping,
        "call" | "tool" => {
            let (name, args) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
            if name.is_empty() {
                return Err(query_err("usage: call <tool> {json arguments}"));
            }
            McpCmd::Call { name: name.to_string(), args: parse_args(args.trim())? }
        }
        "read" | "resource" => {
            if rest.is_empty() {
                return Err(query_err("usage: read <uri>"));
            }
            McpCmd::Read { uri: rest.trim_matches(['"', '\'', '`']).to_string() }
        }
        "prompt" => {
            let (name, args) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
            if name.is_empty() {
                return Err(query_err("usage: prompt <name> {json arguments}"));
            }
            McpCmd::Prompt { name: name.to_string(), args: parse_args(args.trim())? }
        }
        // Atalho estilo shell: um nome que não é palavra-chave é tratado como
        // tool → `call <nome> {args}`. Assim `list_directory { path: … }` roda
        // igual ao que aparece na árvore, sem exigir o prefixo `call`. Usa o
        // `head` original (não o lowercased) — tools podem ter maiúsculas.
        _ => McpCmd::Call { name: head.to_string(), args: parse_args(rest)? },
    })
}

impl McpSession {
    async fn run(&mut self, cmd: McpCmd) -> Result<ResultSet, EngineError> {
        match cmd {
            McpCmd::Ping => {
                self.request("ping", json!({})).await?;
                Ok(kv_result(vec![("status", "ok".into())]))
            }
            McpCmd::Info => Ok(info_result(&self.server_info)),
            McpCmd::Tools => {
                let r = Self::result_of(self.request("tools/list", json!({})).await?)?;
                Ok(list_result(
                    &["tool", "description", "arguments"],
                    r.get("tools"),
                    |t| {
                        vec![
                            str_of(t, "name"),
                            str_of(t, "description"),
                            t.get("inputSchema").map(compact_schema).unwrap_or_default(),
                        ]
                    },
                ))
            }
            McpCmd::Resources => {
                if !self.has_cap("resources") {
                    return Ok(list_result(&["uri", "name", "mime", "description"], None, |_| vec![]));
                }
                let r = Self::result_of(self.request("resources/list", json!({})).await?)?;
                Ok(list_result(
                    &["uri", "name", "mime", "description"],
                    r.get("resources"),
                    |x| vec![str_of(x, "uri"), str_of(x, "name"), str_of(x, "mimeType"), str_of(x, "description")],
                ))
            }
            McpCmd::Templates => {
                if !self.has_cap("resources") {
                    return Ok(list_result(&["uriTemplate", "name", "mime"], None, |_| vec![]));
                }
                let r = Self::result_of(self.request("resources/templates/list", json!({})).await?)?;
                Ok(list_result(
                    &["uriTemplate", "name", "mime"],
                    r.get("resourceTemplates"),
                    |x| vec![str_of(x, "uriTemplate"), str_of(x, "name"), str_of(x, "mimeType")],
                ))
            }
            McpCmd::Prompts => {
                if !self.has_cap("prompts") {
                    return Ok(list_result(&["prompt", "description", "arguments"], None, |_| vec![]));
                }
                let r = Self::result_of(self.request("prompts/list", json!({})).await?)?;
                Ok(list_result(
                    &["prompt", "description", "arguments"],
                    r.get("prompts"),
                    |x| vec![str_of(x, "name"), str_of(x, "description"), args_of(x.get("arguments"))],
                ))
            }
            McpCmd::Call { name, args } => {
                let r = Self::result_of(
                    self.request("tools/call", json!({ "name": name, "arguments": args })).await?,
                )?;
                Ok(content_result(r.get("content"), r.get("isError")))
            }
            McpCmd::Read { uri } => {
                let r = Self::result_of(self.request("resources/read", json!({ "uri": uri })).await?)?;
                Ok(contents_result(r.get("contents")))
            }
            McpCmd::Prompt { name, args } => {
                let r = Self::result_of(
                    self.request("prompts/get", json!({ "name": name, "arguments": args })).await?,
                )?;
                Ok(messages_result(r.get("messages")))
            }
        }
    }
}

/* --------------------------- helpers de UI --------------------------- */

fn col(name: &str) -> ColumnInfo {
    ColumnInfo { name: name.to_string(), type_name: String::new() }
}

fn str_of(v: &Value, key: &str) -> Value {
    match v.get(key) {
        Some(Value::String(s)) => Value::String(s.clone()),
        Some(other) if !other.is_null() => Value::String(other.to_string()),
        _ => Value::Null,
    }
}

/// Schema de input resumido: só os nomes dos parâmetros do topo.
fn compact_schema(schema: &Value) -> Value {
    let props = schema.get("properties").and_then(|p| p.as_object());
    let required: Vec<&str> = schema
        .get("required")
        .and_then(|r| r.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str()).collect())
        .unwrap_or_default();
    match props {
        Some(p) => {
            let names: Vec<String> = p
                .keys()
                .map(|k| if required.contains(&k.as_str()) { format!("{k}*") } else { k.clone() })
                .collect();
            Value::String(format!("{{ {} }}", names.join(", ")))
        }
        None => Value::Null,
    }
}

fn args_of(v: Option<&Value>) -> Value {
    match v.and_then(|a| a.as_array()) {
        Some(arr) => {
            let names: Vec<String> = arr
                .iter()
                .map(|a| {
                    let n = a.get("name").and_then(|x| x.as_str()).unwrap_or("?");
                    if a.get("required").and_then(|r| r.as_bool()).unwrap_or(false) {
                        format!("{n}*")
                    } else {
                        n.to_string()
                    }
                })
                .collect();
            Value::String(names.join(", "))
        }
        None => Value::Null,
    }
}

fn kv_result(pairs: Vec<(&str, String)>) -> ResultSet {
    ResultSet {
        columns: vec![col("field"), col("value")],
        rows: pairs
            .into_iter()
            .map(|(k, v)| vec![Value::String(k.to_string()), Value::String(v)])
            .collect(),
        truncated: false,
        affected_rows: None,
    }
}

fn info_result(info: &Value) -> ResultSet {
    let si = info.get("serverInfo").cloned().unwrap_or(Value::Null);
    let caps = info.get("capabilities").cloned().unwrap_or(Value::Null);
    kv_result(vec![
        ("name", si.get("name").and_then(|s| s.as_str()).unwrap_or("?").to_string()),
        ("version", si.get("version").and_then(|s| s.as_str()).unwrap_or("?").to_string()),
        ("protocol", info.get("protocolVersion").and_then(|s| s.as_str()).unwrap_or("?").to_string()),
        ("capabilities", if caps.is_null() { "—".into() } else { caps.to_string() }),
        ("instructions", info.get("instructions").and_then(|s| s.as_str()).unwrap_or("").to_string()),
    ])
}

/// Lista genérica: colunas + array + extrator de linha.
fn list_result(cols: &[&str], arr: Option<&Value>, row: impl Fn(&Value) -> Vec<Value>) -> ResultSet {
    let rows = arr
        .and_then(|a| a.as_array())
        .map(|a| a.iter().map(&row).collect())
        .unwrap_or_default();
    ResultSet { columns: cols.iter().map(|c| col(c)).collect(), rows, truncated: false, affected_rows: None }
}

/// Conteúdo de tools/call: cada bloco (text/image/resource) vira uma linha.
fn content_result(content: Option<&Value>, is_error: Option<&Value>) -> ResultSet {
    let err = is_error.and_then(|e| e.as_bool()).unwrap_or(false);
    let mut rows = Vec::new();
    if let Some(arr) = content.and_then(|c| c.as_array()) {
        for block in arr {
            let kind = block.get("type").and_then(|t| t.as_str()).unwrap_or("?");
            let body = match kind {
                "text" => block.get("text").and_then(|t| t.as_str()).unwrap_or("").to_string(),
                "image" | "audio" => format!("[{kind} {}]", block.get("mimeType").and_then(|m| m.as_str()).unwrap_or("")),
                "resource" => block.get("resource").map(|r| r.to_string()).unwrap_or_default(),
                _ => block.to_string(),
            };
            rows.push(vec![Value::String(kind.to_string()), Value::String(body)]);
        }
    }
    if rows.is_empty() {
        rows.push(vec![Value::String("text".into()), Value::String(if err { "(error without content)".into() } else { "(no content)".into() })]);
    }
    ResultSet {
        columns: vec![col(if err { "type (ERROR)" } else { "type" }), col("content")],
        rows,
        truncated: false,
        affected_rows: None,
    }
}

/// Conteúdo de resources/read: cada parte (text/blob) vira uma linha.
fn contents_result(contents: Option<&Value>) -> ResultSet {
    let mut rows = Vec::new();
    if let Some(arr) = contents.and_then(|c| c.as_array()) {
        for part in arr {
            let uri = part.get("uri").and_then(|u| u.as_str()).unwrap_or("").to_string();
            let mime = part.get("mimeType").and_then(|m| m.as_str()).unwrap_or("").to_string();
            let body = if let Some(t) = part.get("text").and_then(|t| t.as_str()) {
                t.to_string()
            } else if part.get("blob").is_some() {
                "[blob base64]".to_string()
            } else {
                part.to_string()
            };
            rows.push(vec![Value::String(uri), Value::String(mime), Value::String(body)]);
        }
    }
    ResultSet {
        columns: vec![col("uri"), col("mime"), col("content")],
        rows,
        truncated: false,
        affected_rows: None,
    }
}

/// Mensagens de prompts/get: role + conteúdo textual.
fn messages_result(messages: Option<&Value>) -> ResultSet {
    let mut rows = Vec::new();
    if let Some(arr) = messages.and_then(|m| m.as_array()) {
        for m in arr {
            let role = m.get("role").and_then(|r| r.as_str()).unwrap_or("?").to_string();
            let content = m.get("content");
            let text = content
                .and_then(|c| c.get("text"))
                .and_then(|t| t.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| content.map(|c| c.to_string()).unwrap_or_default());
            rows.push(vec![Value::String(role), Value::String(text)]);
        }
    }
    ResultSet {
        columns: vec![col("role"), col("content")],
        rows,
        truncated: false,
        affected_rows: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_call_com_args() {
        match parse_command("call soma { a: 1, b: 2 }").unwrap() {
            McpCmd::Call { name, args } => {
                assert_eq!(name, "soma");
                assert_eq!(args["a"], json!(1));
            }
            _ => panic!("esperava Call"),
        }
    }

    #[test]
    fn parse_read_e_tools() {
        assert!(matches!(parse_command("read file:///x").unwrap(), McpCmd::Read { .. }));
        assert!(matches!(parse_command("tools").unwrap(), McpCmd::Tools));
        assert!(matches!(parse_command("ping").unwrap(), McpCmd::Ping));
    }

    #[test]
    fn call_sem_tool_falha() {
        assert!(parse_command("call").is_err()); // `call` sem nome de tool
        assert!(parse_command("").is_err()); // vazio
        assert!(parse_command("  ;  ").is_err()); // só ruído
    }

    #[test]
    fn bareword_vira_call() {
        // Atalho shell: nome de tool direto (sem `call`) roda como call.
        match parse_command("list_directory { path: \"/x\" }").unwrap() {
            McpCmd::Call { name, args } => {
                assert_eq!(name, "list_directory");
                assert_eq!(args["path"], json!("/x"));
            }
            _ => panic!("esperava Call"),
        }
    }

    #[test]
    fn compact_schema_marca_obrigatorios() {
        let schema = json!({
            "type": "object",
            "properties": { "a": {}, "b": {} },
            "required": ["a"],
        });
        assert_eq!(compact_schema(&schema), json!("{ a*, b }"));
    }
}
