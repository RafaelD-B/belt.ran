use std::time::Instant;

use async_trait::async_trait;
use mysql_async::prelude::*;
use mysql_async::{Conn, Opts, OptsBuilder, Row};

use super::driver::{CancelHandle, DbSession};
use super::types::{ColumnInfo, ColumnOrigin, ConnectionProfile, EngineError, QueryOutcome, ResultSet};

pub struct MySession {
    conn: Conn,
    /// Server-side connection id, captured at connect time so a cancel can
    /// issue KILL QUERY from a separate throwaway connection.
    conn_id: u32,
    opts: Opts,
    closed: bool,
}

pub(crate) fn build_opts(profile: &ConnectionProfile, host: &str, port: u16) -> Opts {
    use super::types::TlsMode;
    let mut builder = OptsBuilder::default()
        .ip_or_hostname(host.to_string())
        .tcp_port(port)
        .user(Some(profile.user.clone()))
        .pass(Some(profile.password.clone()))
        // Sempre TCP: sem isto o mysql_async consulta `@@socket` ao conectar em
        // 127.0.0.1 para reconectar via unix socket — o Doris não tem essa
        // variável (quebra o connect) e, com túnel SSH, o socket local seria
        // errado de qualquer jeito.
        .prefer_socket(false)
        .db_name(profile.database.clone());
    // Servidor antigo (MySQL ≤ 5.6 com old_passwords, ou conta com hash de 16 bytes) pede o
    // `mysql_old_password`, que o driver recusa por padrão por ser fraco. Só liberamos com a
    // opção explícita da conexão («Autenticação legada»): por padrão, recusar evita que um
    // intermediário force o protocolo fraco para colher um hash fácil de quebrar.
    if legacy_auth_enabled(profile) {
        builder = builder.secure_auth(false);
    }
    builder = match profile.tls {
        TlsMode::Disable => builder,
        // Criptografa aceitando certificado autoassinado (RDS/self-signed).
        TlsMode::Require => builder.ssl_opts(
            mysql_async::SslOpts::default()
                .with_danger_accept_invalid_certs(true)
                .with_danger_skip_domain_validation(true),
        ),
        TlsMode::VerifyFull => builder.ssl_opts(mysql_async::SslOpts::default()),
    };
    // Isolamento padrão da conexão como statement de init — o mysql_async o roda
    // em toda nova conexão (inclusive reconexão), então persiste sem esforço.
    let mut init: Vec<String> = Vec::new();
    if let Some(stmt) = super::isolation::set_statement(profile) {
        init.push(stmt);
    }
    // Somente leitura garantido pelo servidor, também como statement de init.
    if let Some(stmt) = super::isolation::read_only_statement(profile) {
        init.push(stmt.to_string());
    }
    if !init.is_empty() {
        builder = builder.init(init);
    }
    builder.into()
}

/** Opção «Autenticação legada» (`options.legacyAuth = "true"`) do formulário de conexão. */
pub(crate) fn legacy_auth_enabled(profile: &ConnectionProfile) -> bool {
    profile.options.get("legacyAuth").is_some_and(|v| v == "true")
}

impl MySession {
    pub async fn connect(profile: &ConnectionProfile) -> Result<Self, EngineError> {
        let (host, port) = super::tunnel::effective_endpoint(profile).await?;
        let opts = build_opts(profile, &host, port);
        let mut conn = Conn::new(opts.clone())
            .await
            .map_err(|e| EngineError::Connect(e.to_string()))?;
        let conn_id: u32 = conn
            .query_first("SELECT CONNECTION_ID()")
            .await
            .map_err(|e| EngineError::Connect(e.to_string()))?
            .unwrap_or(0);
        Ok(Self {
            conn,
            conn_id,
            opts,
            closed: false,
        })
    }
}

pub(crate) fn mysql_value_to_json(v: mysql_async::Value) -> serde_json::Value {
    use mysql_async::Value as V;
    match v {
        V::NULL => serde_json::Value::Null,
        V::Bytes(b) => match String::from_utf8(b) {
            Ok(s) => serde_json::Value::String(s),
            Err(e) => serde_json::Value::String(format!("0x{}", hex_lower(e.as_bytes()))),
        },
        V::Int(i) => serde_json::Value::String(i.to_string()),
        V::UInt(u) => serde_json::Value::String(u.to_string()),
        V::Float(f) => serde_json::Value::String(f.to_string()),
        V::Double(d) => serde_json::Value::String(d.to_string()),
        V::Date(y, m, d, hh, mm, ss, us) => serde_json::Value::String(if us > 0 {
            format!("{y:04}-{m:02}-{d:02} {hh:02}:{mm:02}:{ss:02}.{us:06}")
        } else if hh > 0 || mm > 0 || ss > 0 {
            format!("{y:04}-{m:02}-{d:02} {hh:02}:{mm:02}:{ss:02}")
        } else {
            format!("{y:04}-{m:02}-{d:02}")
        }),
        V::Time(neg, days, h, m, s, us) => {
            let sign = if neg { "-" } else { "" };
            let hours = days * 24 + h as u32;
            serde_json::Value::String(if us > 0 {
                format!("{sign}{hours:02}:{m:02}:{s:02}.{us:06}")
            } else {
                format!("{sign}{hours:02}:{m:02}:{s:02}")
            })
        }
    }
}

fn hex_lower(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[async_trait]
impl DbSession for MySession {
    async fn execute(&mut self, sql: &str, max_rows: usize) -> Result<QueryOutcome, EngineError> {
        let start = Instant::now();
        let mut qr = self
            .conn
            .query_iter(sql)
            .await
            .map_err(|e| map_mysql_err(e))?;

        let mut result_sets: Vec<ResultSet> = Vec::new();
        loop {
            let Some(mut stream) = qr.stream::<Row>().await.map_err(map_mysql_err)? else {
                break;
            };

            let mut columns: Vec<ColumnInfo> = Vec::new();
            let mut rows: Vec<Vec<serde_json::Value>> = Vec::new();
            let mut truncated = false;

            use futures::StreamExt;
            while let Some(row) = stream.next().await {
                let row = row.map_err(map_mysql_err)?;
                if columns.is_empty() {
                    columns = row
                        .columns_ref()
                        .iter()
                        .map(|c| ColumnInfo {
                            name: c.name_str().to_string(),
                            type_name: sql_type_name(
                                c.column_type(),
                                c.flags(),
                                c.character_set(),
                                c.column_length(),
                            ),
                        })
                        .collect();
                }
                if rows.len() >= max_rows {
                    truncated = true;
                    // Keep draining: the protocol requires consuming the set.
                    continue;
                }
                rows.push(row.unwrap().into_iter().map(mysql_value_to_json).collect());
            }

            drop(stream);
            let affected = if columns.is_empty() {
                Some(qr.affected_rows())
            } else {
                None
            };
            result_sets.push(ResultSet {
                columns,
                rows,
                truncated,
                affected_rows: affected,
            });
        }

        Ok(QueryOutcome {
            result_sets,
            elapsed_ms: start.elapsed().as_millis() as u64,
            messages: Vec::new(),
            reconnected: false,
        })
    }

    async fn ping(&mut self) -> Result<(), EngineError> {
        match self.conn.ping().await {
            Ok(()) => Ok(()),
            Err(e) => {
                self.closed = true;
                Err(EngineError::Query(e.to_string()))
            }
        }
    }

    fn is_closed(&self) -> bool {
        self.closed
    }

    fn cancel_handle(&self) -> Box<dyn CancelHandle> {
        Box::new(MyCancel {
            opts: self.opts.clone(),
            conn_id: self.conn_id,
        })
    }

    /// COM_STMT_PREPARE (não executa): cada coluna do resultado vem com `schema`, `org_table` e
    /// `org_name` — a tabela e a coluna físicas, mesmo com alias (`AS`) ou JOIN.
    async fn describe_columns(&mut self, sql: &str) -> Result<Option<Vec<Option<ColumnOrigin>>>, EngineError> {
        let stmt = self.conn.prep(sql.trim().trim_end_matches(';')).await.map_err(map_mysql_err)?;
        let origins = stmt
            .columns()
            .iter()
            .map(|c| {
                let table = c.org_table_str().to_string();
                let column = c.org_name_str().to_string();
                if table.is_empty() || column.is_empty() {
                    return None; // expressão, literal ou tabela derivada
                }
                let schema = c.schema_str().to_string();
                Some(ColumnOrigin { schema: (!schema.is_empty()).then_some(schema), table, column })
            })
            .collect();
        let _ = self.conn.close(stmt).await;
        Ok(Some(origins))
    }
}

pub(crate) fn map_mysql_err(e: mysql_async::Error) -> EngineError {
    let text = e.to_string();
    // ER_QUERY_INTERRUPTED (1317) is what KILL QUERY produces.
    if text.contains("1317") || text.to_lowercase().contains("interrupted") {
        EngineError::Cancelled
    } else {
        EngineError::Query(text)
    }
}

pub(crate) fn cancel_for(opts: Opts, conn_id: u32) -> Box<dyn CancelHandle> {
    Box::new(MyCancel { opts, conn_id })
}

struct MyCancel {
    opts: Opts,
    conn_id: u32,
}

#[async_trait]
impl CancelHandle for MyCancel {
    async fn cancel(&self) -> Result<(), EngineError> {
        let mut conn = Conn::new(self.opts.clone())
            .await
            .map_err(|e| EngineError::Internal(e.to_string()))?;
        conn.query_drop(format!("KILL QUERY {}", self.conn_id))
            .await
            .map_err(|e| EngineError::Internal(e.to_string()))?;
        let _ = conn.disconnect().await;
        Ok(())
    }
}

#[cfg(test)]
mod legacy_auth_tests {
    use super::*;
    use crate::engine::types::DriverKind;

    fn profile(opt: Option<&str>) -> ConnectionProfile {
        let mut options = std::collections::HashMap::new();
        if let Some(v) = opt {
            options.insert("legacyAuth".to_string(), v.to_string());
        }
        ConnectionProfile {
            driver: DriverKind::Mysql,
            host: "db".into(),
            port: 3306,
            user: "u".into(),
            password: "p".into(),
            database: None,
            tls: Default::default(),
            ssh: None,
            options,
            read_only: false,
        }
    }

    #[test]
    fn autenticacao_legada_desligada_por_padrao() {
        let p = profile(None);
        assert!(!legacy_auth_enabled(&p));
        assert!(build_opts(&p, "db", 3306).secure_auth());
        assert!(build_opts(&profile(Some("false")), "db", 3306).secure_auth());
    }

    #[test]
    fn autenticacao_legada_liga_com_a_opcao() {
        let p = profile(Some("true"));
        assert!(legacy_auth_enabled(&p));
        assert!(!build_opts(&p, "db", 3306).secure_auth());
    }
}


/// Tipo SQL legível a partir do metadado do protocolo (o enum `MYSQL_TYPE_*` diz `var_string`,
/// `long`, `string`… — nomes do fio, não do SQL). Usa as flags (unsigned/enum/set) e o charset
/// (63 = binário) para distinguir varchar×varbinary, text×blob, char×enum.
pub(crate) fn sql_type_name(
    ct: mysql_async::consts::ColumnType,
    flags: mysql_async::consts::ColumnFlags,
    charset: u16,
    length: u32,
) -> String {
    use mysql_async::consts::{ColumnFlags as F, ColumnType as T};
    let binary = charset == 63;
    let unsigned = flags.contains(F::UNSIGNED_FLAG);
    let int = |name: &str| if unsigned { format!("{name} unsigned") } else { name.to_string() };
    match ct {
        T::MYSQL_TYPE_TINY if length == 1 => "tinyint(1)".into(),
        T::MYSQL_TYPE_TINY => int("tinyint"),
        T::MYSQL_TYPE_SHORT => int("smallint"),
        T::MYSQL_TYPE_INT24 => int("mediumint"),
        T::MYSQL_TYPE_LONG => int("int"),
        T::MYSQL_TYPE_LONGLONG => int("bigint"),
        T::MYSQL_TYPE_DECIMAL | T::MYSQL_TYPE_NEWDECIMAL => "decimal".into(),
        T::MYSQL_TYPE_FLOAT => "float".into(),
        T::MYSQL_TYPE_DOUBLE => "double".into(),
        T::MYSQL_TYPE_BIT => "bit".into(),
        T::MYSQL_TYPE_DATE | T::MYSQL_TYPE_NEWDATE => "date".into(),
        T::MYSQL_TYPE_TIME | T::MYSQL_TYPE_TIME2 => "time".into(),
        T::MYSQL_TYPE_DATETIME | T::MYSQL_TYPE_DATETIME2 => "datetime".into(),
        T::MYSQL_TYPE_TIMESTAMP | T::MYSQL_TYPE_TIMESTAMP2 => "timestamp".into(),
        T::MYSQL_TYPE_YEAR => "year".into(),
        T::MYSQL_TYPE_JSON => "json".into(),
        T::MYSQL_TYPE_ENUM => "enum".into(),
        T::MYSQL_TYPE_SET => "set".into(),
        T::MYSQL_TYPE_GEOMETRY => "geometry".into(),
        T::MYSQL_TYPE_VECTOR => "vector".into(),
        T::MYSQL_TYPE_NULL => "null".into(),
        // ENUM/SET chegam como STRING com a flag; o resto é char/binary.
        T::MYSQL_TYPE_STRING if flags.contains(F::ENUM_FLAG) => "enum".into(),
        T::MYSQL_TYPE_STRING if flags.contains(F::SET_FLAG) => "set".into(),
        T::MYSQL_TYPE_STRING => (if binary { "binary" } else { "char" }).into(),
        T::MYSQL_TYPE_VARCHAR | T::MYSQL_TYPE_VAR_STRING => (if binary { "varbinary" } else { "varchar" }).into(),
        T::MYSQL_TYPE_TINY_BLOB | T::MYSQL_TYPE_MEDIUM_BLOB | T::MYSQL_TYPE_LONG_BLOB | T::MYSQL_TYPE_BLOB => {
            (if binary { "blob" } else { "text" }).into()
        }
        other => format!("{other:?}").trim_start_matches("MYSQL_TYPE_").to_lowercase(),
    }
}

#[cfg(test)]
mod type_name_tests {
    use super::sql_type_name;
    use mysql_async::consts::{ColumnFlags as F, ColumnType as T};

    #[test]
    fn nomes_do_sql_e_nao_do_protocolo() {
        let utf8 = 255;
        assert_eq!(sql_type_name(T::MYSQL_TYPE_VAR_STRING, F::empty(), utf8, 480), "varchar");
        assert_eq!(sql_type_name(T::MYSQL_TYPE_VAR_STRING, F::empty(), 63, 16), "varbinary");
        assert_eq!(sql_type_name(T::MYSQL_TYPE_STRING, F::empty(), utf8, 40), "char");
        assert_eq!(sql_type_name(T::MYSQL_TYPE_STRING, F::ENUM_FLAG, utf8, 32), "enum");
        assert_eq!(sql_type_name(T::MYSQL_TYPE_LONG, F::empty(), 63, 11), "int");
        assert_eq!(sql_type_name(T::MYSQL_TYPE_LONG, F::UNSIGNED_FLAG, 63, 10), "int unsigned");
        assert_eq!(sql_type_name(T::MYSQL_TYPE_LONGLONG, F::empty(), 63, 21), "bigint");
        assert_eq!(sql_type_name(T::MYSQL_TYPE_TINY, F::empty(), 63, 1), "tinyint(1)");
        assert_eq!(sql_type_name(T::MYSQL_TYPE_NEWDECIMAL, F::empty(), 63, 12), "decimal");
        assert_eq!(sql_type_name(T::MYSQL_TYPE_BLOB, F::empty(), utf8, 65535), "text");
        assert_eq!(sql_type_name(T::MYSQL_TYPE_BLOB, F::empty(), 63, 65535), "blob");
        assert_eq!(sql_type_name(T::MYSQL_TYPE_DATETIME, F::empty(), 63, 19), "datetime");
    }
}
