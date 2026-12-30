//! Histórico de consultas no banco interno do app (`beltran.db`, ver `store.rs`).
//!
//! Antes ficava no localStorage do webview, limitado a 200 entradas e perdido ao reinstalar.
//! Aqui não há teto: o usuário decide quando apagar (tudo, ou o que for mais antigo que N dias).
//! As funções puras recebem a `Connection` — os testes usam um banco em memória.

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub profile_id: String,
    pub profile_name: String,
    pub sql: String,
    /// ISO-8601 (UTC), como o front grava — ordena lexicograficamente.
    pub at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elapsed_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rows: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryStats {
    pub count: i64,
    pub oldest: Option<String>,
}

fn insert(conn: &Connection, e: &HistoryEntry) -> rusqlite::Result<usize> {
    conn.execute(
        "INSERT OR IGNORE INTO history (id, profile_id, profile_name, sql, at, elapsed_ms, rows, error)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![e.id, e.profile_id, e.profile_name, e.sql, e.at, e.elapsed_ms, e.rows, e.error],
    )
}

pub fn add(conn: &Connection, e: &HistoryEntry) -> rusqlite::Result<()> {
    insert(conn, e).map(|_| ())
}

/// Importa várias de uma vez (migração do localStorage); repetidas (mesmo id) são ignoradas.
pub fn import(conn: &mut Connection, entries: &[HistoryEntry]) -> rusqlite::Result<usize> {
    let tx = conn.transaction()?;
    let mut n = 0;
    for e in entries {
        n += insert(&tx, e)?;
    }
    tx.commit()?;
    Ok(n)
}

/// As `limit` mais recentes, da mais nova para a mais antiga.
pub fn list(conn: &Connection, limit: u32) -> rusqlite::Result<Vec<HistoryEntry>> {
    let mut stmt = conn.prepare(
        "SELECT id, profile_id, profile_name, sql, at, elapsed_ms, rows, error
         FROM history ORDER BY at DESC LIMIT ?1",
    )?;
    let rows = stmt.query_map([limit], |r| {
        Ok(HistoryEntry {
            id: r.get(0)?,
            profile_id: r.get(1)?,
            profile_name: r.get(2)?,
            sql: r.get(3)?,
            at: r.get(4)?,
            elapsed_ms: r.get(5)?,
            rows: r.get(6)?,
            error: r.get(7)?,
        })
    })?;
    rows.collect()
}

/// Apaga as execuções anteriores a `before` (ISO). Devolve quantas saíram.
pub fn delete_before(conn: &Connection, before: &str) -> rusqlite::Result<usize> {
    conn.execute("DELETE FROM history WHERE at < ?1", [before])
}

pub fn clear(conn: &Connection) -> rusqlite::Result<usize> {
    conn.execute("DELETE FROM history", [])
}

pub fn stats(conn: &Connection) -> rusqlite::Result<HistoryStats> {
    conn.query_row("SELECT COUNT(*), MIN(at) FROM history", [], |r| {
        Ok(HistoryStats { count: r.get(0)?, oldest: r.get(1)? })
    })
}

// ---- comandos Tauri ----

fn open() -> Result<Connection, String> {
    crate::store::open()
}

#[tauri::command]
pub fn history_list(limit: u32) -> Result<Vec<HistoryEntry>, String> {
    list(&open()?, limit).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn history_add(entry: HistoryEntry) -> Result<(), String> {
    add(&open()?, &entry).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn history_import(entries: Vec<HistoryEntry>) -> Result<usize, String> {
    import(&mut open()?, &entries).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn history_delete_before(before: String) -> Result<usize, String> {
    delete_before(&open()?, &before).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn history_clear() -> Result<usize, String> {
    clear(&open()?).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn history_stats() -> Result<HistoryStats, String> {
    stats(&open()?).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(id: &str, at: &str) -> HistoryEntry {
        HistoryEntry {
            id: id.into(),
            profile_id: "pg".into(),
            profile_name: "Produção".into(),
            sql: format!("select {id}"),
            at: at.into(),
            elapsed_ms: Some(3),
            rows: None,
            error: None,
        }
    }

    #[test]
    fn grava_lista_e_apaga_antigas() {
        let mut c = crate::store::memory();
        add(&c, &e("a", "2026-12-01T10:00:00.000Z")).unwrap();
        add(&c, &e("b", "2026-12-05T10:00:00.000Z")).unwrap();
        // importação ignora repetidas
        let n = import(&mut c, &[e("a", "2026-12-01T10:00:00.000Z"), e("c", "2026-11-01T10:00:00.000Z")]).unwrap();
        assert_eq!(n, 1);
        let ids: Vec<_> = list(&c, 10).unwrap().into_iter().map(|x| x.id).collect();
        assert_eq!(ids, ["b", "a", "c"]);
        assert_eq!(stats(&c).unwrap(), HistoryStats { count: 3, oldest: Some("2026-11-01T10:00:00.000Z".into()) });
        assert_eq!(delete_before(&c, "2026-12-02T00:00:00.000Z").unwrap(), 2);
        assert_eq!(list(&c, 10).unwrap().len(), 1);
        assert_eq!(clear(&c).unwrap(), 1);
    }
}
