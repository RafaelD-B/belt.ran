//! Biblioteca de consultas salvas no banco interno (`beltran.db`, esquema em `store.rs`).
//!
//! O app trata cada consulta como um documento inteiro (`SavedQuery`, o mesmo formato do front):
//! gravar = substituir a linha, as tags e as versões numa transação. Para os agentes, `agent_files`
//! monta a biblioteca como «arquivos virtuais» (`Pasta/Nome.sql`), no mesmo formato texto que a
//! biblioteca em pasta usava — assim `list_docs`/`read_doc`/`run_doc` não mudam de contrato.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Versões guardadas por consulta (as mais antigas além disso saem).
pub const MAX_VERSIONS: usize = 50;
const AGENT_DOCS_KEY: &str = "library.agent_docs";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub sql: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cells: Option<Value>,
    pub saved_at: i64,
}

fn default_kind() -> String {
    "query".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SavedQuery {
    pub id: String,
    pub name: String,
    #[serde(default = "default_kind")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub emoji: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub driver: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default)]
    pub starred: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub params: Option<Value>,
    /// Mais recente primeiro (versions[0] é a atual).
    #[serde(default)]
    pub versions: Vec<Version>,
    /// Conexão padrão, pelo nome.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conn: Option<String>,
    #[serde(default)]
    pub position: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default)]
    pub created_at: i64,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub queries: Vec<SavedQuery>,
    pub folders: Vec<Folder>,
    pub agent_docs: bool,
}

// ---------------------------------------------------------------- leitura --

pub fn load(conn: &Connection) -> rusqlite::Result<Library> {
    let folders = {
        let mut st = conn.prepare("SELECT id, name, parent_id, color, created_at FROM library_folders ORDER BY name COLLATE NOCASE")?;
        let rows = st.query_map([], |r| {
            Ok(Folder { id: r.get(0)?, name: r.get(1)?, parent_id: r.get(2)?, color: r.get(3)?, created_at: r.get(4)? })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };

    let mut tags: HashMap<String, Vec<String>> = HashMap::new();
    {
        let mut st = conn.prepare("SELECT query_id, tag FROM saved_query_tags ORDER BY tag COLLATE NOCASE")?;
        for row in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
            let (id, tag) = row?;
            tags.entry(id).or_default().push(tag);
        }
    }
    let mut versions: HashMap<String, Vec<Version>> = HashMap::new();
    {
        let mut st = conn.prepare("SELECT query_id, sql, cells, saved_at FROM saved_query_versions ORDER BY query_id, seq DESC")?;
        for row in st.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, i64>(3)?))
        })? {
            let (id, sql, cells, saved_at) = row?;
            let cells = cells.and_then(|c| serde_json::from_str(&c).ok());
            versions.entry(id).or_default().push(Version { sql, cells, saved_at });
        }
    }

    let mut st = conn.prepare(
        "SELECT id, name, kind, folder_id, driver, conn_name, description, emoji, starred, params,
                position, created_at, updated_at
         FROM saved_queries ORDER BY position, name COLLATE NOCASE",
    )?;
    let queries = st
        .query_map([], |r| {
            let id: String = r.get(0)?;
            Ok(SavedQuery {
                name: r.get(1)?,
                kind: r.get(2)?,
                folder_id: r.get(3)?,
                driver: r.get(4)?,
                conn: r.get(5)?,
                description: r.get(6)?,
                emoji: r.get(7)?,
                starred: r.get::<_, i64>(8)? != 0,
                params: r.get::<_, Option<String>>(9)?.and_then(|p| serde_json::from_str(&p).ok()),
                position: r.get(10)?,
                created_at: r.get(11)?,
                updated_at: r.get(12)?,
                tags: Vec::new(),
                versions: Vec::new(),
                id,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .map(|mut q| {
            q.tags = tags.remove(&q.id).unwrap_or_default();
            q.versions = versions.remove(&q.id).unwrap_or_default();
            q
        })
        .collect();

    Ok(Library { queries, folders, agent_docs: agent_docs(conn)? })
}

// ---------------------------------------------------------------- escrita --

fn write_query(tx: &Connection, q: &SavedQuery) -> rusqlite::Result<()> {
    let params_json = q.params.as_ref().map(|p| p.to_string());
    tx.execute(
        "INSERT INTO saved_queries (id, name, kind, folder_id, driver, conn_name, description, emoji, starred, params,
                                    position, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
         ON CONFLICT(id) DO UPDATE SET
            name = excluded.name, kind = excluded.kind, folder_id = excluded.folder_id, driver = excluded.driver,
            conn_name = excluded.conn_name, description = excluded.description, emoji = excluded.emoji,
            starred = excluded.starred, params = excluded.params, position = excluded.position,
            updated_at = excluded.updated_at",
        params![
            q.id,
            q.name,
            if q.kind == "doc" { "doc" } else { "query" },
            q.folder_id,
            q.driver,
            q.conn,
            q.description.as_deref().filter(|d| !d.trim().is_empty()),
            q.emoji,
            q.starred as i64,
            params_json,
            q.position,
            q.created_at,
            q.updated_at,
        ],
    )?;
    tx.execute("DELETE FROM saved_query_tags WHERE query_id = ?1", [&q.id])?;
    let mut seen = HashSet::new();
    for tag in &q.tags {
        let t = tag.trim();
        if !t.is_empty() && seen.insert(t.to_lowercase()) {
            tx.execute("INSERT INTO saved_query_tags (query_id, tag) VALUES (?1, ?2)", params![q.id, t])?;
        }
    }
    tx.execute("DELETE FROM saved_query_versions WHERE query_id = ?1", [&q.id])?;
    let kept = &q.versions[..q.versions.len().min(MAX_VERSIONS)];
    for (i, v) in kept.iter().enumerate() {
        let seq = (kept.len() - i) as i64; // a mais recente fica com o maior seq
        tx.execute(
            "INSERT INTO saved_query_versions (query_id, seq, sql, cells, saved_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![q.id, seq, v.sql, v.cells.as_ref().map(|c| c.to_string()), v.saved_at],
        )?;
    }
    Ok(())
}

/// Cria ou substitui a consulta inteira (linha, tags e versões).
pub fn upsert(conn: &mut Connection, q: &SavedQuery) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    write_query(&tx, q)?;
    tx.commit()
}

pub fn delete(conn: &Connection, id: &str) -> rusqlite::Result<usize> {
    conn.execute("DELETE FROM saved_queries WHERE id = ?1", [id])
}

pub fn upsert_folder(conn: &Connection, f: &Folder) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO library_folders (id, name, parent_id, color, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, parent_id = excluded.parent_id, color = excluded.color",
        params![f.id, f.name, f.parent_id, f.color, f.created_at],
    )?;
    Ok(())
}

/// Remove a pasta e as subpastas; as consultas de dentro voltam para a raiz (nada se perde).
pub fn delete_folder(conn: &Connection, id: &str) -> rusqlite::Result<usize> {
    conn.execute("DELETE FROM library_folders WHERE id = ?1", [id])
}

/// Ordem manual: a posição de cada id é o seu índice na lista.
pub fn reorder(conn: &mut Connection, ids: &[String]) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    for (i, id) in ids.iter().enumerate() {
        tx.execute("UPDATE saved_queries SET position = ?1 WHERE id = ?2", params![i as i64, id])?;
    }
    tx.commit()
}

/// Importação em lote (migração da biblioteca em pasta/localStorage). Ids que já existem ficam
/// como estão. Devolve quantas consultas entraram.
pub fn import(conn: &mut Connection, folders: &[Folder], queries: &[SavedQuery]) -> rusqlite::Result<usize> {
    let tx = conn.transaction()?;
    // pais antes dos filhos: insere em passadas até não sobrar quem dependa de pasta ausente
    let mut pending: Vec<&Folder> = folders.iter().collect();
    let mut known: HashSet<String> = {
        let mut st = tx.prepare("SELECT id FROM library_folders")?;
        let ids = st.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<HashSet<_>>>()?;
        ids
    };
    while !pending.is_empty() {
        let before = pending.len();
        pending.retain(|f| {
            let ready = f.parent_id.as_ref().is_none_or(|p| known.contains(p));
            if ready {
                if !known.contains(&f.id) {
                    let _ = upsert_folder(&tx, f);
                }
                known.insert(f.id.clone());
            }
            !ready
        });
        if pending.len() == before {
            // pai que não existe: a pasta vai para a raiz
            for f in pending.drain(..) {
                let _ = upsert_folder(&tx, &Folder { parent_id: None, ..f.clone() });
                known.insert(f.id.clone());
            }
        }
    }
    let mut n = 0;
    for q in queries {
        let exists: Option<i64> = tx.query_row("SELECT 1 FROM saved_queries WHERE id = ?1", [&q.id], |r| r.get(0)).optional()?;
        if exists.is_some() {
            continue;
        }
        let mut q = q.clone();
        if q.folder_id.as_ref().is_some_and(|f| !known.contains(f)) {
            q.folder_id = None;
        }
        write_query(&tx, &q)?;
        n += 1;
    }
    tx.commit()?;
    Ok(n)
}

// ------------------------------------------------------------ preferências --

pub fn agent_docs(conn: &Connection) -> rusqlite::Result<bool> {
    let v: Option<String> = conn.query_row("SELECT value FROM settings WHERE key = ?1", [AGENT_DOCS_KEY], |r| r.get(0)).optional()?;
    Ok(v.as_deref() == Some("1"))
}

pub fn set_agent_docs(conn: &Connection, on: bool) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![AGENT_DOCS_KEY, if on { "1" } else { "0" }],
    )?;
    Ok(())
}

// ------------------------------------------------------- visão dos agentes --

/// `conn=valor` com aspas quando o valor tem espaço/aspas (mesma regra de `src/docfile.ts`).
fn token(key: &str, value: &str) -> String {
    if !value.is_empty() && !value.chars().any(|c| c.is_whitespace() || c == '"') {
        format!("{key}={value}")
    } else {
        format!("{key}=\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
    }
}

fn yaml(v: &str) -> String {
    serde_json::to_string(v).unwrap_or_default()
}

/// Nome de arquivo seguro (sem `/` nem caracteres que confundem o caminho).
fn file_base(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '-' } else { c })
        .collect();
    let t = cleaned.trim().trim_start_matches('.').trim();
    if t.is_empty() { "sem nome".into() } else { t.to_string() }
}

fn render_query(q: &SavedQuery) -> String {
    let mut parts = vec![token("id", &q.id)];
    if let Some(d) = &q.driver {
        parts.push(token("driver", d));
    }
    if let Some(c) = &q.conn {
        parts.push(token("conn", c));
    }
    if !q.tags.is_empty() {
        parts.push(token("tags", &q.tags.iter().map(|t| t.replace(',', " ")).collect::<Vec<_>>().join(",")));
    }
    if let Some(d) = q.description.as_deref().filter(|d| !d.trim().is_empty()) {
        parts.push(token("description", &d.replace(['\r', '\n'], " ")));
    }
    let sql = q.versions.first().map(|v| v.sql.replace("\r\n", "\n")).unwrap_or_default();
    format!("-- belt.ran: {}\n{}{}", parts.join(" "), sql, if sql.ends_with('\n') { "" } else { "\n" })
}

fn render_doc(q: &SavedQuery) -> String {
    let mut fm = vec![format!("id: {}", yaml(&q.id))];
    if let Some(e) = &q.emoji {
        fm.push(format!("emoji: {}", yaml(e)));
    }
    if let Some(d) = &q.driver {
        fm.push(format!("driver: {d}"));
    }
    if let Some(c) = &q.conn {
        fm.push(format!("conn: {}", yaml(c)));
    }
    if !q.tags.is_empty() {
        fm.push(format!("tags: [{}]", q.tags.iter().map(|t| yaml(t)).collect::<Vec<_>>().join(", ")));
    }
    if let Some(d) = q.description.as_deref().filter(|d| !d.trim().is_empty()) {
        fm.push(format!("description: {}", yaml(d)));
    }
    let cells = q.versions.first().and_then(|v| v.cells.as_ref()).and_then(Value::as_array).cloned().unwrap_or_default();
    let body: Vec<String> = cells
        .iter()
        .map(|c| {
            let s = |k: &str| c.get(k).and_then(Value::as_str).unwrap_or("").to_string();
            let kind = s("kind");
            let text = s("text").trim_end().to_string();
            // a conexão do bloco pelo nome (o front grava `connLabel`); senão o que houver
            let conn = [s("connLabel"), s("connName"), s("profileId")].into_iter().find(|v| !v.is_empty());
            let info = |lang: &str| match &conn {
                Some(cn) => format!("{lang} {}", token("conn", cn)),
                None => lang.to_string(),
            };
            match kind.as_str() {
                "sql" => format!("```{}\n{}\n```", info("sql"), text),
                "chart" => {
                    let cfg = c.get("chart").map(|ch| {
                        format!(
                            "-- chart: label={} value={} type={}\n",
                            ch.get("label").and_then(Value::as_i64).unwrap_or(0),
                            ch.get("value").and_then(Value::as_i64).unwrap_or(1),
                            ch.get("type").and_then(Value::as_str).unwrap_or("bar")
                        )
                    });
                    format!("```{}\n{}{}\n```", info("chart"), cfg.unwrap_or_default(), text)
                }
                _ => text,
            }
        })
        .collect();
    format!("---\n{}\n---\n\n{}\n", fm.join("\n"), body.join("\n\n").trim_end())
}

/// A biblioteca como arquivos virtuais `(caminho, conteúdo)`, para o servidor MCP.
pub fn agent_files(lib: &Library) -> Vec<(String, String)> {
    let by_id: HashMap<&str, &Folder> = lib.folders.iter().map(|f| (f.id.as_str(), f)).collect();
    let folder_path = |start: Option<&str>| {
        let mut parts = Vec::new();
        let mut id: Option<String> = start.map(str::to_string);
        for _ in 0..64 {
            // 64 níveis no máximo: um ciclo de pastas não trava
            let Some(f) = id.as_deref().and_then(|i| by_id.get(i)) else { break };
            parts.push(file_base(&f.name));
            id = f.parent_id.clone();
        }
        parts.reverse();
        parts.join("/")
    };
    let mut taken = HashSet::new();
    let mut out = Vec::new();
    let mut items: Vec<&SavedQuery> = lib.queries.iter().collect();
    items.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    for q in items {
        let dir = folder_path(q.folder_id.as_deref());
        let ext = if q.kind == "doc" { "md" } else { "sql" };
        let base = file_base(&q.name);
        let mut path = if dir.is_empty() { format!("{base}.{ext}") } else { format!("{dir}/{base}.{ext}") };
        let mut n = 2;
        while !taken.insert(path.to_lowercase()) {
            path = if dir.is_empty() { format!("{base} ({n}).{ext}") } else { format!("{dir}/{base} ({n}).{ext}") };
            n += 1;
        }
        let content = if q.kind == "doc" { render_doc(q) } else { render_query(q) };
        out.push((path, content));
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

// ---------------------------------------------------------- comandos Tauri --

fn open() -> Result<Connection, String> {
    crate::store::open()
}

#[tauri::command]
pub fn library_load() -> Result<Library, String> {
    load(&open()?).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_upsert(query: SavedQuery) -> Result<(), String> {
    upsert(&mut open()?, &query).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_delete(id: String) -> Result<(), String> {
    delete(&open()?, &id).map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_upsert_folder(folder: Folder) -> Result<(), String> {
    upsert_folder(&open()?, &folder).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_delete_folder(id: String) -> Result<(), String> {
    delete_folder(&open()?, &id).map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_reorder(ids: Vec<String>) -> Result<(), String> {
    reorder(&mut open()?, &ids).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_import(folders: Vec<Folder>, queries: Vec<SavedQuery>) -> Result<usize, String> {
    import(&mut open()?, &folders, &queries).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_set_agent_docs(on: bool) -> Result<(), String> {
    set_agent_docs(&open()?, on).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn q(id: &str, name: &str, folder: Option<&str>, sql: &str) -> SavedQuery {
        SavedQuery {
            id: id.into(),
            name: name.into(),
            kind: "query".into(),
            emoji: None,
            driver: Some("postgres".into()),
            created_at: 1,
            updated_at: 2,
            folder_id: folder.map(Into::into),
            tags: vec!["vendas".into(), "VENDAS".into(), "agent".into()],
            description: Some("Top clientes do mês".into()),
            starred: true,
            params: Some(json!({ "mes": "12" })),
            versions: vec![
                Version { sql: sql.into(), cells: None, saved_at: 2 },
                Version { sql: "select 0".into(), cells: None, saved_at: 1 },
            ],
            conn: Some("Loja produção".into()),
            position: 0,
        }
    }

    fn folder(id: &str, name: &str, parent: Option<&str>) -> Folder {
        Folder { id: id.into(), name: name.into(), parent_id: parent.map(Into::into), color: Some("#57c9a5".into()), created_at: 1 }
    }

    #[test]
    fn grava_e_le_a_consulta_inteira() {
        let mut c = crate::store::memory();
        upsert_folder(&c, &folder("f1", "Relatórios", None)).unwrap();
        upsert(&mut c, &q("q1", "Top clientes", Some("f1"), "select * from clientes")).unwrap();
        let lib = load(&c).unwrap();
        let got = &lib.queries[0];
        assert_eq!(got.tags, ["agent", "vendas"], "tag repetida (sem caixa) entra uma vez");
        assert_eq!(got.versions.len(), 2);
        assert_eq!(got.versions[0].sql, "select * from clientes", "a mais recente primeiro");
        assert_eq!(got.params, Some(json!({ "mes": "12" })));
        assert!(got.starred);
        // regravar substitui (não duplica) tags e versões
        let mut next = got.clone();
        next.tags = vec!["mensal".into()];
        next.versions.insert(0, Version { sql: "select 2".into(), cells: None, saved_at: 3 });
        upsert(&mut c, &next).unwrap();
        let lib = load(&c).unwrap();
        assert_eq!(lib.queries[0].tags, ["mensal"]);
        assert_eq!(lib.queries[0].versions.len(), 3);
    }

    #[test]
    fn apagar_pasta_leva_subpastas_e_devolve_consultas_para_a_raiz() {
        let mut c = crate::store::memory();
        upsert_folder(&c, &folder("f1", "A", None)).unwrap();
        upsert_folder(&c, &folder("f2", "B", Some("f1"))).unwrap();
        upsert(&mut c, &q("q1", "x", Some("f2"), "select 1")).unwrap();
        delete_folder(&c, "f1").unwrap();
        let lib = load(&c).unwrap();
        assert!(lib.folders.is_empty());
        assert_eq!(lib.queries[0].folder_id, None);
        // apagar a consulta leva tags e versões junto
        delete(&c, "q1").unwrap();
        let n: i64 = c.query_row("SELECT COUNT(*) FROM saved_query_versions", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn importa_sem_duplicar_e_com_pai_fora_de_ordem() {
        let mut c = crate::store::memory();
        let folders = [folder("f2", "B", Some("f1")), folder("f1", "A", None), folder("f9", "Órfã", Some("sumiu"))];
        let n = import(&mut c, &folders, &[q("q1", "x", Some("f2"), "select 1"), q("q2", "y", Some("nada"), "select 2")]).unwrap();
        assert_eq!(n, 2);
        assert_eq!(import(&mut c, &folders, &[q("q1", "x", None, "outro")]).unwrap(), 0, "id existente fica");
        let lib = load(&c).unwrap();
        assert_eq!(lib.folders.len(), 3);
        assert_eq!(lib.folders.iter().find(|f| f.id == "f9").unwrap().parent_id, None);
        assert_eq!(lib.queries.iter().find(|x| x.id == "q2").unwrap().folder_id, None);
    }

    #[test]
    fn opt_in_dos_agentes_e_arquivos_virtuais() {
        let mut c = crate::store::memory();
        assert!(!agent_docs(&c).unwrap());
        set_agent_docs(&c, true).unwrap();
        assert!(agent_docs(&c).unwrap());
        upsert_folder(&c, &folder("f1", "Relatórios", None)).unwrap();
        upsert(&mut c, &q("q1", "Top clientes", Some("f1"), "select * from clientes")).unwrap();
        upsert(&mut c, &q("q2", "Top clientes", Some("f1"), "select 2")).unwrap();
        let mut doc = q("d1", "Recompra", None, "");
        doc.kind = "doc".into();
        doc.versions = vec![Version {
            sql: String::new(),
            cells: Some(json!([
                { "id": "c1", "kind": "md", "text": "# Recompra" },
                { "id": "c2", "kind": "sql", "text": "SELECT 1", "profileId": "p1", "connLabel": "Loja produção" }
            ])),
            saved_at: 1,
        }];
        upsert(&mut c, &doc).unwrap();
        let files = agent_files(&load(&c).unwrap());
        let paths: Vec<_> = files.iter().map(|f| f.0.as_str()).collect();
        assert_eq!(paths, ["Recompra.md", "Relatórios/Top clientes (2).sql", "Relatórios/Top clientes.sql"]);
        let sql = &files.iter().find(|f| f.0 == "Relatórios/Top clientes.sql").unwrap().1;
        assert!(sql.starts_with("-- belt.ran: id=q1 driver=postgres conn=\"Loja produção\" tags=agent,vendas"));
        assert!(sql.ends_with("select * from clientes\n"));
        // o formato é o mesmo que o servidor MCP já sabe ler
        let info = crate::agent::docs::doc_info("Relatórios/Top clientes.sql", sql);
        assert_eq!(info.conn.as_deref(), Some("Loja produção"));
        assert_eq!(info.description.as_deref(), Some("Top clientes do mês"));
        let md = &files[0].1;
        let blocks = crate::agent::docs::runbook_blocks("Recompra.md", md);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].conn.as_deref(), Some("Loja produção"));
        assert_eq!(blocks[0].text, "SELECT 1");
    }
}
