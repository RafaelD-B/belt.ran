// Engine MCP pela via oficial (SessionManager): stdio contra o servidor de
// referência @modelcontextprotocol/server-everything (tools+resources+prompts).
// Requer node/npx no PATH (ou em `BELTRAN_TEST_NPX`, para apontar um npx específico).

use std::collections::HashMap;

use beltran_lib::engine::session::SessionManager;
use beltran_lib::engine::types::{ConnectionProfile, DriverKind, TlsMode};

fn npx() -> String {
    std::env::var("BELTRAN_TEST_NPX").unwrap_or_else(|_| "npx".to_string())
}

fn mcp_profile() -> ConnectionProfile {
    let mut options = HashMap::new();
    options.insert("mode".to_string(), "stdio".to_string());
    options.insert("command".to_string(), npx());
    options.insert("args".to_string(), "-y\n@modelcontextprotocol/server-everything".to_string());
    ConnectionProfile {
        driver: DriverKind::Mcp,
        host: String::new(),
        port: 0,
        user: String::new(),
        password: String::new(),
        database: None,
        tls: TlsMode::Disable,
        ssh: None,
        options,
        read_only: false,
    }
}

#[tokio::test]
async fn mcp_stdio_tools_resources_prompts_call() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(mcp_profile()).await.expect("conectar ao servidor MCP (npx)");

    // info: nome/versão/capabilities do servidor.
    let info = mgr.execute(&id, "info".into(), 100).await.expect("info");
    let irs = &info.result_sets[0];
    assert_eq!(irs.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), vec!["field", "value"]);

    // tools: lista com o `echo`.
    let t = mgr.execute(&id, "tools".into(), 100).await.expect("tools");
    // o JSON-RPC cru (request/response) vai em messages — é o inspector.
    assert!(t.messages.iter().any(|m| m.starts_with("→")), "deveria capturar o request cru");
    assert!(t.messages.iter().any(|m| m.starts_with("←")), "deveria capturar a resposta crua");
    let trs = &t.result_sets[0];
    assert_eq!(
        trs.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
        vec!["tool", "description", "arguments"]
    );
    assert!(
        trs.rows.iter().any(|r| r[0].as_str() == Some("echo")),
        "tools deveria incluir 'echo': {:?}",
        trs.rows
    );

    // call echo: devolve a mensagem de volta no conteúdo.
    let c = mgr
        .execute(&id, "call echo { message: \"oi belt.ran\" }".into(), 100)
        .await
        .expect("call echo");
    let crs = &c.result_sets[0];
    assert!(
        crs.rows.iter().any(|r| r[1].as_str().unwrap_or("").contains("oi belt.ran")),
        "o echo deveria conter a mensagem: {:?}",
        crs.rows
    );

    // resources e prompts: o servidor-everything tem ambos.
    let r = mgr.execute(&id, "resources".into(), 100).await.expect("resources");
    assert_eq!(r.result_sets[0].columns[0].name, "uri");
    assert!(!r.result_sets[0].rows.is_empty(), "deveria listar resources");

    let p = mgr.execute(&id, "prompts".into(), 100).await.expect("prompts");
    assert_eq!(p.result_sets[0].columns[0].name, "prompt");
    assert!(!p.result_sets[0].rows.is_empty(), "deveria listar prompts");

    // ping: healthcheck.
    mgr.execute(&id, "ping".into(), 10).await.expect("ping");
}
