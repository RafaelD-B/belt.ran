// Integração: a troca de banco é por SESSÃO (PostgreSQL e SQL Server) e a reconexão automática volta ao
// MESMO banco. O app troca de banco abrindo uma sessão nova com `database` = o escolhido (ver
// `useTabConnect::switchDatabase`); estes testes provam que o driver respeita isso. Requer:
//   PostgreSQL (porta 25488, admin/adminpw, bancos a, b e c):
//     docker run -d --name beltran-dbsw-pg -p 25488:5432 -e POSTGRES_USER=admin \
//       -e POSTGRES_PASSWORD=adminpw -e POSTGRES_DB=a postgres:16-alpine
//     docker exec -e PGPASSWORD=adminpw beltran-dbsw-pg psql -U admin -d a -c 'create database b' -c 'create database c'
//   SQL Server: o container `beltran-mssql` (ver tests/sqlserver.rs) com os bancos sw_a e sw_b:
//     sqlcmd -S localhost -U sa -P 'Beltran!2024' -C -Q "create database sw_a; create database sw_b"

use beltran_lib::engine::session::SessionManager;
use beltran_lib::engine::types::{ConnectionProfile, DriverKind, TlsMode};

fn pg(db: Option<&str>) -> ConnectionProfile {
    ConnectionProfile { driver: DriverKind::Postgres, host: "127.0.0.1".into(), port: 25488, user: "admin".into(), password: "adminpw".into(),
        database: db.map(Into::into), tls: TlsMode::Disable, ssh: None, options: Default::default(), read_only: false }
}
fn ms(db: Option<&str>) -> ConnectionProfile {
    ConnectionProfile { driver: DriverKind::Sqlserver, host: "127.0.0.1".into(), port: 11433, user: "sa".into(), password: "Beltran!2024".into(),
        database: db.map(Into::into), tls: TlsMode::Require, ssh: None, options: Default::default(), read_only: false }
}
async fn one(m: &SessionManager, id: &str, sql: &str) -> (String, bool) {
    let out = m.execute(id, sql.into(), 10).await.expect("query");
    (out.result_sets[0].rows[0][0].as_str().unwrap().to_string(), out.reconnected)
}

#[tokio::test]
async fn postgres_cada_sessao_no_seu_banco_e_reconecta_no_mesmo() {
    let m = SessionManager::default();
    let a = m.create_session(pg(Some("a"))).await.unwrap();
    let b = m.create_session(pg(Some("b"))).await.unwrap();
    let none = m.create_session(pg(None)).await.unwrap();
    assert_eq!(one(&m, &a, "select current_database()").await.0, "a");
    assert_eq!(one(&m, &b, "select current_database()").await.0, "b");
    assert_eq!(one(&m, &none, "select current_database()").await.0, "postgres", "sem banco no perfil = «postgres»");
    // as sessões são independentes: o banco de uma não vaza para a outra
    assert_eq!(one(&m, &a, "select current_database()").await.0, "a");
    // derruba a conexão do servidor: a próxima query reconecta, e tem de ser NO MESMO banco
    let killer = m.create_session(pg(Some("a"))).await.unwrap();
    let pid = one(&m, &b, "select pg_backend_pid()::text").await.0;
    m.execute(&killer, format!("select pg_terminate_backend({pid})"), 10).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    let (db, reconnected) = one(&m, &b, "select current_database()").await;
    assert_eq!(db, "b", "reconexão voltou ao banco da sessão (reconnected={reconnected})");
    // «SET search_path»/transação não sobrevivem, mas o banco sim — e `\c`/USE não existem no PG
    assert!(m.execute(&a, "USE b".into(), 10).await.is_err(), "USE não existe no PostgreSQL");
    assert_eq!(one(&m, &a, "select current_database()").await.0, "a");
}

#[tokio::test]
async fn sqlserver_cada_sessao_no_seu_banco() {
    let m = SessionManager::default();
    let a = m.create_session(ms(Some("sw_a"))).await.unwrap();
    let b = m.create_session(ms(Some("sw_b"))).await.unwrap();
    assert_eq!(one(&m, &a, "select db_name()").await.0, "sw_a");
    assert_eq!(one(&m, &b, "select db_name()").await.0, "sw_b");
    // USE na sessão muda o contexto dela (e só dela)
    m.execute(&a, "USE sw_b".into(), 10).await.unwrap();
    assert_eq!(one(&m, &a, "select db_name()").await.0, "sw_b");
    assert_eq!(one(&m, &b, "select db_name()").await.0, "sw_b");
}
