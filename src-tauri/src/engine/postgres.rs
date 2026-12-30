use std::sync::Arc;
use std::time::Instant;

use async_trait::async_trait;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use tokio_postgres::{Client, NoTls, SimpleQueryMessage};
use tokio_postgres_rustls::MakeRustlsConnect;

use super::driver::{CancelHandle, DbSession};
use super::types::{
    ColumnInfo, ColumnOrigin, ConnectionProfile, EngineError, QueryOutcome, ResultSet, TlsMode,
};

pub struct PgSession {
    client: Client,
    tls: TlsMode,
}

/// Aceita qualquer certificado do servidor, mas ainda valida a assinatura do
/// handshake — semântica do `sslmode=require` do libpq (criptografa sem
/// autenticar a CA; cobre RDS/self-signed sem instalar certificados).
#[derive(Debug)]
struct AcceptAnyCert(Arc<rustls::crypto::CryptoProvider>);

impl rustls::client::danger::ServerCertVerifier for AcceptAnyCert {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

pub(crate) fn rustls_config(mode: TlsMode) -> Result<rustls::ClientConfig, EngineError> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(Arc::clone(&provider))
        .with_safe_default_protocol_versions()
        .map_err(|e| EngineError::Connect(e.to_string()))?;
    let config = match mode {
        TlsMode::VerifyFull => {
            let mut roots = rustls::RootCertStore::empty();
            for cert in rustls_native_certs::load_native_certs().certs {
                let _ = roots.add(cert);
            }
            builder.with_root_certificates(roots).with_no_client_auth()
        }
        _ => builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(AcceptAnyCert(provider)))
            .with_no_client_auth(),
    };
    Ok(config)
}

/// Mensagem de erro COMPLETA. O `Display` do tokio-postgres devolve só a
/// categoria ("db error"); a causa real (ex.: `database "x" does not exist`,
/// `password authentication failed`, `connection refused`) fica na cadeia de
/// `source()`. Concatena tudo para o usuário saber o que aconteceu.
fn full_error<E: std::error::Error>(e: &E) -> String {
    let mut msg = e.to_string();
    let mut src = e.source();
    while let Some(s) = src {
        let sm = s.to_string();
        if !sm.is_empty() && !msg.contains(&sm) {
            msg.push_str(": ");
            msg.push_str(&sm);
        }
        src = s.source();
    }
    msg
}

/// Abre uma conexão e põe o driver de socket numa task própria.
/// Usada pela sessão normal e pelas conexões dedicadas de streaming.
pub(crate) async fn connect_raw(profile: &ConnectionProfile) -> Result<Client, EngineError> {
    let (host, port) = super::tunnel::effective_endpoint(profile).await?;
    let mut config = tokio_postgres::Config::new();
    config
        .host(&host)
        .port(port)
        .user(&profile.user)
        .password(&profile.password)
        .application_name("Beltran");
    config.dbname(profile.database.as_deref().unwrap_or("postgres"));

    let client = match profile.tls {
        TlsMode::Disable => {
            let (client, connection) = config
                .connect(NoTls)
                .await
                .map_err(|e| EngineError::Connect(full_error(&e)))?;
            tokio::spawn(async move {
                let _ = connection.await;
            });
            client
        }
        mode => {
            config.ssl_mode(tokio_postgres::config::SslMode::Require);
            let tls = MakeRustlsConnect::new(rustls_config(mode)?);
            let (client, connection) = config
                .connect(tls)
                .await
                .map_err(|e| EngineError::Connect(full_error(&e)))?;
            tokio::spawn(async move {
                let _ = connection.await;
            });
            client
        }
    };

    // Isolamento padrão da conexão (persistido no perfil), reaplicado a cada
    // connect — inclusive nas conexões de streaming e nas reconexões.
    if let Some(stmt) = super::isolation::set_statement(profile) {
        client.batch_execute(&stmt).await.map_err(map_pg_err)?;
    }
    // Somente leitura garantido pelo servidor (reaplicado em toda reconexão).
    if let Some(stmt) = super::isolation::read_only_statement(profile) {
        client.batch_execute(stmt).await.map_err(map_pg_err)?;
    }

    Ok(client)
}

pub(crate) fn map_pg_err(e: tokio_postgres::Error) -> EngineError {
    if e.code().map(|c| c.code()) == Some("57014") {
        EngineError::Cancelled
    } else if let Some(db) = e.as_db_error() {
        // O Postgres manda DETAIL e HINT muito úteis (ex.: "talvez você quis a
        // coluna x") — que antes a gente descartava. Anexa quando existirem.
        let mut msg = db.message().to_string();
        if let Some(d) = db.detail() {
            msg.push_str(&format!("\nDetalhe: {d}"));
        }
        if let Some(h) = db.hint() {
            msg.push_str(&format!("\nServer hint: {h}"));
        }
        EngineError::Query(msg)
    } else {
        EngineError::Query(e.to_string())
    }
}

pub(crate) fn cancel_from_client(client: &Client, tls: TlsMode) -> Box<dyn CancelHandle> {
    Box::new(PgCancel {
        token: client.cancel_token(),
        tls,
    })
}

/// Converte a resposta do protocolo simples em result sets.
pub(crate) fn collect_result_sets(
    messages: Vec<SimpleQueryMessage>,
    max_rows: usize,
) -> Vec<ResultSet> {
    let mut result_sets: Vec<ResultSet> = Vec::new();
    let mut current: Option<ResultSet> = None;

    for msg in messages {
        match msg {
            SimpleQueryMessage::RowDescription(cols) => {
                if let Some(rs) = current.take() {
                    result_sets.push(rs);
                }
                current = Some(ResultSet {
                    columns: cols
                        .iter()
                        .map(|c| ColumnInfo {
                            name: c.name().to_string(),
                            type_name: String::new(),
                        })
                        .collect(),
                    rows: Vec::new(),
                    truncated: false,
                    affected_rows: None,
                });
            }
            SimpleQueryMessage::Row(row) => {
                if let Some(rs) = current.as_mut() {
                    if rs.rows.len() >= max_rows {
                        rs.truncated = true;
                        continue;
                    }
                    let values = (0..row.len())
                        .map(|i| match row.get(i) {
                            Some(v) => serde_json::Value::String(v.to_string()),
                            None => serde_json::Value::Null,
                        })
                        .collect();
                    rs.rows.push(values);
                }
            }
            SimpleQueryMessage::CommandComplete(affected) => {
                match current.take() {
                    Some(rs) => result_sets.push(rs),
                    // Statement sem linhas (INSERT/UPDATE/DDL): expõe a
                    // contagem de linhas afetadas como result set próprio.
                    None => result_sets.push(ResultSet {
                        columns: Vec::new(),
                        rows: Vec::new(),
                        truncated: false,
                        affected_rows: Some(affected),
                    }),
                }
            }
            _ => {}
        }
    }
    if let Some(rs) = current.take() {
        result_sets.push(rs);
    }
    result_sets
}

impl PgSession {
    pub async fn connect(profile: &ConnectionProfile) -> Result<Self, EngineError> {
        Ok(Self {
            client: connect_raw(profile).await?,
            tls: profile.tls,
        })
    }
}

#[async_trait]
impl DbSession for PgSession {
    async fn execute(&mut self, sql: &str, max_rows: usize) -> Result<QueryOutcome, EngineError> {
        let start = Instant::now();
        // simple_query (protocolo texto) executa scripts multi-statement e
        // devolve todos os result sets.
        let messages = self.client.simple_query(sql).await.map_err(map_pg_err)?;

        Ok(QueryOutcome {
            result_sets: collect_result_sets(messages, max_rows),
            elapsed_ms: start.elapsed().as_millis() as u64,
            messages: Vec::new(),
            reconnected: false,
        })
    }

    async fn ping(&mut self) -> Result<(), EngineError> {
        self.client
            .simple_query("SELECT 1")
            .await
            .map(|_| ())
            .map_err(|e| EngineError::Query(e.to_string()))
    }

    fn is_closed(&self) -> bool {
        self.client.is_closed()
    }

    fn cancel_handle(&self) -> Box<dyn CancelHandle> {
        cancel_from_client(&self.client, self.tls)
    }

    /// `prepare` (Parse/Describe, não executa): o RowDescription do protocolo estendido traz o
    /// OID da tabela e o nº do atributo de cada coluna; o catálogo traduz para schema.tabela.coluna.
    async fn describe_columns(&mut self, sql: &str) -> Result<Option<Vec<Option<ColumnOrigin>>>, EngineError> {
        let stmt = self.client.prepare(sql.trim().trim_end_matches(';')).await.map_err(map_pg_err)?;
        let keys: Vec<Option<(u32, i16)>> = stmt
            .columns()
            .iter()
            .map(|c| match (c.table_oid(), c.column_id()) {
                (Some(oid), Some(att)) if oid != 0 && att > 0 => Some((oid, att)),
                _ => None,
            })
            .collect();
        drop(stmt);
        let mut oids: Vec<u32> = keys.iter().flatten().map(|(o, _)| *o).collect();
        oids.sort_unstable();
        oids.dedup();
        if oids.is_empty() {
            return Ok(Some(vec![None; keys.len()]));
        }
        // OIDs são números: seguros no texto do comando.
        let list = oids.iter().map(|o| o.to_string()).collect::<Vec<_>>().join(",");
        let meta = self
            .client
            .simple_query(&format!(
                "SELECT c.oid::text, n.nspname, c.relname, a.attnum::text, a.attname \
                 FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid \
                 JOIN pg_namespace n ON n.oid = c.relnamespace \
                 WHERE c.oid IN ({list}) AND a.attnum > 0"
            ))
            .await
            .map_err(map_pg_err)?;
        let mut by_key = std::collections::HashMap::new();
        for m in meta {
            if let SimpleQueryMessage::Row(r) = m {
                let (Some(oid), Some(ns), Some(rel), Some(att), Some(name)) =
                    (r.get(0), r.get(1), r.get(2), r.get(3), r.get(4))
                else {
                    continue;
                };
                let (Ok(oid), Ok(att)) = (oid.parse::<u32>(), att.parse::<i16>()) else { continue };
                by_key.insert(
                    (oid, att),
                    ColumnOrigin { schema: Some(ns.to_string()), table: rel.to_string(), column: name.to_string() },
                );
            }
        }
        Ok(Some(keys.into_iter().map(|k| k.and_then(|k| by_key.get(&k).cloned())).collect()))
    }
}

struct PgCancel {
    token: tokio_postgres::CancelToken,
    tls: TlsMode,
}

#[async_trait]
impl CancelHandle for PgCancel {
    async fn cancel(&self) -> Result<(), EngineError> {
        match self.tls {
            TlsMode::Disable => self
                .token
                .cancel_query(NoTls)
                .await
                .map_err(|e| EngineError::Internal(e.to_string())),
            mode => self
                .token
                .cancel_query(MakeRustlsConnect::new(rustls_config(mode)?))
                .await
                .map_err(|e| EngineError::Internal(e.to_string())),
        }
    }
}


/// Nome do tipo como se escreve no SQL: o catálogo do PostgreSQL usa apelidos internos
/// (`int4`, `bpchar`, `float8`, `_text` para arrays) que não são os da DDL.
pub(crate) fn pg_type_display(internal: &str) -> String {
    if let Some(elem) = internal.strip_prefix('_') {
        return format!("{}[]", pg_type_display(elem));
    }
    match internal {
        "int2" => "smallint",
        "int4" => "integer",
        "int8" => "bigint",
        "float4" => "real",
        "float8" => "double precision",
        "bool" => "boolean",
        "bpchar" => "char",
        "varbit" => "bit varying",
        other => other,
    }
    .to_string()
}

#[cfg(test)]
mod type_display_tests {
    use super::pg_type_display;

    #[test]
    fn apelidos_internos_viram_nomes_do_sql() {
        assert_eq!(pg_type_display("int4"), "integer");
        assert_eq!(pg_type_display("int8"), "bigint");
        assert_eq!(pg_type_display("bpchar"), "char");
        assert_eq!(pg_type_display("float8"), "double precision");
        assert_eq!(pg_type_display("_text"), "text[]");
        assert_eq!(pg_type_display("numeric"), "numeric");
        assert_eq!(pg_type_display("jsonb"), "jsonb");
    }
}
