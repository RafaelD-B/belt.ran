// Integração do driver ClickHouse contra o container `beltran-ch` (HTTP 18123,
// user default sem senha). Requer o container de pé:
//   docker run -d --name beltran-ch -p 18123:8123 clickhouse/clickhouse-server:latest

use std::sync::Arc;
use std::time::{Duration, Instant};

use beltran_lib::engine::session::SessionManager;
use beltran_lib::engine::types::{ConnectionProfile, DriverKind, TlsMode};

fn ch_profile() -> ConnectionProfile {
    ConnectionProfile {
        driver: DriverKind::Clickhouse,
        host: "127.0.0.1".into(),
        port: 18123,
        user: "default".into(),
        password: "beltran".into(),
        database: None,
        tls: TlsMode::Disable,
        ssh: None,
        options: Default::default(),
        read_only: false,
    }
}

#[tokio::test]
async fn ch_select_and_types() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(ch_profile()).await.expect("connect");
    let out = mgr
        .execute(
            &id,
            "SELECT toInt32(42) AS n, 'oi' AS s, toDate('2024-01-02') AS d".into(),
            100,
        )
        .await
        .expect("query");
    assert_eq!(out.result_sets.len(), 1);
    let rs = &out.result_sets[0];
    assert_eq!(
        rs.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
        vec!["n", "s", "d"]
    );
    assert_eq!(rs.columns[0].type_name, "Int32");
    assert_eq!(rs.rows[0][0], serde_json::json!("42"));
    assert_eq!(rs.rows[0][1], serde_json::json!("oi"));
    assert_eq!(rs.rows[0][2], serde_json::json!("2024-01-02"));
}

#[tokio::test]
async fn ch_system_tables() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(ch_profile()).await.expect("connect");
    let out = mgr
        .execute(&id, "SELECT name FROM system.databases ORDER BY name".into(), 100)
        .await
        .expect("query");
    let names: Vec<String> = out.result_sets[0]
        .rows
        .iter()
        .map(|r| r[0].as_str().unwrap_or("").to_string())
        .collect();
    assert!(names.contains(&"default".to_string()));
    assert!(names.contains(&"system".to_string()));
}

// Sessão HTTP persistente: um SET aplicado num execute vale no próximo (é o
// que faz o painel "Sessão" funcionar no ClickHouse via HTTP).
#[tokio::test]
async fn ch_set_persists_between_executes() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(ch_profile()).await.expect("connect");
    mgr.execute(&id, "SET max_threads = 3".into(), 1)
        .await
        .expect("set");
    let out = mgr
        .execute(
            &id,
            "SELECT value FROM system.settings WHERE name = 'max_threads'".into(),
            1,
        )
        .await
        .expect("read");
    assert_eq!(
        out.result_sets[0].rows[0][0],
        serde_json::json!("3"),
        "SET não persistiu na sessão HTTP"
    );
}

#[tokio::test]
async fn ch_cancel_stops_long_query() {
    let mgr = Arc::new(SessionManager::default());
    let id = mgr.create_session(ch_profile()).await.expect("connect");
    let m2 = Arc::clone(&mgr);
    let id2 = id.clone();
    let start = Instant::now();
    let exec = tokio::spawn(async move {
        // ~8s: dorme 1s por linha, bloco de 1 linha.
        m2.execute(
            &id2,
            "SELECT sleepEachRow(1) FROM numbers(8) SETTINGS max_block_size=1".into(),
            100,
        )
        .await
    });
    tokio::time::sleep(Duration::from_millis(1200)).await;
    mgr.cancel(&id).await.ok(); // KILL QUERY WHERE query_id=...
    let result = exec.await.expect("join");
    assert!(result.is_err(), "esperava erro (query cancelada), veio {result:?}");
    assert!(
        start.elapsed() < Duration::from_secs(6),
        "cancelamento demorou demais: {:?}",
        start.elapsed()
    );
}

#[tokio::test]
async fn ch_streaming_pages() {
    use beltran_lib::engine::stream::StreamManager;
    let streams = StreamManager::default();
    let started = streams
        .start(ch_profile(), "SELECT number FROM numbers(250)".into(), 100)
        .await
        .expect("start");
    let mut total = 0usize;
    let mut pages = 0usize;
    let mut cols = 0usize;
    loop {
        let page = streams.next(&started.stream_id).await.expect("next");
        if !page.columns.is_empty() {
            cols = page.columns.len();
        }
        total += page.rows.len();
        pages += 1;
        if page.done {
            break;
        }
    }
    assert_eq!(total, 250, "esperava 250 linhas, veio {total}");
    assert_eq!(cols, 1, "esperava 1 coluna");
    assert!(pages >= 3, "esperava paginar (>=3), veio {pages}");
}

#[tokio::test]
async fn ch_varios_statements_no_mesmo_batch() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(ch_profile()).await.expect("connect");
    let out = mgr
        .execute(&id, "SELECT 1 AS a; SELECT 'x;y' AS b; -- fim\nSELECT 3 AS c;".into(), 100)
        .await
        .expect("batch");
    assert_eq!(out.result_sets.len(), 3);
    assert_eq!(out.result_sets[1].rows[0][0], serde_json::json!("x;y"));
}
