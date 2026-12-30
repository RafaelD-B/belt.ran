// Somente leitura garantido PELO BANCO (defesa em profundidade): uma sessão de
// perfil `read_only` recusa escrita mesmo quando a guarda de texto seria
// contornada — ex.: `WITH d AS (DELETE …) SELECT …`, cujo 1º token é WITH.
// Os comandos aqui vão direto ao driver (SessionManager), sem a guarda.
//
// Requer (como tests/engine.rs e tests/clickhouse.rs):
//   osprey-pg  127.0.0.1:15432  postgres/osprey
//   osprey-my  127.0.0.1:13306  root/osprey
//   beltran-ch 127.0.0.1:18123  default/beltran

use beltran_lib::engine::session::SessionManager;
use beltran_lib::engine::types::{ConnectionProfile, DriverKind, TlsMode};

fn profile(driver: DriverKind, port: u16, user: &str, pw: &str, db: Option<&str>, read_only: bool) -> ConnectionProfile {
    ConnectionProfile {
        driver,
        host: "127.0.0.1".into(),
        port,
        user: user.into(),
        password: pw.into(),
        database: db.map(Into::into),
        tls: TlsMode::Disable,
        ssh: None,
        options: Default::default(),
        read_only,
    }
}

/// Prepara a tabela com uma sessão normal; tenta a brecha numa sessão read-only.
async fn assert_db_blocks(rw: ConnectionProfile, ro: ConnectionProfile, setup: &[&str], attacks: &[&str], read: &str) {
    let m = SessionManager::default();
    let w = m.create_session(rw).await.expect("sessão normal");
    for s in setup {
        m.execute(&w, (*s).into(), 10).await.unwrap_or_else(|e| panic!("setup «{s}»: {e}"));
    }
    let r = m.create_session(ro).await.expect("sessão read-only");
    m.execute(&r, read.into(), 10).await.expect("leitura deve passar numa sessão read-only");
    for a in attacks {
        let err = match m.execute(&r, (*a).into(), 10).await {
            Ok(_) => panic!("o BANCO deveria recusar numa sessão read-only: «{a}»"),
            Err(e) => e.to_string(),
        };
        // Tem que ser a recusa de somente-leitura do servidor — não um erro qualquer.
        let low = err.to_lowercase();
        assert!(
            low.contains("read-only") || low.contains("read only") || low.contains("readonly"),
            "«{a}» falhou, mas não por somente-leitura: {err}"
        );
    }
    // nada foi apagado
    let o = m.execute(&w, read.into(), 10).await.unwrap();
    assert_eq!(o.result_sets[0].rows.len(), 2, "as linhas continuam lá");
}

#[tokio::test]
async fn postgres_sessao_read_only_recusa_cte_com_delete() {
    let rw = profile(DriverKind::Postgres, 15432, "postgres", "osprey", Some("postgres"), false);
    let ro = ConnectionProfile { read_only: true, ..rw.clone() };
    assert_db_blocks(
        rw,
        ro,
        &["DROP TABLE IF EXISTS ro_probe", "CREATE TABLE ro_probe(id int)", "INSERT INTO ro_probe VALUES (1),(2)"],
        &[
            "WITH d AS (DELETE FROM ro_probe RETURNING *) SELECT * FROM d",
            "SELECT * INTO ro_probe_copy FROM ro_probe",
            "UPDATE ro_probe SET id = 3",
        ],
        "SELECT * FROM ro_probe",
    )
    .await;
}

#[tokio::test]
async fn mysql_sessao_read_only_recusa_escrita() {
    let rw = profile(DriverKind::Mysql, 13306, "root", "osprey", None, false);
    let ro = ConnectionProfile { read_only: true, ..rw.clone() };
    assert_db_blocks(
        rw,
        ro,
        &["CREATE DATABASE IF NOT EXISTS ro_db", "DROP TABLE IF EXISTS ro_db.ro_probe", "CREATE TABLE ro_db.ro_probe(id int)", "INSERT INTO ro_db.ro_probe VALUES (1),(2)"],
        &["DELETE FROM ro_db.ro_probe", "UPDATE ro_db.ro_probe SET id = 3"],
        "SELECT * FROM ro_db.ro_probe",
    )
    .await;
}

#[tokio::test]
async fn sqlite_sessao_read_only_recusa_escrita() {
    let path = std::env::temp_dir().join(format!("beltran-ro-{}.db", uuid::Uuid::new_v4()));
    let p = path.to_string_lossy().to_string();
    let rw = profile(DriverKind::Sqlite, 0, "", "", Some(&p), false);
    let ro = ConnectionProfile { read_only: true, ..rw.clone() };
    assert_db_blocks(
        rw,
        ro,
        &["CREATE TABLE ro_probe(id int)", "INSERT INTO ro_probe VALUES (1),(2)"],
        &["WITH d AS (SELECT 1) DELETE FROM ro_probe", "UPDATE ro_probe SET id = 3"],
        "SELECT * FROM ro_probe",
    )
    .await;
    let _ = std::fs::remove_file(path);
}

#[tokio::test]
async fn clickhouse_sessao_read_only_recusa_escrita() {
    let rw = profile(DriverKind::Clickhouse, 18123, "default", "beltran", None, false);
    let ro = ConnectionProfile { read_only: true, ..rw.clone() };
    assert_db_blocks(
        rw,
        ro,
        &["DROP TABLE IF EXISTS default.ro_probe", "CREATE TABLE default.ro_probe(id Int32) ENGINE = Memory", "INSERT INTO default.ro_probe VALUES (1),(2)"],
        &["INSERT INTO default.ro_probe VALUES (3)", "TRUNCATE TABLE default.ro_probe", "DROP TABLE default.ro_probe"],
        "SELECT * FROM default.ro_probe",
    )
    .await;
}
