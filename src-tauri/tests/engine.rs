//! Integration tests against disposable containers:
//!   docker run -d --name osprey-pg -e POSTGRES_PASSWORD=osprey -p 15432:5432 postgres:16-alpine
//!   docker run -d --name osprey-my -e MYSQL_ROOT_PASSWORD=osprey -p 13306:3306 mysql:8.4

use std::time::{Duration, Instant};

use beltran_lib::engine::session::SessionManager;
use beltran_lib::engine::types::{ConnectionProfile, DriverKind, EngineError, TlsMode};

fn pg_profile() -> ConnectionProfile {
    ConnectionProfile {
        driver: DriverKind::Postgres,
        host: "127.0.0.1".into(),
        port: 15432,
        user: "postgres".into(),
        password: "osprey".into(),
        database: None,
        tls: TlsMode::Disable,
        ssh: None,
        options: Default::default(),
        read_only: false,
    }
}

fn my_profile() -> ConnectionProfile {
    ConnectionProfile {
        driver: DriverKind::Mysql,
        host: "127.0.0.1".into(),
        port: 13306,
        user: "root".into(),
        password: "osprey".into(),
        database: None,
        tls: TlsMode::Disable,
        ssh: None,
        options: Default::default(),
        read_only: false,
    }
}

#[tokio::test]
async fn pg_multi_statement() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(pg_profile()).await.unwrap();
    let out = mgr
        .execute(&id, "SELECT 1 AS x; SELECT 'a' AS a, 'b' AS b".into(), 100)
        .await
        .unwrap();
    assert_eq!(out.result_sets.len(), 2);
    assert_eq!(out.result_sets[0].columns[0].name, "x");
    assert_eq!(out.result_sets[0].rows[0][0], serde_json::json!("1"));
    assert_eq!(out.result_sets[1].rows[0][1], serde_json::json!("b"));
}

#[tokio::test]
async fn pg_cancel_kills_query_server_side() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(pg_profile()).await.unwrap();

    let started = Instant::now();
    let exec = mgr.execute(&id, "SELECT pg_sleep(30)".into(), 100);
    let cancel = async {
        tokio::time::sleep(Duration::from_millis(500)).await;
        mgr.cancel(&id).await.unwrap();
        // keep the select! future pending so exec drives to completion
        std::future::pending::<Result<_, EngineError>>().await
    };
    let result = tokio::select! {
        r = exec => r,
        r = cancel => r,
    };
    assert!(matches!(result, Err(EngineError::Cancelled)), "{result:?}");
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "cancel demorou {:?}",
        started.elapsed()
    );
}

#[tokio::test]
async fn pg_sessions_run_in_parallel() {
    let mgr = SessionManager::default();
    let a = mgr.create_session(pg_profile()).await.unwrap();
    let b = mgr.create_session(pg_profile()).await.unwrap();

    let started = Instant::now();
    let (ra, rb) = tokio::join!(
        mgr.execute(&a, "SELECT pg_sleep(2)".into(), 10),
        mgr.execute(&b, "SELECT pg_sleep(2)".into(), 10),
    );
    ra.unwrap();
    rb.unwrap();
    assert!(
        started.elapsed() < Duration::from_millis(3500),
        "sessões não rodaram em paralelo: {:?}",
        started.elapsed()
    );
}

#[tokio::test]
async fn pg_truncates_at_max_rows() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(pg_profile()).await.unwrap();
    let out = mgr
        .execute(&id, "SELECT generate_series(1, 1000)".into(), 100)
        .await
        .unwrap();
    assert_eq!(out.result_sets[0].rows.len(), 100);
    assert!(out.result_sets[0].truncated);
}

#[tokio::test]
async fn pg_error_is_reported() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(pg_profile()).await.unwrap();
    let err = mgr
        .execute(&id, "SELECT * FROM tabela_inexistente".into(), 100)
        .await
        .unwrap_err();
    assert!(matches!(err, EngineError::Query(_)), "{err:?}");
}

#[tokio::test]
async fn my_basic_and_multi_statement() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(my_profile()).await.unwrap();
    let out = mgr
        .execute(&id, "SELECT 1 AS x; SELECT 2 AS y".into(), 100)
        .await
        .unwrap();
    assert_eq!(out.result_sets.len(), 2, "multi-statement MySQL");
    assert_eq!(out.result_sets[0].columns[0].name, "x");
    assert_eq!(out.result_sets[0].rows[0][0], serde_json::json!("1"));
}

#[tokio::test]
async fn my_ddl_reports_affected_rows() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(my_profile()).await.unwrap();
    mgr.execute(&id, "CREATE DATABASE IF NOT EXISTS osprey_test".into(), 10)
        .await
        .unwrap();
    let out = mgr
        .execute(
            &id,
            "DROP TABLE IF EXISTS osprey_test.ddl_t; \
             CREATE TABLE osprey_test.ddl_t (id INT); \
             INSERT INTO osprey_test.ddl_t VALUES (1),(2),(3)"
                .into(),
            10,
        )
        .await
        .unwrap();
    let affected: u64 = out
        .result_sets
        .iter()
        .filter_map(|rs| rs.affected_rows)
        .sum();
    assert!(affected >= 3, "{out:?}");
}

#[tokio::test]
async fn my_cancel_kills_query_server_side() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(my_profile()).await.unwrap();

    let started = Instant::now();
    let exec = mgr.execute(&id, "SELECT SLEEP(30)".into(), 100);
    let cancel = async {
        tokio::time::sleep(Duration::from_millis(500)).await;
        mgr.cancel(&id).await.unwrap();
        std::future::pending::<Result<_, EngineError>>().await
    };
    let result = tokio::select! {
        r = exec => r,
        r = cancel => r,
    };
    // MySQL: KILL QUERY faz SELECT SLEEP retornar 1 (interrompido) em vez de
    // erro em alguns modos; aceita ambos, desde que volte rápido.
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "cancel demorou {:?} (result: {result:?})",
        started.elapsed()
    );
}

/* ------------------------- Streaming ------------------------------- */

use beltran_lib::engine::stream::StreamManager;

#[tokio::test]
async fn pg_stream_pages_with_backpressure() {
    let streams = StreamManager::default();
    let started = streams
        .start(pg_profile(), "SELECT generate_series(1, 12000)".into(), 5000)
        .await
        .unwrap();
    let p1 = streams.next(&started.stream_id).await.unwrap();
    assert_eq!(p1.rows.len(), 5000);
    assert!(!p1.done);
    assert_eq!(p1.rows[0][0], serde_json::json!("1"));

    let p2 = streams.next(&started.stream_id).await.unwrap();
    assert_eq!(p2.rows.len(), 5000);
    assert!(!p2.done);
    assert_eq!(p2.rows[0][0], serde_json::json!("5001"));

    let p3 = streams.next(&started.stream_id).await.unwrap();
    assert_eq!(p3.rows.len(), 2000);
    assert!(p3.done, "última página deve marcar done");

    streams.stop(&started.stream_id).await;
}

#[tokio::test]
async fn pg_stream_exposes_column_types() {
    // simple_query não carrega tipo; o stream prepara a query para obtê-lo.
    let streams = StreamManager::default();
    let started = streams
        .start(
            pg_profile(),
            "SELECT 1::int AS a, 'x'::text AS b, now()::timestamptz AS c, true AS d".into(),
            100,
        )
        .await
        .unwrap();
    let p1 = streams.next(&started.stream_id).await.unwrap();
    let cols = &p1.columns;
    assert_eq!(cols.len(), 4);
    assert_eq!(cols[0].name, "a");
    assert_eq!(cols[0].type_name, "integer");
    assert_eq!(cols[1].type_name, "text");
    assert_eq!(cols[2].type_name, "timestamptz");
    assert_eq!(cols[3].type_name, "boolean");
    streams.stop(&started.stream_id).await;
}

#[tokio::test]
async fn pg_stream_stop_early_releases() {
    let streams = StreamManager::default();
    let started = streams
        .start(pg_profile(), "SELECT generate_series(1, 1000000)".into(), 1000)
        .await
        .unwrap();
    let p1 = streams.next(&started.stream_id).await.unwrap();
    assert_eq!(p1.rows.len(), 1000);
    streams.stop(&started.stream_id).await;
    // stream removido: next deve falhar, não travar
    assert!(streams.next(&started.stream_id).await.is_err());
}

#[tokio::test]
async fn pg_stream_cancel_during_first_page() {
    // Regressão do "cancelar não funciona": start devolve o id na hora, então
    // dá para cancelar uma 1ª página lenta (pg_sleep) — o next retorna rápido.
    let streams = std::sync::Arc::new(StreamManager::default());
    let started = streams
        .start(pg_profile(), "SELECT pg_sleep(30)".into(), 100)
        .await
        .unwrap();
    let id = started.stream_id.clone();
    let s2 = streams.clone();
    let fetch = tokio::spawn(async move { s2.next(&id).await });
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    streams.stop(&started.stream_id).await;
    // Com o cancel, o next deve resolver bem antes dos 30s (não travar).
    let res = tokio::time::timeout(std::time::Duration::from_secs(5), fetch).await;
    assert!(res.is_ok(), "o next deveria retornar rápido após o cancel");
}

#[tokio::test]
async fn pg_stream_invalid_sql_errors() {
    // Com o start em duas fases, o start só registra; o erro do SQL vem no next.
    let streams = StreamManager::default();
    let started = streams
        .start(pg_profile(), "SELECT * FROM tabela_que_nao_existe".into(), 100)
        .await
        .unwrap();
    assert!(streams.next(&started.stream_id).await.is_err());
}

#[tokio::test]
async fn my_stream_pages() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(my_profile()).await.unwrap();
    mgr.execute(
        &id,
        "CREATE DATABASE IF NOT EXISTS osprey_test; \
         DROP TABLE IF EXISTS osprey_test.big; \
         CREATE TABLE osprey_test.big (id INT PRIMARY KEY); \
         SET SESSION cte_max_recursion_depth = 20000; \
         INSERT INTO osprey_test.big \
           WITH RECURSIVE n AS (SELECT 1 AS v UNION ALL SELECT v + 1 FROM n WHERE v < 12000) \
           SELECT v FROM n"
            .into(),
        10,
    )
    .await
    .unwrap();

    let streams = StreamManager::default();
    let started = streams
        .start(
            my_profile(),
            "SELECT * FROM osprey_test.big ORDER BY id".into(),
            5000,
        )
        .await
        .unwrap();
    let p1 = streams.next(&started.stream_id).await.unwrap();
    assert_eq!(p1.rows.len(), 5000);
    assert!(!p1.done);

    let p2 = streams.next(&started.stream_id).await.unwrap();
    assert_eq!(p2.rows.len(), 5000);
    let p3 = streams.next(&started.stream_id).await.unwrap();
    assert_eq!(p3.rows.len(), 2000);
    assert!(p3.done);

    streams.stop(&started.stream_id).await;
}

/* --------------------------- TLS ----------------------------------- */

#[tokio::test]
async fn my_tls_require_connects_encrypted() {
    let mgr = SessionManager::default();
    let mut profile = my_profile();
    profile.tls = TlsMode::Require;
    let id = mgr.create_session(profile).await.unwrap();
    let out = mgr
        .execute(&id, "SHOW SESSION STATUS LIKE 'Ssl_cipher'".into(), 10)
        .await
        .unwrap();
    let cipher = out.result_sets[0].rows[0][1].clone();
    assert_ne!(cipher, serde_json::json!(""), "conexão deveria estar cifrada: {cipher:?}");
}

#[tokio::test]
async fn pg_tls_require_fails_cleanly_without_server_ssl() {
    // O container de teste não tem SSL habilitado: exigir TLS deve falhar
    // com erro de conexão claro, não travar nem conectar sem criptografia.
    let mgr = SessionManager::default();
    let mut profile = pg_profile();
    profile.tls = TlsMode::Require;
    let err = mgr.create_session(profile).await;
    assert!(matches!(err, Err(EngineError::Connect(_))), "{err:?}");
}

/* ------------------------- Túnel SSH ------------------------------- */

use beltran_lib::engine::types::SshConfig;

#[tokio::test]
async fn ssh_tunnel_unreachable_fails_cleanly() {
    let mgr = SessionManager::default();
    let mut profile = pg_profile();
    profile.ssh = Some(SshConfig {
        host: "127.0.0.1".into(),
        port: 1, // porta fechada: ssh sai com erro imediato
        user: "ninguem".into(),
    });
    let started = Instant::now();
    let err = mgr.create_session(profile).await;
    assert!(matches!(err, Err(EngineError::Connect(_))), "{err:?}");
    assert!(started.elapsed() < Duration::from_secs(15));
}

/* ------------------------- SQLite ---------------------------------- */

use beltran_lib::engine::driver;

#[tokio::test]
async fn sqlite_query_and_ddl() {
    let dir = std::env::temp_dir();
    let path = dir.join(format!("osprey_test_{}.db", uuid::Uuid::new_v4()));
    let profile = ConnectionProfile {
        driver: DriverKind::Sqlite,
        host: String::new(),
        port: 0,
        user: String::new(),
        password: String::new(),
        database: Some(path.to_string_lossy().into_owned()),
        tls: TlsMode::Disable,
        ssh: None,
        options: Default::default(),
        read_only: false,
    };
    let mut s = driver::connect(&profile).await.unwrap();
    let out = s
        .execute(
            "CREATE TABLE t (id INTEGER PRIMARY KEY, nome TEXT); \
             INSERT INTO t (nome) VALUES ('ana'),('bob'); \
             SELECT id, nome FROM t ORDER BY id",
            100,
        )
        .await
        .unwrap();
    let rs = out.result_sets.last().unwrap();
    assert_eq!(rs.columns.len(), 2);
    assert_eq!(rs.rows.len(), 2);
    assert_eq!(rs.rows[0][1], serde_json::json!("ana"));
    let _ = std::fs::remove_file(&path);
}
