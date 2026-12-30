//! `beltran mcp`: o belt.ran como servidor MCP (stdio) para agentes de IA
//! (Claude Code, Codex…). Expõe as conexões já cadastradas no app — a senha
//! não sai do Keychain e não é colada em sessão nenhuma.
//!
//! Registro, uma vez só:
//!   claude mcp add --scope user beltran -- /Applications/belt.ran.app/Contents/MacOS/beltran mcp
//!
//! Protocolo: JSON-RPC 2.0, uma mensagem por linha no stdin/stdout. Logs vão
//! para o stderr (o stdout é só do protocolo).

pub mod approval;
pub mod audit;
pub mod docs;
pub mod gates;
pub mod guard;
pub mod inject;
pub mod live;
pub mod mask;
pub mod objects;
pub mod profiles;
pub mod seal;
pub mod strict;
pub mod tools;

use std::sync::Arc;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

use tools::Agent;

/// Versão preferida (a mesma que o engine MCP cliente fala).
const PROTOCOL_VERSION: &str = "2025-06-18";
const SUPPORTED_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS: &str = "Databases registered in belt.ran. Call list_connections first, then \
`describe` to inspect a connection's schema (objects, or a table's columns) and `query` to run \
SQL/commands by connection name. Only the gates created in belt.ran (section «Agents») \
appear; production and read-only connections reject writes.";

/// Ponto de entrada do subcomando: roda até o stdin fechar.
pub fn run_stdio() {
    let rt = tokio::runtime::Runtime::new().expect("runtime tokio");
    rt.block_on(serve());
}

async fn serve() {
    let agent = Arc::new(Agent::default());
    let (out, mut out_rx) = mpsc::unbounded_channel::<Value>();

    // Um escritor só: respostas de tarefas paralelas não se intercalam no stdout.
    let writer = tokio::spawn(async move {
        let mut stdout = tokio::io::stdout();
        while let Some(msg) = out_rx.recv().await {
            let mut line = msg.to_string();
            line.push('\n');
            if stdout.write_all(line.as_bytes()).await.is_err() || stdout.flush().await.is_err() {
                break;
            }
        }
    });

    // Gate desligado/expirado/removido no app: derruba as conexões abertas e cancela o que roda, mesmo
    // sem chamada nova do agente. Numa THREAD DO SISTEMA, não numa task: uma escrita SQLite é síncrona
    // e prende a thread do runtime — um temporizador async ficava parado até a escrita terminar.
    let watcher = Arc::clone(&agent);
    let handle = tokio::runtime::Handle::current();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(3));
        handle.block_on(watcher.prune_sessions());
    });

    eprintln!("beltran mcp {} ready (stdio)", env!("CARGO_PKG_VERSION"));
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        match serde_json::from_str::<Value>(line) {
            Ok(msg) => dispatch(msg, &agent, &out),
            Err(e) => {
                let _ = out.send(error(Value::Null, -32700, &format!("parse error: {e}")));
            }
        }
    }
    drop(out);
    let _ = writer.await;
}

fn error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn reply(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

/// Cada pedido roda na sua tarefa: uma query longa não trava o `ping` nem o
/// `notifications/cancelled` que vai cancelá-la.
fn dispatch(msg: Value, agent: &Arc<Agent>, out: &mpsc::UnboundedSender<Value>) {
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("").to_string();
    let params = msg.get("params").cloned().unwrap_or(Value::Null);

    let Some(id) = msg.get("id").cloned() else {
        // Notificação: só o cancelamento interessa.
        if method == "notifications/cancelled" {
            if let Some(req) = params.get("requestId") {
                let key = req.to_string();
                let agent = Arc::clone(agent);
                tokio::spawn(async move { agent.cancel(&key).await });
            }
        }
        return;
    };

    let agent = Arc::clone(agent);
    let out = out.clone();
    tokio::spawn(async move {
        let response = match method.as_str() {
            "initialize" => {
                if let Some(ci) = params.get("clientInfo") {
                    let field = |k: &str| ci.get(k).and_then(Value::as_str).unwrap_or("").to_string();
                    agent.set_client(&field("name"), &field("version"));
                }
                let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or("");
                let version = if SUPPORTED_VERSIONS.contains(&asked) { asked } else { PROTOCOL_VERSION };
                Some(reply(
                    id,
                    json!({
                        "protocolVersion": version,
                        "capabilities": { "tools": { "listChanged": false } },
                        "serverInfo": { "name": "belt.ran", "version": env!("CARGO_PKG_VERSION") },
                        "instructions": INSTRUCTIONS,
                    }),
                ))
            }
            "ping" => Some(reply(id, json!({}))),
            "tools/list" => Some(reply(id, json!({ "tools": agent.tool_list() }))),
            "tools/call" => {
                let name = params.get("name").and_then(Value::as_str).unwrap_or("");
                let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
                agent.call(name, &args, &id.to_string()).await.map(|r| reply(id, r))
            }
            other => Some(error(id, -32601, &format!("method not found: {other}"))),
        };
        if let Some(r) = response {
            let _ = out.send(r);
        }
    });
}
