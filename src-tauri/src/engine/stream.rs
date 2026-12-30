use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use futures::StreamExt;
use mysql_async::prelude::*;
use tokio::sync::{mpsc, Mutex as AsyncMutex};

use super::driver::CancelHandle;
use super::mysql as my;
use super::postgres as pg;
use super::types::{ColumnInfo, ConnectionProfile, DriverKind, EngineError, StreamPage};

type PageResult = Result<StreamPage, EngineError>;

struct StreamEntry {
    /// Canal de páginas com capacidade 1: a task produtora só lê a próxima
    /// página do servidor depois que o consumidor retirou a anterior —
    /// backpressure real, memória limitada a ~1 página adiantada.
    rx: Arc<AsyncMutex<mpsc::Receiver<PageResult>>>,
    cancel: Arc<dyn CancelHandle>,
}

/// Streams de resultado com conexão dedicada por stream: abrir uma tabela de
/// milhões de linhas nunca trava a sessão da aba nem carrega tudo em memória.
#[derive(Default)]
pub struct StreamManager {
    streams: Mutex<HashMap<String, StreamEntry>>,
}

pub struct StreamStart {
    pub stream_id: String,
}

impl StreamManager {
    pub async fn start(
        &self,
        profile: ConnectionProfile,
        sql: String,
        page_size: usize,
    ) -> Result<StreamStart, EngineError> {
        let (tx, rx) = mpsc::channel::<PageResult>(1);

        // SQLite (local) e Kafka (v1) não fazem streaming — o frontend usa execute.
        if matches!(profile.driver, DriverKind::Sqlite | DriverKind::Kafka | DriverKind::Mcp | DriverKind::Redis | DriverKind::Dynamodb) {
            return Err(EngineError::Internal(
                "streaming is not supported by this driver".into(),
            ));
        }
        let cancel: Arc<dyn CancelHandle> = match profile.driver {
            DriverKind::Postgres => {
                let client = super::driver::within_connect_limit(
                    &profile,
                    super::driver::CONNECT_TIMEOUT,
                    pg::connect_raw(&profile),
                )
                .await?;
                let cancel = Arc::from(pg::cancel_from_client(&client, profile.tls));
                tokio::spawn(pg_stream_task(client, sql, page_size, tx));
                cancel
            }
            DriverKind::Mysql | DriverKind::Doris => {
                let (opts, conn, conn_id) = super::driver::within_connect_limit(
                    &profile,
                    super::driver::CONNECT_TIMEOUT,
                    async {
                        let (host, port) = super::tunnel::effective_endpoint(&profile).await?;
                        let opts = my::build_opts(&profile, &host, port);
                        let mut conn = mysql_async::Conn::new(opts.clone())
                            .await
                            .map_err(|e| EngineError::Connect(e.to_string()))?;
                        let conn_id: u32 = conn
                            .query_first("SELECT CONNECTION_ID()")
                            .await
                            .map_err(|e| EngineError::Connect(e.to_string()))?
                            .unwrap_or(0);
                        Ok((opts, conn, conn_id))
                    },
                )
                .await?;
                let cancel = Arc::from(my::cancel_for(opts, conn_id));
                tokio::spawn(my_stream_task(conn, sql, page_size, tx));
                cancel
            }
            DriverKind::Sqlserver => {
                let (client, spid) = super::driver::within_connect_limit(
                    &profile,
                    super::driver::CONNECT_TIMEOUT,
                    super::sqlserver::connect_raw(&profile),
                )
                .await?;
                let cancel = Arc::from(super::sqlserver::cancel_for(profile.clone(), spid));
                tokio::spawn(super::sqlserver::stream_task(client, sql, page_size, tx));
                cancel
            }
            DriverKind::Clickhouse => {
                let query_id = uuid::Uuid::new_v4().to_string();
                let cancel = Arc::from(super::clickhouse::stream_cancel(
                    profile.clone(),
                    query_id.clone(),
                ));
                tokio::spawn(super::clickhouse::stream_task(
                    profile.clone(),
                    sql,
                    query_id,
                    page_size,
                    tx,
                ));
                cancel
            }
            DriverKind::Mongodb => {
                let cancel = Arc::from(super::mongodb::stream_cancel());
                tokio::spawn(super::mongodb::stream_task(profile.clone(), sql, page_size, tx));
                cancel
            }
            DriverKind::Sqlite | DriverKind::Kafka | DriverKind::Mcp | DriverKind::Redis | DriverKind::Dynamodb => {
                unreachable!("drivers sem streaming tratados acima")
            }
        };

        // Registra o stream ANTES de buscar a 1ª página: assim o frontend recebe
        // o stream_id na hora e pode CANCELAR mesmo durante a 1ª página (que pode
        // demorar — ex.: pg_sleep). A 1ª página vem por `next()`, como as demais.
        let stream_id = uuid::Uuid::new_v4().to_string();
        self.streams.lock().unwrap().insert(
            stream_id.clone(),
            StreamEntry {
                rx: Arc::new(AsyncMutex::new(rx)),
                cancel,
            },
        );
        Ok(StreamStart { stream_id })
    }

    pub async fn next(&self, stream_id: &str) -> Result<StreamPage, EngineError> {
        let rx = {
            let streams = self.streams.lock().unwrap();
            Arc::clone(
                &streams
                    .get(stream_id)
                    .ok_or(EngineError::SessionNotFound)?
                    .rx,
            )
        };
        let page = rx
            .lock()
            .await
            .recv()
            .await
            .ok_or_else(|| EngineError::Internal("stream already closed".into()))??;
        Ok(page)
    }

    /// Encerra o stream: cancela a query no servidor e derruba a task
    /// produtora (o canal fecha e o próximo send falha).
    pub async fn stop(&self, stream_id: &str) {
        let entry = self.streams.lock().unwrap().remove(stream_id);
        if let Some(entry) = entry {
            let _ = entry.cancel.cancel().await;
        }
    }
}

/* --------------------------- Postgres ------------------------------ */

const PG_CURSOR: &str = "beltran_stream_cursor";

/// Cursor server-side em transação read-only: FETCH pagina sem re-executar
/// a query e sem trazer o resultado inteiro pela rede.
async fn pg_stream_task(
    client: tokio_postgres::Client,
    sql: String,
    page_size: usize,
    tx: mpsc::Sender<PageResult>,
) {
    let clean = sql.trim().trim_end_matches(';');
    // O protocolo simples (simple_query) não carrega o tipo das colunas.
    // Preparar a query dá os tipos sem executá-la — os valores seguem em texto,
    // mas o front ganha o tipo (alinhar número, formatar data, render json…).
    let col_types: Vec<String> = match client.prepare(clean).await {
        Ok(stmt) => stmt
            .columns()
            .iter()
            .map(|c| pg::pg_type_display(c.type_().name()))
            .collect(),
        Err(_) => Vec::new(),
    };
    let declare = format!(
        "BEGIN READ ONLY; DECLARE {PG_CURSOR} NO SCROLL CURSOR FOR {clean}"
    );
    if let Err(e) = client.simple_query(&declare).await {
        let _ = tx.send(Err(pg::map_pg_err(e))).await;
        let _ = client.simple_query("ROLLBACK").await;
        return;
    }

    loop {
        let fetch = format!("FETCH FORWARD {page_size} FROM {PG_CURSOR}");
        match client.simple_query(&fetch).await {
            Ok(messages) => {
                let mut sets = pg::collect_result_sets(messages, usize::MAX);
                let rs = sets.pop().unwrap_or_else(|| super::types::ResultSet {
                    columns: Vec::new(),
                    rows: Vec::new(),
                    truncated: false,
                    affected_rows: None,
                });
                let done = rs.rows.len() < page_size;
                let mut columns = rs.columns;
                // Sobrepõe o tipo obtido no prepare (mesma ordem das colunas).
                if columns.len() == col_types.len() {
                    for (col, ty) in columns.iter_mut().zip(col_types.iter()) {
                        col.type_name = ty.clone();
                    }
                }
                let page = StreamPage {
                    columns,
                    rows: rs.rows,
                    done,
                };
                if tx.send(Ok(page)).await.is_err() {
                    break; // consumidor encerrou (stop/close)
                }
                if done {
                    break;
                }
            }
            Err(e) => {
                let _ = tx.send(Err(pg::map_pg_err(e))).await;
                break;
            }
        }
    }
    let _ = client
        .simple_query(&format!("CLOSE {PG_CURSOR}; COMMIT"))
        .await;
}

/* ---------------------------- MySQL -------------------------------- */

/// Streaming do protocolo: as linhas são lidas do socket sob demanda; o
/// send bloqueante no canal segura a leitura (backpressure).
async fn my_stream_task(
    mut conn: mysql_async::Conn,
    sql: String,
    page_size: usize,
    tx: mpsc::Sender<PageResult>,
) {
    let mut qr = match conn.query_iter(sql.as_str()).await {
        Ok(qr) => qr,
        Err(e) => {
            let _ = tx.send(Err(my::map_mysql_err(e))).await;
            return;
        }
    };
    let stream = match qr.stream::<mysql_async::Row>().await {
        Ok(Some(stream)) => stream,
        Ok(None) => {
            let _ = tx
                .send(Ok(StreamPage {
                    columns: Vec::new(),
                    rows: Vec::new(),
                    done: true,
                }))
                .await;
            return;
        }
        Err(e) => {
            let _ = tx.send(Err(my::map_mysql_err(e))).await;
            return;
        }
    };
    let mut stream = stream;

    let mut columns: Vec<ColumnInfo> = Vec::new();
    let mut rows: Vec<Vec<serde_json::Value>> = Vec::new();

    loop {
        match stream.next().await {
            Some(Ok(row)) => {
                if columns.is_empty() {
                    columns = row
                        .columns_ref()
                        .iter()
                        .map(|c| ColumnInfo {
                            name: c.name_str().to_string(),
                            type_name: my::sql_type_name(
                                c.column_type(),
                                c.flags(),
                                c.character_set(),
                                c.column_length(),
                            ),
                        })
                        .collect();
                }
                rows.push(row.unwrap().into_iter().map(my::mysql_value_to_json).collect());
                if rows.len() >= page_size {
                    let page = StreamPage {
                        columns: columns.clone(),
                        rows: std::mem::take(&mut rows),
                        done: false,
                    };
                    if tx.send(Ok(page)).await.is_err() {
                        return; // consumidor encerrou; conexão é derrubada no drop
                    }
                }
            }
            Some(Err(e)) => {
                let _ = tx.send(Err(my::map_mysql_err(e))).await;
                return;
            }
            None => break,
        }
    }

    let _ = tx
        .send(Ok(StreamPage {
            columns,
            rows,
            done: true,
        }))
        .await;
}
