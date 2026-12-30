// Engine Redis pela via oficial (SessionManager): RESP contra um Redis local.
// Requer um servidor Redis em 127.0.0.1:6399 (o teste é ignorado se não houver).
//   docker run -d --rm --name r -p 6399:6379 redis:7-alpine

use std::collections::HashMap;

use beltran_lib::engine::session::SessionManager;
use beltran_lib::engine::types::{ConnectionProfile, DriverKind, TlsMode};

fn redis_profile() -> ConnectionProfile {
    ConnectionProfile {
        driver: DriverKind::Redis,
        host: "127.0.0.1".to_string(),
        port: 6399,
        user: String::new(),
        password: String::new(),
        database: Some("0".to_string()),
        tls: TlsMode::Disable,
        ssh: None,
        options: HashMap::new(),
        read_only: false,
    }
}

#[tokio::test]
async fn redis_resp_view_e_keys() {
    let mgr = SessionManager::default();
    let id = match mgr.create_session(redis_profile()).await {
        Ok(id) => id,
        Err(_) => {
            eprintln!("Redis 6399 indisponível — teste pulado");
            return;
        }
    };

    // Prepara dados determinísticos.
    mgr.execute(&id, "SET saudacao ola".into(), 10).await.unwrap();
    mgr.execute(&id, "DEL h1".into(), 10).await.unwrap();
    mgr.execute(&id, "HSET h1 nome Rafa idade 30".into(), 10).await.unwrap();

    // view <string> → uma célula "resultado".
    let s = mgr.execute(&id, "view saudacao".into(), 10).await.unwrap();
    assert_eq!(s.result_sets[0].rows[0][0], serde_json::json!("ola"));

    // view <hash> → pares campo/valor.
    let h = mgr.execute(&id, "view h1".into(), 10).await.unwrap();
    let cols: Vec<&str> = h.result_sets[0].columns.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(cols, vec!["field", "value"]);
    assert!(h.result_sets[0].rows.iter().any(|r| r[0] == serde_json::json!("nome")));

    // keys → lista de chaves (coluna "chave"), inclui as que criamos.
    let k = mgr.execute(&id, "keys *".into(), 1000).await.unwrap();
    assert_eq!(k.result_sets[0].columns[0].name, "key");
    let names: Vec<String> = k.result_sets[0]
        .rows
        .iter()
        .filter_map(|r| r[0].as_str().map(String::from))
        .collect();
    assert!(names.contains(&"saudacao".to_string()));

    // raw JSON-RPC-like inspector: → comando e ← linhas.
    assert!(s.messages.iter().any(|m| m.starts_with('→')));
}
