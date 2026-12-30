// Integração do Apache Doris contra o container `doris-quickstart` (FE MySQL
// na 9030, root sem senha). Doris fala o protocolo MySQL, então reusa o driver
// MySQL — este teste garante que connect/query/streaming funcionam de fato.
// Requer o container de pé:
//   docker run -itd --name doris-quickstart -p 8030:8030 -p 8040:8040 \
//     -p 9030:9030 apache/doris:doris-all-in-one-2.1.0

use beltran_lib::engine::session::SessionManager;
use beltran_lib::engine::stream::StreamManager;
use beltran_lib::engine::types::{ConnectionProfile, DriverKind, TlsMode};

fn doris_profile() -> ConnectionProfile {
    ConnectionProfile {
        driver: DriverKind::Doris,
        host: "127.0.0.1".into(),
        port: 9030,
        user: "root".into(),
        password: String::new(),
        database: Some("beltran_doris".into()),
        tls: TlsMode::Disable,
        ssh: None,
        options: Default::default(),
        read_only: false,
    }
}

/// Cria a base e uma tabela DEDICADA (nome único por teste — os testes rodam em
/// paralelo e não podem compartilhar a mesma tabela) com `count` linhas.
async fn seed(mgr: &SessionManager, table: &str, count: usize) {
    let id = mgr
        .create_session(ConnectionProfile {
            database: None,
            ..doris_profile()
        })
        .await
        .expect("connect");
    mgr.execute(&id, "CREATE DATABASE IF NOT EXISTS beltran_doris".into(), 1)
        .await
        .expect("create db");
    mgr.execute(&id, format!("DROP TABLE IF EXISTS beltran_doris.{table}"), 1)
        .await
        .expect("drop table");
    mgr.execute(
        &id,
        format!(
            "CREATE TABLE beltran_doris.{table} (n BIGINT) \
             DISTRIBUTED BY HASH(n) BUCKETS 1 PROPERTIES('replication_num'='1')"
        ),
        1,
    )
    .await
    .expect("create table");
    if count > 0 {
        let values: String = (0..count).map(|i| format!("({i})")).collect::<Vec<_>>().join(",");
        mgr.execute(&id, format!("INSERT INTO beltran_doris.{table} VALUES {values}"), 1)
            .await
            .expect("insert");
    }
}

#[tokio::test]
async fn doris_select_and_types() {
    let mgr = SessionManager::default();
    // Só literais: não depende de nenhuma base existir.
    let id = mgr
        .create_session(ConnectionProfile { database: None, ..doris_profile() })
        .await
        .expect("connect");
    let out = mgr
        .execute(
            &id,
            "SELECT CAST(42 AS BIGINT) AS n, 'oi' AS s, CAST('2024-01-02' AS DATE) AS d".into(),
            100,
        )
        .await
        .expect("query");
    let rs = &out.result_sets[0];
    assert_eq!(
        rs.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
        vec!["n", "s", "d"]
    );
    assert_eq!(rs.rows[0][0], serde_json::json!("42"));
    assert_eq!(rs.rows[0][1], serde_json::json!("oi"));
    assert_eq!(rs.rows[0][2], serde_json::json!("2024-01-02"));
}

#[tokio::test]
async fn doris_information_schema() {
    let mgr = SessionManager::default();
    seed(&mgr, "nums_is", 0).await;
    let id = mgr.create_session(doris_profile()).await.expect("connect");
    let out = mgr
        .execute(
            &id,
            "SELECT table_name FROM information_schema.tables \
             WHERE table_schema = 'beltran_doris' AND table_name = 'nums_is'"
                .into(),
            100,
        )
        .await
        .expect("query");
    let names: Vec<String> = out.result_sets[0]
        .rows
        .iter()
        .map(|r| r[0].as_str().unwrap_or("").to_string())
        .collect();
    assert!(names.contains(&"nums_is".to_string()), "esperava a tabela nums_is, veio {names:?}");
}

#[tokio::test]
async fn doris_streaming_pages() {
    let mgr = SessionManager::default();
    seed(&mgr, "nums_stream", 250).await;
    let streams = StreamManager::default();
    let started = streams
        .start(doris_profile(), "SELECT n FROM beltran_doris.nums_stream".into(), 100)
        .await
        .expect("start");
    let mut total = 0usize;
    let mut pages = 0usize;
    loop {
        let page = streams.next(&started.stream_id).await.expect("next");
        total += page.rows.len();
        pages += 1;
        if page.done {
            break;
        }
    }
    assert_eq!(total, 250, "esperava 250 linhas, veio {total}");
    assert!(pages >= 3, "esperava paginar (>=3), veio {pages}");
}
