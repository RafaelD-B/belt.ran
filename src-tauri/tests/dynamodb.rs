// Engine DynamoDB via SessionManager, contra o DynamoDB Local (Docker):
//   docker run -d --rm --name ddb -p 8000:8000 amazon/dynamodb-local
// Prova o pipeline de assinatura SigV4 + HTTP + parse (o local aceita qualquer
// credencial, mas exige o formato de request correto). Pulado se 8000 não sobe.

use std::collections::HashMap;

use beltran_lib::engine::session::SessionManager;
use beltran_lib::engine::types::{ConnectionProfile, DriverKind, TlsMode};

fn ddb_profile() -> ConnectionProfile {
    let mut options = HashMap::new();
    options.insert("region".to_string(), "us-east-1".to_string());
    options.insert("endpoint".to_string(), "http://localhost:8000".to_string());
    ConnectionProfile {
        driver: DriverKind::Dynamodb,
        host: String::new(),
        port: 0,
        user: "LOCALKEY".to_string(),      // access key id (local ignora)
        password: "LOCALSECRET".to_string(), // secret access key
        database: None,
        tls: TlsMode::Disable,
        ssh: None,
        options,
        read_only: false,
    }
}

#[tokio::test]
async fn dynamodb_sigv4_list_tables() {
    let mgr = SessionManager::default();
    let id = match mgr.create_session(ddb_profile()).await {
        Ok(id) => id,
        Err(e) => {
            eprintln!("DynamoDB Local (8000) indisponível — teste pulado: {e}");
            return;
        }
    };
    // `tables` → ListTables assinado; coluna "tabela".
    let out = mgr.execute(&id, "tables".into(), 100).await.expect("ListTables assinado");
    assert_eq!(out.result_sets[0].columns[0].name, "table");
    // inspector registrou a chamada.
    assert!(out.messages.iter().any(|m| m.starts_with('→')));

    // Se a tabela de exemplo foi semeada, valida scan + unmarshal ponta a ponta.
    let has_produtos = out.result_sets[0]
        .rows
        .iter()
        .any(|r| r[0].as_str() == Some("Produtos"));
    if has_produtos {
        let scan = mgr.execute(&id, "scan Produtos limit 100".into(), 100).await.expect("scan");
        let cols: Vec<&str> = scan.result_sets[0].columns.iter().map(|c| c.name.as_str()).collect();
        assert!(cols.contains(&"id") && cols.contains(&"nome"));
        assert!(!scan.result_sets[0].rows.is_empty());
    }
}
