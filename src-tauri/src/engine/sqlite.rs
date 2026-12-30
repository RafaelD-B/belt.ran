use std::time::Instant;

use async_trait::async_trait;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, InterruptHandle};
#[allow(unused_imports)]
use rusqlite::OptionalExtension as _;

use super::driver::{CancelHandle, DbSession};
use super::types::{ColumnInfo, ConnectionProfile, EngineError, QueryOutcome, ResultSet};

/// Sessão SQLite: arquivo local aberto pela conexão. rusqlite é síncrono;
/// como cada sessão roda na sua própria task e arquivos locais são rápidos,
/// executamos direto (o cancel usa o interrupt handle, que é Send+Sync).
pub struct SqliteSession {
    conn: Connection,
}

impl SqliteSession {
    pub fn connect(profile: &ConnectionProfile) -> Result<Self, EngineError> {
        // O caminho do arquivo vem no campo `database`.
        let path = profile
            .database
            .as_deref()
            .filter(|p| !p.is_empty())
            .ok_or_else(|| EngineError::Connect("enter the path to the .db file".into()))?;
        let conn = Connection::open(path).map_err(|e| EngineError::Connect(e.to_string()))?;
        // Somente leitura garantido pelo SQLite: query_only recusa qualquer escrita.
        if profile.read_only {
            conn.execute_batch("PRAGMA query_only = ON")
                .map_err(|e| EngineError::Connect(e.to_string()))?;
        }
        Ok(Self { conn })
    }
}

/// Divide um script em statements por ';' fora de aspas.
fn split_statements(sql: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut chars = sql.chars().peekable();
    while let Some(c) = chars.next() {
        match quote {
            Some(q) => {
                cur.push(c);
                if c == q {
                    quote = None;
                }
            }
            None => match c {
                '\'' | '"' | '`' => {
                    quote = Some(c);
                    cur.push(c);
                }
                ';' => {
                    if !cur.trim().is_empty() {
                        out.push(cur.trim().to_string());
                    }
                    cur.clear();
                }
                _ => cur.push(c),
            },
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_string());
    }
    out
}

fn value_to_json(v: ValueRef<'_>) -> serde_json::Value {
    match v {
        ValueRef::Null => serde_json::Value::Null,
        ValueRef::Integer(i) => serde_json::Value::String(i.to_string()),
        ValueRef::Real(f) => serde_json::Value::String(f.to_string()),
        ValueRef::Text(t) => {
            serde_json::Value::String(String::from_utf8_lossy(t).into_owned())
        }
        ValueRef::Blob(b) => {
            let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
            serde_json::Value::String(format!("0x{hex}"))
        }
    }
}

fn map_err(e: rusqlite::Error) -> EngineError {
    if matches!(e, rusqlite::Error::SqliteFailure(ref err, _) if err.code == rusqlite::ErrorCode::OperationInterrupted)
    {
        EngineError::Cancelled
    } else {
        EngineError::Query(e.to_string())
    }
}

#[async_trait]
impl DbSession for SqliteSession {
    async fn execute(&mut self, sql: &str, max_rows: usize) -> Result<QueryOutcome, EngineError> {
        let start = Instant::now();
        let mut result_sets: Vec<ResultSet> = Vec::new();

        for stmt_sql in split_statements(sql) {
            let mut stmt = self.conn.prepare(&stmt_sql).map_err(map_err)?;
            let col_count = stmt.column_count();

            if col_count == 0 {
                let affected = stmt.execute([]).map_err(map_err)?;
                result_sets.push(ResultSet {
                    columns: Vec::new(),
                    rows: Vec::new(),
                    truncated: false,
                    affected_rows: Some(affected as u64),
                });
                continue;
            }

            // Tipo declarado na tabela (vazio em expressões: o front infere pelos valores).
            let columns: Vec<ColumnInfo> = stmt
                .columns()
                .iter()
                .map(|c| ColumnInfo {
                    name: c.name().to_string(),
                    type_name: c.decl_type().unwrap_or("").to_lowercase(),
                })
                .collect();

            let mut rows_out: Vec<Vec<serde_json::Value>> = Vec::new();
            let mut truncated = false;
            let mut rows = stmt.query([]).map_err(map_err)?;
            loop {
                match rows.next().map_err(map_err)? {
                    Some(row) => {
                        if rows_out.len() >= max_rows {
                            truncated = true;
                            continue;
                        }
                        let vals = (0..col_count)
                            .map(|i| value_to_json(row.get_ref_unwrap(i)))
                            .collect();
                        rows_out.push(vals);
                    }
                    None => break,
                }
            }
            result_sets.push(ResultSet {
                columns,
                rows: rows_out,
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
        self.conn
            .execute_batch("SELECT 1")
            .map_err(|e| EngineError::Query(e.to_string()))
    }

    fn is_closed(&self) -> bool {
        false
    }

    fn cancel_handle(&self) -> Box<dyn CancelHandle> {
        Box::new(SqliteCancel {
            handle: self.conn.get_interrupt_handle(),
        })
    }
}

struct SqliteCancel {
    handle: InterruptHandle,
}

#[async_trait]
impl CancelHandle for SqliteCancel {
    async fn cancel(&self) -> Result<(), EngineError> {
        self.handle.interrupt();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::split_statements;

    #[test]
    fn divide_por_ponto_e_virgula() {
        assert_eq!(split_statements("select 1; select 2"), vec!["select 1", "select 2"]);
    }

    #[test]
    fn ignora_ponto_e_virgula_dentro_de_aspas() {
        assert_eq!(split_statements("select 'a;b'; select \"c;d\""), vec!["select 'a;b'", "select \"c;d\""]);
    }

    #[test]
    fn descarta_vazios_e_espacos() {
        assert_eq!(split_statements(" ; ;; select 1 ; "), vec!["select 1"]);
        assert!(split_statements("").is_empty());
    }

    #[test]
    fn aspa_simples_escapada_dobrando() {
        assert_eq!(split_statements("select 'it''s;ok'; select 2").len(), 2);
    }

    #[test]
    fn crase_protege_o_ponto_e_virgula() {
        assert_eq!(split_statements("select `a;b` from t; select 1").len(), 2);
    }

    #[test]
    fn um_so_statement_sem_terminador() {
        assert_eq!(split_statements("create table t(a)"), vec!["create table t(a)"]);
    }
}
