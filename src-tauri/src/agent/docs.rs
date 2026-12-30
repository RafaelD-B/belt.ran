//! Cadernos para agentes: o `beltran mcp` expõe a BIBLIOTECA do app (as consultas salvas e os
//! runbooks do time) em modo leitura — `list_docs`, `read_doc` e `run_doc`. Opt-in: só com
//! «Agentes podem ler» ligado no app.
//!
//! A biblioteca mora no banco interno (`beltran.db`, ver `library.rs`); aqui ela chega como
//! «arquivos virtuais» `(caminho, conteúdo)` no formato texto de sempre (`Pasta/Nome.sql` com o
//! cabeçalho `-- belt.ran:`, `.md` com frontmatter). O agente só alcança o que está nessa lista.

use serde_json::{json, Value};

/// Maior documento devolvido por `read_doc` (o resto é cortado).
const MAX_DOC_BYTES: usize = 200_000;

/// A biblioteca para os agentes: `None` = opt-in desligado (ou banco indisponível).
pub fn load_files() -> Option<Vec<(String, String)>> {
    let conn = crate::store::open().ok()?;
    let lib = crate::library::load(&conn).ok()?;
    lib.agent_docs.then(|| crate::library::agent_files(&lib))
}

/// O conteúdo de `rel` na biblioteca (o caminho tem de ser um dos de `list_docs`).
pub fn find<'a>(files: &'a [(String, String)], rel: &str) -> Result<&'a str, String> {
    let rel = rel.trim().trim_start_matches("./");
    if rel.is_empty() {
        return Err("`path` is required (as returned by list_docs).".into());
    }
    files
        .iter()
        .find(|(p, _)| p == rel)
        .or_else(|| files.iter().find(|(p, _)| p.eq_ignore_ascii_case(rel)))
        .map(|(_, c)| c.as_str())
        .ok_or_else(|| format!("no such document: {rel} (use a path from list_docs)"))
}

/// Metadados que valem a pena para o agente escolher o que ler.
#[derive(Debug, Clone, PartialEq)]
pub struct DocInfo {
    pub path: String,
    pub name: String,
    pub kind: &'static str,
    pub tags: Vec<String>,
    pub description: Option<String>,
    pub conn: Option<String>,
}

fn unquote(v: &str) -> String {
    let v = v.trim();
    if v.starts_with('"') {
        if let Ok(s) = serde_json::from_str::<String>(v) {
            return s;
        }
    }
    v.trim_matches('"').to_string()
}

/// `chave=valor` / `chave="valor com espaço"` do cabeçalho `-- belt.ran:`.
fn header_token(line: &str, key: &str) -> Option<String> {
    let pat = format!("{key}=");
    let mut from = 0;
    while let Some(i) = line[from..].find(&pat) {
        let at = from + i;
        let boundary = at == 0 || line[..at].ends_with(' ') || line[..at].ends_with(':');
        let rest = &line[at + pat.len()..];
        if boundary {
            if let Some(q) = rest.strip_prefix('"') {
                let mut out = String::new();
                let mut chars = q.chars();
                while let Some(c) = chars.next() {
                    match c {
                        '\\' => out.extend(chars.next()),
                        '"' => break,
                        c => out.push(c),
                    }
                }
                return Some(out);
            }
            return Some(rest.split_whitespace().next().unwrap_or("").to_string());
        }
        from = at + pat.len();
    }
    None
}

/// Lê os metadados do topo do arquivo (frontmatter do `.md`, cabeçalho do `.sql`).
pub fn doc_info(rel: &str, content: &str) -> DocInfo {
    let file = rel.rsplit('/').next().unwrap_or(rel);
    let is_md = file.to_lowercase().ends_with(".md");
    let name = file.rsplit_once('.').map(|(n, _)| n).unwrap_or(file).to_string();
    let mut info = DocInfo {
        path: rel.to_string(),
        name,
        kind: if is_md { "notebook" } else { "query" },
        tags: Vec::new(),
        description: None,
        conn: None,
    };
    let text = content.replace("\r\n", "\n");
    if is_md {
        if let Some(rest) = text.strip_prefix("---\n") {
            let end = rest.find("\n---").unwrap_or(0);
            for line in rest[..end].lines() {
                let Some((k, v)) = line.split_once(':') else { continue };
                match k.trim() {
                    "description" => info.description = Some(unquote(v)),
                    "conn" => info.conn = Some(unquote(v)),
                    "tags" => {
                        info.tags = v
                            .trim()
                            .trim_start_matches('[')
                            .trim_end_matches(']')
                            .split(',')
                            .map(unquote)
                            .filter(|t| !t.is_empty())
                            .collect()
                    }
                    _ => {}
                }
            }
        }
    } else if let Some(line) = text.lines().next().and_then(|l| l.strip_prefix("-- belt.ran:")) {
        info.description = header_token(line, "description");
        info.conn = header_token(line, "conn");
        if let Some(t) = header_token(line, "tags") {
            info.tags = t.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
        }
    }
    info
}

/// `list_docs`: os cadernos/consultas da biblioteca, com filtro opcional (nome,
/// tags, descrição e conteúdo, sem caixa).
pub fn list_docs(files: &[(String, String)], filter: Option<&str>) -> Result<Value, String> {
    let needle = filter.map(str::trim).filter(|s| !s.is_empty()).map(str::to_lowercase);
    let docs: Vec<Value> = files
        .iter()
        .cloned()
        .filter(|(rel, content)| match &needle {
            None => true,
            Some(n) => rel.to_lowercase().contains(n) || content.to_lowercase().contains(n),
        })
        .map(|(rel, content)| {
            let i = doc_info(&rel, &content);
            let mut v = json!({ "path": i.path, "name": i.name, "kind": i.kind });
            if !i.tags.is_empty() {
                v["tags"] = json!(i.tags);
            }
            if let Some(d) = i.description {
                v["description"] = json!(d);
            }
            if let Some(c) = i.conn {
                v["connection"] = json!(c);
            }
            if is_runbook(&rel, &content) {
                v["runnable"] = json!(true);
                let mut params: Vec<String> = Vec::new();
                for b in runbook_blocks(&rel, &content) {
                    for p in find_params(&b.text) {
                        if !params.contains(&p) {
                            params.push(p);
                        }
                    }
                }
                if !params.is_empty() {
                    v["params"] = json!(params);
                }
            }
            v
        })
        .collect();
    Ok(Value::Array(docs))
}

/// `read_doc`: o documento inteiro (markdown ou SQL).
pub fn read_doc(files: &[(String, String)], rel: &str) -> Result<Value, String> {
    let mut content = find(files, rel)?.to_string();
    let rel = rel.trim().trim_start_matches("./");
    let truncated = content.len() > MAX_DOC_BYTES;
    if truncated {
        let mut cut = MAX_DOC_BYTES;
        while !content.is_char_boundary(cut) {
            cut -= 1;
        }
        content.truncate(cut);
    }
    let info = doc_info(rel, &content);
    let mut v = json!({ "path": rel, "kind": info.kind, "content": content });
    if truncated {
        v["truncated"] = json!(true);
    }
    Ok(v)
}

// ------------------------------------------------------------ runbooks --

/// Tag que marca um caderno/consulta como runbook que o agente pode EXECUTAR.
pub const RUNBOOK_TAG: &str = "agent";

/// Um bloco executável do runbook.
#[derive(Debug, Clone, PartialEq)]
pub struct Block {
    /// Posição (1-based) entre os blocos executáveis.
    pub index: usize,
    /// Conexão do bloco (`conn=`), pelo nome; senão a do documento.
    pub conn: Option<String>,
    pub text: String,
}

/// Blocos SQL/gráfico de um `.md` (cercas ```sql / ```chart) ou o `.sql` inteiro.
pub fn runbook_blocks(rel: &str, content: &str) -> Vec<Block> {
    let info = doc_info(rel, content);
    let text = content.replace("\r\n", "\n");
    if info.kind == "query" {
        let body = match text.split_once('\n') {
            Some((first, rest)) if first.starts_with("-- belt.ran:") => rest.to_string(),
            _ => text.clone(),
        };
        return vec![Block { index: 1, conn: info.conn, text: body.trim().to_string() }];
    }
    let mut out = Vec::new();
    let mut lines = text.lines();
    while let Some(line) = lines.next() {
        let Some(rest) = line.strip_prefix("```") else { continue };
        let lang = rest.split_whitespace().next().unwrap_or("").to_lowercase();
        let mut body = Vec::new();
        for l in lines.by_ref() {
            if l.trim_end() == "```" {
                break;
            }
            body.push(l);
        }
        if lang == "sql" || lang == "chart" {
            let conn = header_token(rest, "conn").filter(|c| !c.is_empty()).or_else(|| info.conn.clone());
            let joined = body.join("\n");
            out.push(Block { index: out.len() + 1, conn, text: joined.trim().to_string() });
        }
    }
    out
}

/// Parâmetros `:nome` (mesma regra do app, `src/sqlcursor.ts`): `::` é cast.
pub fn find_params(text: &str) -> Vec<String> {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r"(^|[^:]):([a-zA-Z_]\w*)").unwrap());
    let mut seen = Vec::new();
    for c in re.captures_iter(text) {
        let n = c[2].to_string();
        if !seen.contains(&n) {
            seen.push(n);
        }
    }
    seen
}

/// Substitui `:nome`. SQL: literal escapado (`''` dobrado; vazio = NULL).
/// Engines de comando: valor cru, por isso só caracteres seguros.
pub fn bind_params(
    text: &str,
    values: &serde_json::Map<String, Value>,
    sql: bool,
) -> Result<String, String> {
    let missing: Vec<String> = find_params(text).into_iter().filter(|n| !values.contains_key(n)).collect();
    if !missing.is_empty() {
        return Err(format!("missing params: {}", missing.join(", ")));
    }
    let as_text = |v: &Value| match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    };
    let used = find_params(text);
    for (k, v) in values.iter().filter(|(k, _)| used.contains(k)) {
        let s = as_text(v);
        if !sql && !s.chars().all(|c| c.is_ascii_alphanumeric() || "_@.:-/".contains(c)) {
            return Err(format!("param `{k}` has characters not allowed for this engine (letters, digits, _ @ . : - / only)"));
        }
    }
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r"(^|[^:]):([a-zA-Z_]\w*)").unwrap());
    Ok(re
        .replace_all(text, |c: &regex::Captures| {
            let v = as_text(&values[&c[2]]);
            let lit = if !sql {
                v
            } else if v.is_empty() {
                "NULL".to_string()
            } else {
                format!("'{}'", v.replace('\'', "''"))
            };
            format!("{}{}", &c[1], lit)
        })
        .into_owned())
}

/// O runbook pode ser executado pelo agente? Só com a tag `agent`.
pub fn is_runbook(rel: &str, content: &str) -> bool {
    doc_info(rel, content).tags.iter().any(|t| t.eq_ignore_ascii_case(RUNBOOK_TAG))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lib() -> Vec<(String, String)> {
        vec![
            (
                "Recompra.md".into(),
                "---\nid: d1\nconn: loja-producao\ntags: [vendas, mensal]\ndescription: \"Recompra: por canal\"\n---\n\n# Recompra\n\n```sql\nSELECT 1\n```\n".into(),
            ),
            (
                "Relatórios/Top clientes.sql".into(),
                "-- belt.ran: id=q1 driver=postgres conn=\"Demo (local)\" tags=top,vip\nSELECT * FROM clientes\n".into(),
            ),
        ]
    }

    #[test]
    fn list_docs_lista_md_e_sql_com_metadados() {
        let v = list_docs(&lib(), None).unwrap();
        let arr = v.as_array().unwrap();
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0]["path"], "Recompra.md");
        assert_eq!(arr[0]["kind"], "notebook");
        assert_eq!(arr[0]["connection"], "loja-producao");
        assert_eq!(arr[0]["tags"], json!(["vendas", "mensal"]));
        assert_eq!(arr[0]["description"], "Recompra: por canal");
        assert_eq!(arr[1]["path"], "Relatórios/Top clientes.sql");
        assert_eq!(arr[1]["kind"], "query");
        assert_eq!(arr[1]["connection"], "Demo (local)");
        assert_eq!(arr[1]["tags"], json!(["top", "vip"]));
        // filtro sem caixa, no nome ou no conteúdo
        let f = list_docs(&lib(), Some("CLIENTES")).unwrap();
        assert_eq!(f.as_array().unwrap().len(), 1);
    }

    #[test]
    fn read_doc_devolve_o_documento_e_so_os_da_lista() {
        let v = read_doc(&lib(), "Relatórios/Top clientes.sql").unwrap();
        assert_eq!(v["kind"], "query");
        assert!(v["content"].as_str().unwrap().contains("SELECT * FROM clientes"));
        assert!(v.get("truncated").is_none());
        for bad in ["../profiles.json", "/etc/passwd", "nada.md", ""] {
            assert!(read_doc(&lib(), bad).is_err(), "deveria recusar {bad:?}");
        }
    }

    #[test]
    fn runbook_blocos_params_e_tag() {
        let md = "---\nid: r1\nconn: loja\ntags: [agent, vendas]\n---\n\n# Recompra\n\n```sql\nselect * from pedidos where dia = :dia\n```\n\ntexto\n\n```sql conn=\"Demo (local)\"\nselect :dia::date, :canal\n```\n";
        let b = runbook_blocks("R.md", md);
        assert_eq!(b.len(), 2);
        assert_eq!((b[0].index, b[0].conn.as_deref()), (1, Some("loja")));
        assert_eq!(b[1].conn.as_deref(), Some("Demo (local)"));
        assert_eq!(find_params(&b[1].text), ["dia", "canal"]);
        assert!(is_runbook("R.md", md));
        assert!(!is_runbook("x.md", "---\nid: x\ntags: [vendas]\n---\n"));
        let vals: serde_json::Map<String, Value> = serde_json::from_str(r#"{"dia":"2024-01-01","canal":"o'site"}"#).unwrap();
        assert_eq!(bind_params(&b[1].text, &vals, true).unwrap(), "select '2024-01-01'::date, 'o''site'");
        assert_eq!(bind_params(&b[0].text, &serde_json::Map::new(), true).unwrap_err(), "missing params: dia");
        let raw: serde_json::Map<String, Value> = serde_json::from_str(r#"{"id":"42 ; FLUSHALL"}"#).unwrap();
        assert!(bind_params("GET user::id", &raw, false).is_ok(), "`::` não é parâmetro: valor não usado não é validado");
        assert!(bind_params("GET user:x :id", &raw, false).is_err(), "valor cru inseguro recusado");
        let sql_file = "-- belt.ran: id=q1 conn=loja tags=agent\nselect 1\n";
        let b = runbook_blocks("Q.sql", sql_file);
        assert_eq!((b.len(), b[0].text.as_str(), b[0].conn.as_deref()), (1, "select 1", Some("loja")));
    }
}
