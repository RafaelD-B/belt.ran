use std::future::Future;
use std::time::Duration;

use async_trait::async_trait;

use super::types::{ColumnOrigin, ConnectionProfile, DriverKind, EngineError, QueryOutcome};

/// A live database session: one dedicated server connection.
/// Sessions are owned by a single tokio task, so `&mut self` is safe here —
/// per-session commands are serialized, distinct sessions run in parallel.
#[async_trait]
pub trait DbSession: Send {
    async fn execute(&mut self, sql: &str, max_rows: usize) -> Result<QueryOutcome, EngineError>;
    async fn ping(&mut self) -> Result<(), EngineError>;
    fn is_closed(&self) -> bool;
    /// Handle usable from another task to cancel the in-flight query
    /// server-side (pg cancel protocol / MySQL KILL QUERY).
    fn cancel_handle(&self) -> Box<dyn CancelHandle>;
    /// Origem (tabela.coluna) de cada coluna que `sql` devolveria, SEM executar o comando
    /// (prepare/describe). `None` = o engine não sabe dizer; `Some(v)` tem uma entrada por coluna,
    /// `None` na entrada = expressão/literal (não vem de coluna de tabela).
    async fn describe_columns(&mut self, _sql: &str) -> Result<Option<Vec<Option<ColumnOrigin>>>, EngineError> {
        Ok(None)
    }
}

#[async_trait]
pub trait CancelHandle: Send + Sync {
    async fn cancel(&self) -> Result<(), EngineError>;
}

/// Teto de espera para estabelecer uma conexão. Sem ele, um host inalcançável
/// (VPN caída, firewall que descarta pacotes) pendura a aba até o timeout do
/// sistema (~75 s no macOS), sem como cancelar.
pub(crate) const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

/// Aplica o teto de conexão a `fut`. Mongo, Kafka, MCP e SQLite ficam de fora:
/// têm tempos próprios (o MCP pode baixar o servidor via npx; SQLite é local).
pub(crate) async fn within_connect_limit<T>(
    profile: &ConnectionProfile,
    limit: Duration,
    fut: impl Future<Output = Result<T, EngineError>>,
) -> Result<T, EngineError> {
    if matches!(
        profile.driver,
        DriverKind::Mongodb | DriverKind::Kafka | DriverKind::Mcp | DriverKind::Sqlite
    ) {
        return fut.await;
    }
    match tokio::time::timeout(limit, fut).await {
        Ok(r) => r,
        Err(_) => Err(EngineError::Connect(format!(
            "timed out connecting to {}:{} after {} s — check the network, VPN or firewall",
            profile.host,
            profile.port,
            limit.as_secs()
        ))),
    }
}

pub async fn connect(profile: &ConnectionProfile) -> Result<Box<dyn DbSession>, EngineError> {
    connect_with_limit(profile, CONNECT_TIMEOUT).await
}

pub(crate) async fn connect_with_limit(
    profile: &ConnectionProfile,
    limit: Duration,
) -> Result<Box<dyn DbSession>, EngineError> {
    within_connect_limit(profile, limit, connect_unbounded(profile)).await
}

async fn connect_unbounded(profile: &ConnectionProfile) -> Result<Box<dyn DbSession>, EngineError> {
    match profile.driver {
        DriverKind::Postgres => Ok(Box::new(super::postgres::PgSession::connect(profile).await?)),
        // Doris fala o protocolo MySQL: mesma sessão/execute/cancel.
        DriverKind::Mysql | DriverKind::Doris => {
            Ok(Box::new(super::mysql::MySession::connect(profile).await?))
        }
        DriverKind::Sqlite => Ok(Box::new(super::sqlite::SqliteSession::connect(profile)?)),
        DriverKind::Sqlserver => {
            Ok(Box::new(super::sqlserver::MsSession::connect(profile).await?))
        }
        DriverKind::Clickhouse => {
            Ok(Box::new(super::clickhouse::ChSession::connect(profile).await?))
        }
        DriverKind::Mongodb => {
            Ok(Box::new(super::mongodb::MongoSession::connect(profile).await?))
        }
        DriverKind::Kafka => Ok(Box::new(super::kafka::KafkaSession::connect(profile).await?)),
        DriverKind::Mcp => Ok(Box::new(super::mcp::McpSession::connect(profile).await?)),
        DriverKind::Redis => Ok(Box::new(super::redis::RedisSession::connect(profile).await?)),
        DriverKind::Dynamodb => Ok(Box::new(super::dynamodb::DynamoSession::connect(profile).await?)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;
    use tokio::net::TcpListener;

    fn profile(driver: DriverKind, port: u16) -> ConnectionProfile {
        ConnectionProfile {
            driver,
            host: "127.0.0.1".into(),
            port,
            user: "u".into(),
            password: String::new(),
            database: None,
            tls: super::super::types::TlsMode::Disable,
            ssh: None,
            options: Default::default(),
            read_only: false,
        }
    }

    /// Servidor que aceita a conexão TCP e nunca fala o protocolo — como um host
    /// atrás de firewall/VPN que engole o handshake.
    async fn silent_server() -> (u16, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let h = tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((sock, _)) = listener.accept().await {
                held.push(sock); // segura aberto, sem responder
            }
        });
        (port, h)
    }

    #[tokio::test]
    async fn postgres_que_nao_responde_estoura_o_tempo() {
        let (port, server) = silent_server().await;
        let t0 = Instant::now();
        let r = connect_with_limit(&profile(DriverKind::Postgres, port), Duration::from_millis(300)).await;
        let msg = match r {
            Err(EngineError::Connect(m)) => m,
            Err(e) => panic!("erro inesperado: {e}"),
            Ok(_) => panic!("não deveria conectar"),
        };
        assert!(msg.contains("timed out"), "{msg}");
        assert!(msg.contains(&port.to_string()), "{msg}");
        assert!(t0.elapsed() < Duration::from_secs(3), "demorou {:?}", t0.elapsed());
        server.abort();
    }

    #[tokio::test]
    async fn mysql_e_redis_tambem_respeitam_o_teto() {
        let (port, server) = silent_server().await;
        for d in [DriverKind::Mysql, DriverKind::Redis] {
            let t0 = Instant::now();
            let r = connect_with_limit(&profile(d, port), Duration::from_millis(300)).await;
            assert!(matches!(r, Err(EngineError::Connect(_))), "{d:?}");
            assert!(t0.elapsed() < Duration::from_secs(3), "{d:?} demorou {:?}", t0.elapsed());
        }
        server.abort();
    }

    #[tokio::test]
    async fn drivers_com_tempo_proprio_ficam_fora_do_teto() {
        // Kafka/MCP/Mongo/SQLite não levam o teto genérico: o helper só repassa o futuro.
        for d in [DriverKind::Kafka, DriverKind::Mcp, DriverKind::Mongodb, DriverKind::Sqlite] {
            let p = profile(d, 1);
            let r = within_connect_limit(&p, Duration::from_millis(1), async {
                tokio::time::sleep(Duration::from_millis(50)).await;
                Ok::<_, EngineError>(7)
            })
            .await;
            assert_eq!(r.unwrap(), 7, "{d:?}");
        }
    }
}

/// Origem das colunas (`describe_columns`) contra servidores de verdade. Opt-in: só roda com
/// `BELTRAN_TEST_PG_PORT` / `BELTRAN_TEST_MY_PORT` apontando para um Postgres/MySQL local
/// (usuário postgres/root/sa, senha em `BELTRAN_TEST_PASSWORD`; SQL Server em `BELTRAN_TEST_MS_PORT`).
#[cfg(test)]
mod describe_columns_tests {
    use super::*;
    use crate::engine::types::{ColumnOrigin, TlsMode};

    fn local(driver: DriverKind, var: &str, user: &str) -> Option<ConnectionProfile> {
        let port = std::env::var(var).ok()?.parse().ok()?;
        Some(ConnectionProfile {
            driver,
            host: "127.0.0.1".into(),
            port,
            user: user.into(),
            password: std::env::var("BELTRAN_TEST_PASSWORD").unwrap_or_default(),
            database: None,
            tls: TlsMode::default(),
            ssh: None,
            options: Default::default(),
            read_only: false,
        })
    }

    fn origin(schema: &str, table: &str, column: &str) -> Option<ColumnOrigin> {
        Some(ColumnOrigin { schema: Some(schema.into()), table: table.into(), column: column.into() })
    }

    const JOIN: &str = "SELECT p.id, c.id AS cliente, p.total AS valor, c.nome, 1 + 1 AS conta \
                        FROM bt_pedidos p JOIN bt_clientes c ON c.id = p.cliente_id";

    #[tokio::test]
    async fn postgres_join_alias_e_expressao() {
        let Some(p) = local(DriverKind::Postgres, "BELTRAN_TEST_PG_PORT", "postgres") else { return };
        let mut s = connect(&p).await.unwrap();
        s.execute(
            "DROP TABLE IF EXISTS bt_pedidos, bt_clientes; \
             CREATE TABLE bt_clientes (id int PRIMARY KEY, nome text); \
             CREATE TABLE bt_pedidos (id int PRIMARY KEY, cliente_id int, total numeric);",
            10,
        )
        .await
        .unwrap();
        let got = s.describe_columns(&format!("{JOIN};")).await.unwrap().unwrap();
        assert_eq!(
            got,
            vec![
                origin("public", "bt_pedidos", "id"),
                origin("public", "bt_clientes", "id"),
                origin("public", "bt_pedidos", "total"),
                origin("public", "bt_clientes", "nome"),
                None,
            ]
        );
        s.execute("DROP TABLE bt_pedidos, bt_clientes", 10).await.unwrap();
    }

    #[tokio::test]
    async fn mysql_join_alias_e_expressao() {
        let Some(p) = local(DriverKind::Mysql, "BELTRAN_TEST_MY_PORT", "root") else { return };
        let mut s = connect(&p).await.unwrap();
        s.execute(
            "CREATE DATABASE IF NOT EXISTS bt; USE bt; DROP TABLE IF EXISTS bt_pedidos, bt_clientes; \
             CREATE TABLE bt_clientes (id int PRIMARY KEY, nome text); \
             CREATE TABLE bt_pedidos (id int PRIMARY KEY, cliente_id int, total decimal(10,2));",
            10,
        )
        .await
        .unwrap();
        let got = s.describe_columns(JOIN).await.unwrap().unwrap();
        assert_eq!(
            got,
            vec![
                origin("bt", "bt_pedidos", "id"),
                origin("bt", "bt_clientes", "id"),
                origin("bt", "bt_pedidos", "total"),
                origin("bt", "bt_clientes", "nome"),
                None,
            ]
        );
        s.execute("DROP DATABASE bt", 10).await.unwrap();
    }

    #[tokio::test]
    async fn sqlserver_join_alias_e_expressao() {
        let Some(p) = local(DriverKind::Sqlserver, "BELTRAN_TEST_MS_PORT", "sa") else { return };
        let mut s = connect(&p).await.unwrap();
        s.execute(
            "DROP TABLE IF EXISTS bt_pedidos, bt_clientes; \
             CREATE TABLE bt_clientes (id int PRIMARY KEY, nome nvarchar(50)); \
             CREATE TABLE bt_pedidos (id int PRIMARY KEY, cliente_id int, total decimal(10,2));",
            10,
        )
        .await
        .unwrap();
        // Aspas simples no comando: o describe escapa ao montar o @tsql.
        let sql = JOIN.replace("1 + 1 AS conta", "'x''y' AS conta");
        let got = s.describe_columns(&sql).await.unwrap().unwrap();
        assert_eq!(
            got,
            vec![
                origin("dbo", "bt_pedidos", "id"),
                origin("dbo", "bt_clientes", "id"),
                origin("dbo", "bt_pedidos", "total"),
                origin("dbo", "bt_clientes", "nome"),
                None,
            ]
        );
        s.execute("DROP TABLE bt_pedidos, bt_clientes", 10).await.unwrap();
    }
}
