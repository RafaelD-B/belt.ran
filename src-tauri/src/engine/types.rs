use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DriverKind {
    Postgres,
    Mysql,
    Sqlite,
    Sqlserver,
    Clickhouse,
    /// Apache Doris: fala o protocolo MySQL (FE na 9030), então reusa o driver
    /// MySQL na conexão/execute/stream — só catálogo/dialeto/sessão mudam na UI.
    Doris,
    /// MongoDB: documento/NoSQL. Driver próprio; a "query" é `db.coll.find(…)`.
    Mongodb,
    /// Apache Kafka: streaming de eventos. "Conexão" = cluster; a "query" é
    /// `topics` / `consume <topico>` e cada mensagem vira uma linha.
    Kafka,
    /// MCP (Model Context Protocol): "conexão" = servidor MCP (stdio ou HTTP).
    /// Fonte de dados via Tools/Resources/Prompts; a "query" é `tools` /
    /// `call <tool> {…}` / `resources` / `read <uri>`. JSON-RPC 2.0.
    Mcp,
    /// Redis: chave/valor. "Conexão" = servidor Redis (RESP); a "query" é um
    /// comando por linha (`GET k`, `HGETALL h`) e `view <key>` é type-aware.
    Redis,
    /// DynamoDB (AWS): serviço HTTP com auth SigV4. A "query" é uma DSL
    /// (`tables`/`scan`) + PartiQL (`SELECT/INSERT/UPDATE/DELETE`).
    Dynamodb,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TlsMode {
    /// Sem TLS (comportamento clássico de rede interna).
    #[default]
    Disable,
    /// TLS obrigatório, aceita certificado autoassinado (semântica do
    /// sslmode=require do libpq).
    Require,
    /// TLS com verificação completa de CA e hostname.
    VerifyFull,
}

/// Túnel SSH via cliente `ssh` do sistema (chaves/agente do usuário;
/// BatchMode — sem senha interativa).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SshConfig {
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    pub user: String,
}

fn default_ssh_port() -> u16 {
    22
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionProfile {
    pub driver: DriverKind,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: String,
    pub database: Option<String>,
    #[serde(default)]
    pub tls: TlsMode,
    #[serde(default)]
    pub ssh: Option<SshConfig>,
    /// Atributos específicos do driver (Kafka saslMechanism/security, Mongo authSource…).
    #[serde(default)]
    pub options: std::collections::HashMap<String, String>,
    /// Somente leitura: além da guarda de texto do app, a SESSÃO abre em modo
    /// read-only no próprio banco quando o engine suporta (Postgres, MySQL,
    /// SQLite, ClickHouse) — ver engine/isolation.rs::read_only_statement.
    #[serde(default, rename = "readOnly")]
    pub read_only: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ColumnInfo {
    pub name: String,
    pub type_name: String,
}

/// De onde vem uma coluna do resultado: tabela e coluna de verdade, segundo o
/// próprio servidor (metadado do protocolo, não parse de SQL). É o que permite
/// editar o grid de um SELECT com JOIN sem errar a tabela do UPDATE.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ColumnOrigin {
    pub schema: Option<String>,
    pub table: String,
    pub column: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ResultSet {
    pub columns: Vec<ColumnInfo>,
    pub rows: Vec<Vec<serde_json::Value>>,
    pub truncated: bool,
    pub affected_rows: Option<u64>,
}

/// Página de um resultado em streaming (grid com scroll infinito).
#[derive(Debug, Clone, Serialize)]
pub struct StreamPage {
    pub columns: Vec<ColumnInfo>,
    pub rows: Vec<Vec<serde_json::Value>>,
    /// true quando o servidor não tem mais linhas.
    pub done: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct QueryOutcome {
    pub result_sets: Vec<ResultSet>,
    pub elapsed_ms: u64,
    /// Non-fatal notices emitted by the server (e.g. RAISE NOTICE).
    pub messages: Vec<String>,
    /// True when the session had to transparently reconnect before running.
    pub reconnected: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum EngineError {
    #[error("connection failed: {0}")]
    Connect(String),
    #[error("query error: {0}")]
    Query(String),
    #[error("query cancelled")]
    Cancelled,
    #[error("session not found")]
    SessionNotFound,
    #[error("{0}")]
    Internal(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn driver_serializa_em_minusculas() {
        assert_eq!(serde_json::to_string(&DriverKind::Postgres).unwrap(), "\"postgres\"");
        assert_eq!(serde_json::to_string(&DriverKind::Dynamodb).unwrap(), "\"dynamodb\"");
        assert_eq!(serde_json::to_string(&DriverKind::Sqlserver).unwrap(), "\"sqlserver\"");
    }

    #[test]
    fn driver_le_todos_os_engines() {
        for n in ["postgres", "mysql", "sqlite", "sqlserver", "clickhouse", "doris", "mongodb", "kafka", "mcp", "redis", "dynamodb"] {
            let d: DriverKind = serde_json::from_str(&format!("\"{n}\"")).unwrap();
            assert_eq!(serde_json::to_string(&d).unwrap(), format!("\"{n}\""));
        }
    }

    #[test]
    fn driver_desconhecido_e_recusado() {
        assert!(serde_json::from_str::<DriverKind>("\"oracle\"").is_err());
    }

    #[test]
    fn tls_padrao_e_desligado() {
        assert_eq!(TlsMode::default(), TlsMode::Disable);
        assert_eq!(serde_json::from_str::<TlsMode>("\"verifyfull\"").unwrap(), TlsMode::VerifyFull);
        assert_eq!(serde_json::from_str::<TlsMode>("\"require\"").unwrap(), TlsMode::Require);
    }

    #[test]
    fn perfil_minimo_usa_defaults() {
        let p: ConnectionProfile = serde_json::from_str(
            r#"{"driver":"mysql","host":"h","port":3306,"user":"u","password":"p","database":null}"#,
        )
        .unwrap();
        assert_eq!(p.tls, TlsMode::Disable);
        assert!(p.ssh.is_none());
        assert!(p.options.is_empty());
        assert!(!p.read_only);
    }

    #[test]
    fn read_only_vem_como_readonly_camel() {
        let p: ConnectionProfile = serde_json::from_str(
            r#"{"driver":"postgres","host":"h","port":1,"user":"u","password":"p","database":"d","readOnly":true}"#,
        )
        .unwrap();
        assert!(p.read_only);
        assert_eq!(p.database.as_deref(), Some("d"));
    }

    #[test]
    fn ssh_tem_porta_padrao_22() {
        let s: SshConfig = serde_json::from_str(r#"{"host":"b","user":"u"}"#).unwrap();
        assert_eq!(s.port, 22);
    }
}
