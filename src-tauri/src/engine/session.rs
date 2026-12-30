use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::sync::{mpsc, oneshot, Mutex as AsyncMutex};

use super::driver::{self, CancelHandle, DbSession};
use super::types::{ColumnOrigin, ConnectionProfile, EngineError, QueryOutcome};

const KEEPALIVE_SECS: u64 = 30;
const CMD_QUEUE: usize = 16;

enum SessionCmd {
    Execute {
        sql: String,
        max_rows: usize,
        reply: oneshot::Sender<Result<QueryOutcome, EngineError>>,
    },
    Describe {
        sql: String,
        reply: oneshot::Sender<Result<Option<Vec<Option<ColumnOrigin>>>, EngineError>>,
    },
}

type SharedCancel = Arc<AsyncMutex<Box<dyn CancelHandle>>>;

struct SessionHandle {
    tx: mpsc::Sender<SessionCmd>,
    cancel: SharedCancel,
}

/// Owns every live session. Each session is one dedicated server connection
/// driven by its own tokio task, so tabs execute in parallel and cancelling
/// one never blocks another.
#[derive(Default)]
pub struct SessionManager {
    sessions: Mutex<HashMap<String, SessionHandle>>,
}

impl SessionManager {
    pub async fn create_session(&self, profile: ConnectionProfile) -> Result<String, EngineError> {
        let t0 = Instant::now();
        let session = driver::connect(&profile).await?;
        if std::env::var_os("BELTRAN_PERF").is_some() {
            eprintln!(
                "beltran perf: connect {:?} {}:{}{} em {} ms",
                profile.driver,
                profile.host,
                profile.port,
                if profile.ssh.is_some() { " (ssh)" } else { "" },
                t0.elapsed().as_millis()
            );
        }
        let cancel: SharedCancel = Arc::new(AsyncMutex::new(session.cancel_handle()));
        let (tx, rx) = mpsc::channel(CMD_QUEUE);

        let id = uuid::Uuid::new_v4().to_string();
        tokio::spawn(session_task(profile, session, Arc::clone(&cancel), rx));

        self.sessions
            .lock()
            .unwrap()
            .insert(id.clone(), SessionHandle { tx, cancel });
        Ok(id)
    }

    pub async fn execute(
        &self,
        session_id: &str,
        sql: String,
        max_rows: usize,
    ) -> Result<QueryOutcome, EngineError> {
        let tx = {
            let sessions = self.sessions.lock().unwrap();
            sessions
                .get(session_id)
                .ok_or(EngineError::SessionNotFound)?
                .tx
                .clone()
        };
        let (reply, rx) = oneshot::channel();
        tx.send(SessionCmd::Execute {
            sql,
            max_rows,
            reply,
        })
        .await
        .map_err(|_| EngineError::SessionNotFound)?;
        rx.await.map_err(|_| {
            EngineError::Internal("session closed while running".to_string())
        })?
    }

    /// Origem das colunas de `sql` (sem executar), na fila da própria sessão da aba.
    pub async fn describe_columns(
        &self,
        session_id: &str,
        sql: String,
    ) -> Result<Option<Vec<Option<ColumnOrigin>>>, EngineError> {
        let tx = {
            let sessions = self.sessions.lock().unwrap();
            sessions
                .get(session_id)
                .ok_or(EngineError::SessionNotFound)?
                .tx
                .clone()
        };
        let (reply, rx) = oneshot::channel();
        tx.send(SessionCmd::Describe { sql, reply })
            .await
            .map_err(|_| EngineError::SessionNotFound)?;
        rx.await
            .map_err(|_| EngineError::Internal("session closed while describing".to_string()))?
    }

    /// Out-of-band cancel: goes straight to the server (pg cancel protocol /
    /// KILL QUERY), never through the session's command queue.
    pub async fn cancel(&self, session_id: &str) -> Result<(), EngineError> {
        let cancel = {
            let sessions = self.sessions.lock().unwrap();
            Arc::clone(
                &sessions
                    .get(session_id)
                    .ok_or(EngineError::SessionNotFound)?
                    .cancel,
            )
        };
        let result = cancel.lock().await.cancel().await;
        result
    }

    pub fn close_session(&self, session_id: &str) {
        // Dropping the handle closes the mpsc channel; the task exits.
        self.sessions.lock().unwrap().remove(session_id);
    }
}

async fn session_task(
    profile: ConnectionProfile,
    mut session: Box<dyn DbSession>,
    cancel: SharedCancel,
    mut rx: mpsc::Receiver<SessionCmd>,
) {
    let mut keepalive = tokio::time::interval(Duration::from_secs(KEEPALIVE_SECS));
    keepalive.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    keepalive.tick().await; // first tick fires immediately; skip it

    loop {
        tokio::select! {
            cmd = rx.recv() => {
                let (sql, max_rows, reply) = match cmd {
                    None => break, // channel closed: session was removed
                    Some(SessionCmd::Describe { sql, reply }) => {
                        // Sessão caída: sem metadado (o front cai no fallback), sem reconectar aqui.
                        let r = if session.is_closed() { Ok(None) } else { session.describe_columns(&sql).await };
                        let _ = reply.send(r);
                        continue;
                    }
                    Some(SessionCmd::Execute { sql, max_rows, reply }) => (sql, max_rows, reply),
                };
                let mut reconnected = false;
                if session.is_closed() {
                    match driver::connect(&profile).await {
                        Ok(new_session) => {
                            session = new_session;
                            *cancel.lock().await = session.cancel_handle();
                            reconnected = true;
                        }
                        Err(e) => {
                            let _ = reply.send(Err(e));
                            continue;
                        }
                    }
                }
                let mut result = session.execute(&sql, max_rows).await;
                // A queda pode só ser detectada DEPOIS da tentativa (is_closed
                // era false no início). Se falhou e a sessão morreu, reconecta
                // e tenta mais uma vez — evita o erro na 1ª query após a queda.
                if result.is_err() && !reconnected && session.is_closed() {
                    if let Ok(new_session) = driver::connect(&profile).await {
                        session = new_session;
                        *cancel.lock().await = session.cancel_handle();
                        reconnected = true;
                        result = session.execute(&sql, max_rows).await;
                    }
                }
                if reconnected {
                    if let Ok(outcome) = result.as_mut() {
                        outcome.reconnected = true;
                    }
                }
                let _ = reply.send(result);
            }
            _ = keepalive.tick() => {
                if session.is_closed() || session.ping().await.is_err() {
                    if let Ok(new_session) = driver::connect(&profile).await {
                        session = new_session;
                        *cancel.lock().await = session.cancel_handle();
                    }
                }
            }
        }
    }
}
