//! Banco interno do belt.ran: `beltran.db` (SQLite) no diretório de config do app.
//!
//! Guarda o que é do usuário e não é conexão: o histórico de consultas e a biblioteca de
//! consultas salvas (pastas, consultas, versões e tags). O app grava; o servidor MCP dos agentes
//! (`beltran mcp`, outro processo) lê o mesmo arquivo — por isso WAL + busy_timeout.
//!
//! O esquema evolui por migrações numeradas em `PRAGMA user_version`: cada uma roda uma única vez,
//! em transação. Para mudar o esquema, acrescente uma migração no fim de `MIGRATIONS` — nunca edite
//! uma que já foi publicada.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use rusqlite::{Connection, ErrorCode, TransactionBehavior};

pub const DB_FILE: &str = "beltran.db";

/// Migrações, em ordem. O índice + 1 é a `user_version` depois de aplicá-la.
const MIGRATIONS: &[&str] = &[
    // 1 — histórico de consultas executadas
    "CREATE TABLE history (
        id           TEXT PRIMARY KEY,
        profile_id   TEXT NOT NULL,
        profile_name TEXT NOT NULL,
        sql          TEXT NOT NULL,
        at           TEXT NOT NULL,          -- ISO-8601 UTC (ordena como texto)
        elapsed_ms   INTEGER,
        rows         INTEGER,
        error        TEXT
    );
    CREATE INDEX history_at ON history(at DESC);
    CREATE INDEX history_profile ON history(profile_id, at DESC);",
    // 2 — biblioteca de consultas salvas
    "CREATE TABLE library_folders (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        parent_id  TEXT REFERENCES library_folders(id) ON DELETE CASCADE,
        color      TEXT,
        created_at INTEGER NOT NULL          -- epoch ms
    );
    CREATE INDEX library_folders_parent ON library_folders(parent_id);

    CREATE TABLE saved_queries (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        kind        TEXT NOT NULL DEFAULT 'query' CHECK (kind IN ('query', 'doc')),
        folder_id   TEXT REFERENCES library_folders(id) ON DELETE SET NULL,
        driver      TEXT,                     -- engine em que a consulta foi escrita
        conn_name   TEXT,                     -- conexão padrão, pelo NOME (é o que o agente usa)
        description TEXT,
        emoji       TEXT,
        starred     INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0, 1)),
        params      TEXT,                     -- JSON: últimos valores dos :parâmetros
        position    INTEGER NOT NULL DEFAULT 0, -- ordem manual
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
    );
    CREATE INDEX saved_queries_folder ON saved_queries(folder_id);
    CREATE INDEX saved_queries_updated ON saved_queries(updated_at DESC);

    -- Uma linha por versão; a de maior `seq` é a atual.
    CREATE TABLE saved_query_versions (
        query_id TEXT NOT NULL REFERENCES saved_queries(id) ON DELETE CASCADE,
        seq      INTEGER NOT NULL,
        sql      TEXT NOT NULL,
        cells    TEXT,                        -- JSON dos blocos (cadernos); NULL em consulta
        saved_at INTEGER NOT NULL,
        PRIMARY KEY (query_id, seq)
    );

    CREATE TABLE saved_query_tags (
        query_id TEXT NOT NULL REFERENCES saved_queries(id) ON DELETE CASCADE,
        tag      TEXT NOT NULL COLLATE NOCASE,
        PRIMARY KEY (query_id, tag)
    );
    CREATE INDEX saved_query_tags_tag ON saved_query_tags(tag);

    -- Preferências do app que outro processo (o servidor MCP) precisa ler.
    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );",
];

/// Aplica as migrações pendentes. Idempotente e segura com várias conexões abrindo ao mesmo
/// tempo (o app abre o banco em paralelo; o servidor MCP é outro processo): cada passo pega a trava
/// de escrita (`BEGIN IMMEDIATE`) e relê a versão DENTRO dela — quem chega depois espera
/// (busy_timeout) e encontra o esquema já migrado.
pub fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    loop {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current = tx.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? as usize;
        let Some(sql) = MIGRATIONS.get(current) else { return Ok(()) };
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", (current + 1) as i64)?;
        tx.commit()?;
    }
}

pub fn schema_version() -> usize {
    MIGRATIONS.len()
}

const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

/// Liga o WAL. A troca de modo pode devolver `SQLITE_BUSY` na hora, sem passar pelo `busy_timeout`,
/// quando outra conexão está abrindo o mesmo banco novo (o app e o servidor MCP, por exemplo).
/// Por isso a espera é feita aqui, com o mesmo limite.
fn enable_wal(conn: &Connection) -> rusqlite::Result<()> {
    let deadline = Instant::now() + BUSY_TIMEOUT;
    loop {
        match conn.pragma_update(None, "journal_mode", "WAL") {
            Err(e) if e.sqlite_error_code() == Some(ErrorCode::DatabaseBusy) && Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10));
            }
            other => return other,
        }
    }
}

fn configure(conn: &Connection) -> rusqlite::Result<()> {
    conn.busy_timeout(BUSY_TIMEOUT)?;
    enable_wal(conn)?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    Ok(())
}

/// O primeiro histórico em SQLite morou em `history.db` (dez/2026): traz as linhas para cá uma
/// vez e renomeia o arquivo antigo, que fica como cópia de segurança.
fn absorb_legacy_history(conn: &Connection, dir: &Path) {
    let old = dir.join("history.db");
    if !old.exists() {
        return;
    }
    let path = old.to_string_lossy().replace('\'', "''");
    let ok = conn
        .execute_batch(&format!(
            "ATTACH DATABASE '{path}' AS legacy;
             INSERT OR IGNORE INTO history SELECT id, profile_id, profile_name, sql, at, elapsed_ms, rows, error FROM legacy.history;
             DETACH DATABASE legacy;"
        ))
        .is_ok();
    if ok {
        let _ = std::fs::rename(&old, dir.join("history.db.imported"));
        for ext in ["-wal", "-shm"] {
            let _ = std::fs::remove_file(dir.join(format!("history.db{ext}")));
        }
    }
}

/// Abre (e prepara) o banco na pasta `dir`.
pub fn open_in(dir: &Path) -> Result<Connection, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut conn = Connection::open(dir.join(DB_FILE)).map_err(|e| e.to_string())?;
    configure(&conn).map_err(|e| e.to_string())?;
    migrate(&mut conn).map_err(|e| e.to_string())?;
    absorb_legacy_history(&conn, dir);
    Ok(conn)
}

/// Pasta do banco: a mesma do app (`app_config_dir`) para o app e o servidor MCP.
pub fn dir() -> Option<PathBuf> {
    crate::agent::profiles::config_dir()
}

pub fn open() -> Result<Connection, String> {
    open_in(&dir().ok_or("config directory unavailable")?)
}

/// Banco em memória já migrado — para testes.
#[cfg(test)]
pub fn memory() -> Connection {
    let mut c = Connection::open_in_memory().unwrap();
    c.pragma_update(None, "foreign_keys", "ON").unwrap();
    migrate(&mut c).unwrap();
    c
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migracoes_sao_idempotentes_e_versionadas() {
        let mut c = memory();
        migrate(&mut c).unwrap();
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v as usize, schema_version());
    }

    #[test]
    fn varias_conexoes_abrindo_o_banco_novo_ao_mesmo_tempo() {
        let dir = std::env::temp_dir().join(format!("beltran-race-{}", uuid::Uuid::new_v4()));
        let handles: Vec<_> = (0..8)
            .map(|_| {
                let d = dir.clone();
                std::thread::spawn(move || open_in(&d).map(|_| ()))
            })
            .collect();
        for h in handles {
            h.join().unwrap().expect("todas abrem sem erro");
        }
        let c = open_in(&dir).unwrap();
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v as usize, schema_version());
        drop(c);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn importa_o_history_db_antigo_uma_vez() {
        let dir = std::env::temp_dir().join(format!("beltran-store-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        {
            let old = Connection::open(dir.join("history.db")).unwrap();
            old.execute_batch(
                "CREATE TABLE history (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, profile_name TEXT NOT NULL,
                 sql TEXT NOT NULL, at TEXT NOT NULL, elapsed_ms INTEGER, rows INTEGER, error TEXT);
                 INSERT INTO history VALUES ('a','p','Loja','select 1','2026-12-05T10:00:00.000Z',3,1,NULL);",
            )
            .unwrap();
        }
        let c = open_in(&dir).unwrap();
        let n: i64 = c.query_row("SELECT COUNT(*) FROM history", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        assert!(!dir.join("history.db").exists());
        assert!(dir.join("history.db.imported").exists());
        drop(c);
        let _ = std::fs::remove_dir_all(dir);
    }
}
