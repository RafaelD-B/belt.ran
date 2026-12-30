// Integração do driver SQL Server contra o container `beltran-mssql`
// (porta 11433, sa/Beltran!2024). Requer o container de pé:
//   docker run -d --name beltran-mssql -e ACCEPT_EULA=Y \
//     -e 'MSSQL_SA_PASSWORD=Beltran!2024' -p 11433:1433 \
//     mcr.microsoft.com/mssql/server:2022-latest

use std::sync::Arc;
use std::time::{Duration, Instant};

use beltran_lib::engine::session::SessionManager;
use beltran_lib::engine::types::{ConnectionProfile, DriverKind, TlsMode};

fn ms_profile() -> ConnectionProfile {
    ConnectionProfile {
        driver: DriverKind::Sqlserver,
        host: "127.0.0.1".into(),
        port: 11433,
        user: "sa".into(),
        password: "Beltran!2024".into(),
        database: None,
        tls: TlsMode::Require,
        ssh: None,
        options: Default::default(),
        read_only: false,
    }
}

#[tokio::test]
async fn ms_select_and_types() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(ms_profile()).await.expect("connect");
    let out = mgr
        .execute(
            &id,
            "SELECT 42 AS n, 'oi' AS s, CAST(1 AS bit) AS b, CAST('2024-01-02' AS date) AS d"
                .into(),
            100,
        )
        .await
        .expect("query");
    assert_eq!(out.result_sets.len(), 1);
    let rs = &out.result_sets[0];
    assert_eq!(rs.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), vec!["n", "s", "b", "d"]);
    assert_eq!(rs.rows[0][0], serde_json::json!("42"));
    assert_eq!(rs.rows[0][1], serde_json::json!("oi"));
    assert_eq!(rs.rows[0][2], serde_json::json!("true"));
    assert_eq!(rs.rows[0][3], serde_json::json!("2024-01-02"));
}

#[tokio::test]
async fn ms_isolation_padrao_da_conexao() {
    // options["isolation"] = serializable → o driver aplica SET TRANSACTION
    // ISOLATION LEVEL ao conectar; a sessão deve reportar o nível 4.
    let mut options = std::collections::HashMap::new();
    options.insert("isolation".to_string(), "serializable".to_string());
    let profile = ConnectionProfile { options, ..ms_profile() };

    let mgr = SessionManager::default();
    let id = mgr.create_session(profile).await.expect("connect");
    let out = mgr
        .execute(
            &id,
            "SELECT transaction_isolation_level FROM sys.dm_exec_sessions WHERE session_id = @@SPID"
                .into(),
            10,
        )
        .await
        .expect("query");
    // transaction_isolation_level: 4 = SERIALIZABLE (ReadUncommitted=1 … Snapshot=5).
    assert_eq!(out.result_sets[0].rows[0][0], serde_json::json!("4"), "isolamento efetivo");
}

#[tokio::test]
async fn ms_multi_statement() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(ms_profile()).await.expect("connect");
    let out = mgr
        .execute(&id, "SELECT 1 AS x; SELECT 'a' AS a, 'b' AS b".into(), 100)
        .await
        .expect("query");
    assert_eq!(out.result_sets.len(), 2);
    assert_eq!(out.result_sets[0].columns[0].name, "x");
    assert_eq!(out.result_sets[1].rows[0][1], serde_json::json!("b"));
}

#[tokio::test]
async fn ms_cancel_stops_long_query() {
    let mgr = Arc::new(SessionManager::default());
    let id = mgr.create_session(ms_profile()).await.expect("connect");
    let m2 = Arc::clone(&mgr);
    let id2 = id.clone();
    let start = Instant::now();
    let exec = tokio::spawn(async move {
        m2.execute(&id2, "WAITFOR DELAY '00:00:10'; SELECT 1 AS x".into(), 10)
            .await
    });
    tokio::time::sleep(Duration::from_millis(900)).await;
    mgr.cancel(&id).await.ok(); // KILL <spid> numa conexão nova
    let result = exec.await.expect("join");
    assert!(result.is_err(), "esperava erro (query cancelada), veio {result:?}");
    assert!(
        start.elapsed() < Duration::from_secs(6),
        "cancelamento demorou demais: {:?}",
        start.elapsed()
    );
}

#[tokio::test]
async fn ms_streaming_pages() {
    use beltran_lib::engine::stream::StreamManager;
    // gera 250 linhas via CTE recursiva
    let sql = "WITH n AS (SELECT 1 AS i UNION ALL SELECT i+1 FROM n WHERE i < 250) \
               SELECT i FROM n OPTION (MAXRECURSION 0)";
    let streams = StreamManager::default();
    let started = streams
        .start(ms_profile(), sql.into(), 100)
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
    assert!(pages >= 3, "esperava paginar (>=3 páginas), veio {pages}");
}

/// O plano (showplan XML) volta como texto na primeira coluna — é o que `runSqlServerPlan` (front) consome.
#[tokio::test]
async fn ms_showplan_xml_estimado_e_real() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(ms_profile()).await.expect("connect");
    mgr.execute(&id, "SET SHOWPLAN_XML ON".into(), 10).await.expect("on");
    let out = mgr.execute(&id, "SELECT name FROM sys.objects WHERE object_id < 100".into(), 100).await.expect("plan");
    mgr.execute(&id, "SET SHOWPLAN_XML OFF".into(), 10).await.expect("off");
    let cell = out.result_sets[0].rows[0][0].as_str().expect("xml como texto");
    assert!(cell.trim_start().starts_with("<ShowPlanXML"), "{cell}");
    assert!(cell.contains("RelOp"));

    mgr.execute(&id, "SET STATISTICS XML ON".into(), 10).await.expect("on");
    let out = mgr.execute(&id, "SELECT name FROM sys.objects WHERE object_id < 100".into(), 100).await.expect("real");
    mgr.execute(&id, "SET STATISTICS XML OFF".into(), 10).await.expect("off");
    let last = out.result_sets.last().unwrap().rows[0][0].as_str().unwrap().to_string();
    assert!(last.trim_start().starts_with("<ShowPlanXML"), "{} sets; ultimo={last:?}; cols={:?}", out.result_sets.len(), out.result_sets.iter().map(|r| (r.columns.iter().map(|c| c.name.clone()).collect::<Vec<_>>(), r.rows.len())).collect::<Vec<_>>());
    assert!(last.contains("ActualRows"), "plano real traz linhas reais");
    assert!(last.contains("ActualLogicalReads"), "plano real traz leituras lógicas (SQL Server 2016 SP1+)");
    // a sessão voltou ao normal
    let r = mgr.execute(&id, "SELECT 7 AS n".into(), 10).await.expect("normal");
    assert_eq!(r.result_sets[0].rows[0][0], serde_json::json!("7"));
}
