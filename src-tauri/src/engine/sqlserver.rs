use std::time::Instant;

use async_trait::async_trait;
use futures::TryStreamExt;
use serde_json::Value;
use tiberius::{AuthMethod, Client, ColumnData, Config, EncryptionLevel, QueryItem};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_util::compat::{Compat, TokioAsyncWriteCompatExt};

use super::driver::{CancelHandle, DbSession};
use super::types::{
    ColumnInfo, ColumnOrigin, ConnectionProfile, EngineError, QueryOutcome, ResultSet, StreamPage, TlsMode,
};

type MsClient = Client<Compat<TcpStream>>;

/// Conexão TDS crua + o SPID da sessão (para cancelar). Base do MsSession e do
/// streaming (conexão dedicada por stream).
pub(crate) async fn connect_raw(
    profile: &ConnectionProfile,
) -> Result<(MsClient, i32), EngineError> {
    let mut config = Config::new();
    config.host(&profile.host);
    config.port(if profile.port == 0 { 1433 } else { profile.port });
    config.authentication(AuthMethod::sql_server(&profile.user, &profile.password));
    if let Some(db) = &profile.database {
        if !db.is_empty() {
            config.database(db);
        }
    }
    match profile.tls {
        // O TDS sempre cifra o login; aqui controlamos a cifragem dos dados.
        TlsMode::Disable => config.encryption(EncryptionLevel::NotSupported),
        TlsMode::Require => {
            config.encryption(EncryptionLevel::Required);
            config.trust_cert();
        }
        TlsMode::VerifyFull => config.encryption(EncryptionLevel::Required),
    }
    let tcp = TcpStream::connect(config.get_addr())
        .await
        .map_err(|e| EngineError::Connect(e.to_string()))?;
    tcp.set_nodelay(true).ok();
    let mut client = Client::connect(config, tcp.compat_write())
        .await
        .map_err(|e| EngineError::Connect(e.to_string()))?;
    // Isolamento padrão da conexão (persistido no perfil), reaplicado a cada
    // connect — inclusive nas reconexões, que passam por aqui.
    if let Some(stmt) = super::isolation::set_statement(profile) {
        client
            .simple_query(stmt)
            .await
            .map_err(|e| EngineError::Connect(e.to_string()))?
            .into_results()
            .await
            .map_err(|e| EngineError::Connect(e.to_string()))?;
    }
    let spid = read_spid(&mut client).await;
    Ok((client, spid))
}

/// Handle de cancelamento reutilizável (KILL <spid> numa conexão nova).
pub(crate) fn cancel_for(profile: ConnectionProfile, spid: i32) -> Box<dyn CancelHandle> {
    Box::new(MsCancel { profile, spid })
}

/// Task de streaming: o QueryStream do tiberius lê linhas sob demanda; agrupamos
/// em páginas e o send bloqueante segura a leitura (backpressure).
pub(crate) async fn stream_task(
    mut client: MsClient,
    sql: String,
    page_size: usize,
    tx: mpsc::Sender<Result<StreamPage, EngineError>>,
) {
    let mut stream = match client.simple_query(&sql).await {
        Ok(s) => s,
        Err(e) => {
            let _ = tx.send(Err(EngineError::Query(e.to_string()))).await;
            return;
        }
    };
    let mut columns: Vec<ColumnInfo> = Vec::new();
    let mut rows: Vec<Vec<Value>> = Vec::new();
    loop {
        match stream.try_next().await {
            Ok(Some(QueryItem::Metadata(meta))) => {
                columns = meta
                    .columns()
                    .iter()
                    .map(|c| ColumnInfo {
                        name: c.name().to_string(),
                        type_name: ms_type_name(c.column_type()),
                    })
                    .collect();
            }
            Ok(Some(QueryItem::Row(row))) => {
                rows.push(row.into_iter().map(cell_to_json).collect());
                if rows.len() >= page_size {
                    let page = StreamPage {
                        columns: columns.clone(),
                        rows: std::mem::take(&mut rows),
                        done: false,
                    };
                    if tx.send(Ok(page)).await.is_err() {
                        return; // consumidor encerrou; conexão cai no drop
                    }
                }
            }
            Ok(None) => break,
            Err(e) => {
                let _ = tx.send(Err(EngineError::Query(e.to_string()))).await;
                return;
            }
        }
    }
    let _ = tx.send(Ok(StreamPage { columns, rows, done: true })).await;
}

/// Sessão SQL Server (protocolo TDS via tiberius). Uma conexão dedicada,
/// serializada por `&mut self` como os demais drivers.
pub struct MsSession {
    client: Client<Compat<TcpStream>>,
    closed: bool,
    /// Perfil + SPID desta sessão — para cancelar via `KILL` numa conexão nova.
    profile: ConnectionProfile,
    spid: i32,
}

impl MsSession {
    pub async fn connect(profile: &ConnectionProfile) -> Result<Self, EngineError> {
        let (client, spid) = connect_raw(profile).await?;
        Ok(Self {
            client,
            closed: false,
            profile: profile.clone(),
            spid,
        })
    }
}

/// Lê o @@SPID (id da sessão no servidor) da conexão.
async fn read_spid(client: &mut MsClient) -> i32 {
    let Ok(mut stream) = client.simple_query("SELECT @@SPID").await else {
        return 0;
    };
    while let Ok(Some(item)) = stream.try_next().await {
        if let QueryItem::Row(row) = item {
            if let Some(v) = row.get::<i16, usize>(0) {
                return v as i32;
            }
        }
    }
    0
}

#[async_trait]
impl DbSession for MsSession {
    async fn execute(&mut self, sql: &str, max_rows: usize) -> Result<QueryOutcome, EngineError> {
        let start = Instant::now();
        let mut stream = self
            .client
            .simple_query(sql)
            .await
            .map_err(|e| EngineError::Query(e.to_string()))?;

        let mut result_sets: Vec<ResultSet> = Vec::new();
        let mut columns: Vec<ColumnInfo> = Vec::new();
        let mut rows: Vec<Vec<Value>> = Vec::new();
        let mut truncated = false;
        let mut started = false;

        while let Some(item) = stream
            .try_next()
            .await
            .map_err(|e| EngineError::Query(e.to_string()))?
        {
            match item {
                QueryItem::Metadata(meta) => {
                    // Novo result set: fecha o anterior.
                    if started {
                        result_sets.push(ResultSet {
                            columns: std::mem::take(&mut columns),
                            rows: std::mem::take(&mut rows),
                            truncated,
                            affected_rows: None,
                        });
                        truncated = false;
                    }
                    started = true;
                    columns = meta
                        .columns()
                        .iter()
                        .map(|c| ColumnInfo {
                            name: c.name().to_string(),
                            type_name: ms_type_name(c.column_type()),
                        })
                        .collect();
                }
                QueryItem::Row(row) => {
                    if rows.len() >= max_rows {
                        truncated = true;
                        continue;
                    }
                    rows.push(row.into_iter().map(cell_to_json).collect());
                }
            }
        }
        if started {
            result_sets.push(ResultSet {
                columns,
                rows,
                truncated,
                affected_rows: None,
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
        self.client
            .simple_query("SELECT 1")
            .await
            .map(|_| ())
            .map_err(|e| EngineError::Query(e.to_string()))
    }

    fn is_closed(&self) -> bool {
        self.closed
    }

    fn cancel_handle(&self) -> Box<dyn CancelHandle> {
        Box::new(MsCancel {
            profile: self.profile.clone(),
            spid: self.spid,
        })
    }

    /// `sp_describe_first_result_set` em modo browse (não executa o comando): devolve
    /// source_schema/source_table/source_column de cada coluna. Linhas `is_hidden = 1` são chaves
    /// que o modo browse acrescenta e não aparecem no resultado — ficam de fora.
    async fn describe_columns(&mut self, sql: &str) -> Result<Option<Vec<Option<ColumnOrigin>>>, EngineError> {
        let tsql = sql.trim().trim_end_matches(';').replace('\'', "''");
        let out = self
            .execute(
                &format!("EXEC sp_describe_first_result_set @tsql = N'{tsql}', @params = NULL, @browse_information_mode = 1"),
                100_000,
            )
            .await?;
        let Some(rs) = out.result_sets.into_iter().find(|r| !r.columns.is_empty()) else {
            return Ok(None);
        };
        let idx = |name: &str| rs.columns.iter().position(|c| c.name.eq_ignore_ascii_case(name));
        let (Some(hidden), Some(sch), Some(tab), Some(col)) =
            (idx("is_hidden"), idx("source_schema"), idx("source_table"), idx("source_column"))
        else {
            return Ok(None);
        };
        let text = |v: &Value| match v {
            Value::String(s) if !s.is_empty() => Some(s.clone()),
            _ => None,
        };
        let truthy = |v: &Value| match v {
            Value::Bool(b) => *b,
            Value::Number(n) => n.as_i64() == Some(1),
            Value::String(s) => s == "1" || s.eq_ignore_ascii_case("true"),
            _ => false,
        };
        Ok(Some(
            rs.rows
                .iter()
                .filter(|r| !r.get(hidden).map(truthy).unwrap_or(false))
                .map(|r| {
                    let table = r.get(tab).and_then(text)?;
                    let column = r.get(col).and_then(text)?;
                    Some(ColumnOrigin { schema: r.get(sch).and_then(text), table, column })
                })
                .collect(),
        ))
    }
}

/// Cancela a query abrindo uma NOVA conexão e rodando `KILL <spid>` — encerra a
/// requisição em andamento da sessão-alvo (como o KILL QUERY do MySQL).
struct MsCancel {
    profile: ConnectionProfile,
    spid: i32,
}

#[async_trait]
impl CancelHandle for MsCancel {
    async fn cancel(&self) -> Result<(), EngineError> {
        if self.spid <= 0 {
            return Ok(());
        }
        let mut killer = MsSession::connect(&self.profile).await?;
        killer
            .client
            .simple_query(format!("KILL {}", self.spid))
            .await
            .map(|_| ())
            .map_err(|e| EngineError::Internal(e.to_string()))
    }
}

/// Converte uma célula TDS para JSON (string ou null), como o protocolo texto
/// do Postgres — o grid exibe strings e alinha números pelo type_name.
fn cell_to_json(cd: ColumnData<'static>) -> Value {
    fn s(v: impl ToString) -> Value {
        Value::String(v.to_string())
    }
    match cd {
        ColumnData::U8(v) => v.map(s).unwrap_or(Value::Null),
        ColumnData::I16(v) => v.map(s).unwrap_or(Value::Null),
        ColumnData::I32(v) => v.map(s).unwrap_or(Value::Null),
        ColumnData::I64(v) => v.map(s).unwrap_or(Value::Null),
        ColumnData::F32(v) => v.map(s).unwrap_or(Value::Null),
        ColumnData::F64(v) => v.map(s).unwrap_or(Value::Null),
        ColumnData::Bit(v) => v.map(s).unwrap_or(Value::Null),
        ColumnData::String(v) => v.map(|c| Value::String(c.into_owned())).unwrap_or(Value::Null),
        ColumnData::Guid(v) => v.map(s).unwrap_or(Value::Null),
        ColumnData::Numeric(v) => v.map(s).unwrap_or(Value::Null),
        ColumnData::Binary(v) => v
            .map(|b| Value::String(format!("0x{}", hex(&b))))
            .unwrap_or(Value::Null),
        ColumnData::DateTime(_)
        | ColumnData::SmallDateTime(_)
        | ColumnData::Time(_)
        | ColumnData::Date(_)
        | ColumnData::DateTime2(_)
        | ColumnData::DateTimeOffset(_) => datetime_to_json(&cd),
        ColumnData::Xml(v) => v.map(|x| s(x.as_ref())).unwrap_or(Value::Null),
    }
}

/// Datas/horas TDS → string ISO via chrono (feature "chrono" do tiberius).
fn datetime_to_json(cd: &ColumnData<'static>) -> Value {
    use chrono::{NaiveDate, NaiveDateTime, NaiveTime};
    if let Ok(v) = <NaiveDateTime as tiberius::FromSql>::from_sql(cd) {
        return v.map(|d| Value::String(d.to_string())).unwrap_or(Value::Null);
    }
    if let Ok(v) = <NaiveDate as tiberius::FromSql>::from_sql(cd) {
        return v.map(|d| Value::String(d.to_string())).unwrap_or(Value::Null);
    }
    if let Ok(v) = <NaiveTime as tiberius::FromSql>::from_sql(cd) {
        return v.map(|d| Value::String(d.to_string())).unwrap_or(Value::Null);
    }
    Value::Null
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{:02x}", b));
    }
    out
}


/// Tipo T-SQL legível a partir do tipo do protocolo TDS (o tiberius dá `Intn`, `BigVarChar`,
/// `Decimaln`… — nomes do fio). As variantes «n» (anuláveis) não dizem a largura exata: `Intn`
/// vira `int`, `Floatn` vira `float`.
pub(crate) fn ms_type_name(ct: tiberius::ColumnType) -> String {
    use tiberius::ColumnType as T;
    match ct {
        T::Null => "null",
        T::Bit | T::Bitn => "bit",
        T::Int1 => "tinyint",
        T::Int2 => "smallint",
        T::Int4 | T::Intn => "int",
        T::Int8 => "bigint",
        T::Float4 => "real",
        T::Float8 | T::Floatn => "float",
        T::Money => "money",
        T::Money4 => "smallmoney",
        T::Decimaln => "decimal",
        T::Numericn => "numeric",
        T::Datetime4 => "smalldatetime",
        T::Datetime | T::Datetimen => "datetime",
        T::Datetime2 => "datetime2",
        T::DatetimeOffsetn => "datetimeoffset",
        T::Daten => "date",
        T::Timen => "time",
        T::Guid => "uniqueidentifier",
        T::BigVarChar => "varchar",
        T::BigChar => "char",
        T::NVarchar => "nvarchar",
        T::NChar => "nchar",
        T::BigVarBin => "varbinary",
        T::BigBinary => "binary",
        T::Text => "text",
        T::NText => "ntext",
        T::Image => "image",
        T::Xml => "xml",
        T::Udt => "udt",
        T::SSVariant => "sql_variant",
    }
    .to_string()
}

#[cfg(test)]
mod type_name_tests {
    use super::ms_type_name;
    use tiberius::ColumnType as T;

    #[test]
    fn nomes_do_t_sql_e_nao_do_protocolo() {
        assert_eq!(ms_type_name(T::Intn), "int");
        assert_eq!(ms_type_name(T::BigVarChar), "varchar");
        assert_eq!(ms_type_name(T::NVarchar), "nvarchar");
        assert_eq!(ms_type_name(T::Decimaln), "decimal");
        assert_eq!(ms_type_name(T::Datetime2), "datetime2");
        assert_eq!(ms_type_name(T::Guid), "uniqueidentifier");
        assert_eq!(ms_type_name(T::Bitn), "bit");
    }
}
