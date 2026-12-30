//! Lista de objetos que o Gate expõe ao agente (`allowObjects`): tabelas/coleções permitidas, o resto é
//! recusado. Reduz o que um agente (ou uma injeção dentro dele) consegue alcançar e o que vai ao provedor.
//!
//! Forma dos padrões: `tabela`, `schema.tabela`, `schema.*`, `*.tabela`, `prefixo_*` (sem caixa).
//!
//! **Garantia honesta:** isto é conferido pelo belt.ran lendo o TEXTO da consulta, não pelo banco. Um view
//! permitido que lê uma tabela proibida, ou uma função, passa por aqui. A barreira de verdade é dar ao login
//! do Gate `SELECT` só nessas tabelas; esta lista é a segunda camada (e a que esconde o resto do `describe`).
//! Suportado: engines SQL e DynamoDB (PartiQL), MongoDB (coleções) e Kafka (tópicos). Redis e MCP não.

use crate::engine::types::DriverKind;

/// Schemas de sistema: revelam o catálogo inteiro, então ficam fora quando há lista de objetos.
const SYSTEM_SCHEMAS: &[&str] = &["information_schema", "pg_catalog", "sys", "mysql", "performance_schema", "pg_toast", "system"];

fn norm(s: &str) -> String {
    s.trim().trim_matches(['"', '`', '[', ']']).to_lowercase()
}

/// `name` (já `schema.tabela` ou só `tabela`) casa com algum padrão?
pub fn is_allowed(patterns: &[String], name: &str) -> bool {
    let n = norm_qualified(name);
    let last = n.rsplit('.').next().unwrap_or(&n).to_string();
    patterns.iter().any(|p| {
        let p = norm_qualified(p);
        if p.contains('.') {
            // Nome sem schema (`pedidos`) pode ser `public.pedidos`: casa com o padrão qualificado pela tabela,
            // mas nunca por um `schema.*` (qualquer tabela), senão o curinga liberaria tudo.
            let table = p.rsplit('.').next().unwrap_or(&p);
            glob(&p, &n) || (!n.contains('.') && table != "*" && glob(table, &n))
        } else {
            glob(&p, &last)
        }
    })
}

fn norm_qualified(s: &str) -> String {
    s.split('.').map(norm).collect::<Vec<_>>().join(".")
}

/// `*` casa qualquer trecho (inclusive vazio).
fn glob(pat: &str, text: &str) -> bool {
    let parts: Vec<&str> = pat.split('*').collect();
    if parts.len() == 1 {
        return pat == text;
    }
    let mut rest = text;
    for (i, part) in parts.iter().enumerate() {
        if part.is_empty() {
            continue;
        }
        match rest.find(part) {
            Some(pos) if i == 0 && pos != 0 => return false,
            Some(pos) => rest = &rest[pos + part.len()..],
            None => return false,
        }
    }
    parts.last().is_none_or(|l| l.is_empty() || text.ends_with(l))
}

/* --------------------------- relações no SQL --------------------------- */

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Word(String), // identificador ou palavra-chave, sem aspas, minúsculo
    Quoted(String),
    Dot,
    Comma,
    Open,
    Close,
    Other,
}

fn tokenize(sql: &str) -> Vec<Tok> {
    let c: Vec<char> = sql.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        if ch.is_whitespace() {
            i += 1;
        } else if ch == '-' && c.get(i + 1) == Some(&'-') {
            while i < c.len() && c[i] != '\n' {
                i += 1;
            }
        } else if ch == '/' && c.get(i + 1) == Some(&'*') {
            i += 2;
            while i + 1 < c.len() && !(c[i] == '*' && c[i + 1] == '/') {
                i += 1;
            }
            i += 2;
        } else if ch == '\'' {
            i += 1;
            while i < c.len() {
                if c[i] == '\'' {
                    if c.get(i + 1) == Some(&'\'') {
                        i += 2;
                        continue;
                    }
                    break;
                }
                i += 1;
            }
            i += 1;
            out.push(Tok::Other);
        } else if ch == '"' || ch == '`' || ch == '[' {
            let close = if ch == '[' { ']' } else { ch };
            let mut j = i + 1;
            let mut name = String::new();
            while j < c.len() && c[j] != close {
                name.push(c[j]);
                j += 1;
            }
            out.push(Tok::Quoted(name.to_lowercase()));
            i = j + 1;
        } else if ch.is_alphanumeric() || ch == '_' || ch == '$' || ch == '#' || ch == '@' {
            let mut j = i;
            let mut w = String::new();
            while j < c.len() && (c[j].is_alphanumeric() || c[j] == '_' || c[j] == '$' || c[j] == '#' || c[j] == '@') {
                w.push(c[j]);
                j += 1;
            }
            out.push(Tok::Word(w.to_lowercase()));
            i = j;
        } else {
            out.push(match ch {
                '.' => Tok::Dot,
                ',' => Tok::Comma,
                '(' => Tok::Open,
                ')' => Tok::Close,
                _ => Tok::Other,
            });
            i += 1;
        }
    }
    out
}

/// Palavras que NÃO são apelido de tabela (marcam o fim da referência).
const NOT_ALIAS: &[&str] = &[
    "where", "join", "inner", "left", "right", "full", "cross", "natural", "outer", "on", "using", "group", "order",
    "having", "limit", "offset", "union", "intersect", "except", "set", "values", "select", "returning", "window",
    "fetch", "for", "with", "final", "sample", "prewhere", "tablesample", "partition", "lateral", "straight_join",
    "into", "when", "then", "else", "end", "and", "or", "not", "as", "from", "format", "settings", "apply",
];

fn name_of(t: &Tok) -> Option<&str> {
    match t {
        Tok::Word(w) | Tok::Quoted(w) => Some(w),
        _ => None,
    }
}

/// Lê `a.b.c` a partir de `i`; devolve o nome e o próximo índice. `None` se não for nome (ex.: `(`).
fn read_qualified(toks: &[Tok], mut i: usize) -> Option<(String, usize)> {
    let first = name_of(toks.get(i)?)?;
    let mut parts = vec![first.to_string()];
    i += 1;
    while toks.get(i) == Some(&Tok::Dot) {
        match toks.get(i + 1).and_then(name_of) {
            Some(n) => {
                parts.push(n.to_string());
                i += 2;
            }
            None => break,
        }
    }
    Some((parts.join("."), i))
}

/// Relações (tabelas/views) que a consulta lê ou altera. CTEs ficam de fora (são nomes locais).
pub fn sql_relations(sql: &str) -> Vec<String> {
    let toks = tokenize(sql);
    // nomes de CTE: `with x as (`, `, y as (` (e `with recursive`)
    let mut ctes: Vec<String> = Vec::new();
    for i in 0..toks.len() {
        let Some(name) = name_of(&toks[i]) else { continue };
        let mut j = i + 1;
        if toks.get(j) == Some(&Tok::Open) {
            // lista de colunas do CTE: x (a, b) as (
            let mut depth = 0;
            while j < toks.len() {
                match toks[j] {
                    Tok::Open => depth += 1,
                    Tok::Close => {
                        depth -= 1;
                        if depth == 0 {
                            j += 1;
                            break;
                        }
                    }
                    _ => {}
                }
                j += 1;
            }
        }
        if toks.get(j) == Some(&Tok::Word("as".into())) && toks.get(j + 1) == Some(&Tok::Open) {
            let prev = i.checked_sub(1).and_then(|p| toks.get(p));
            let is_cte = matches!(prev, Some(Tok::Comma))
                || matches!(prev, Some(Tok::Word(w)) if w == "with" || w == "recursive");
            if is_cte {
                ctes.push(name.to_string());
            }
        }
    }
    let mut rels = Vec::new();
    let mut i = 0;
    while i < toks.len() {
        let Tok::Word(w) = &toks[i] else {
            i += 1;
            continue;
        };
        let starts = matches!(w.as_str(), "from" | "join" | "into" | "update" | "table" | "using");
        if !starts {
            i += 1;
            continue;
        }
        // `delete from`, `insert into`, `truncate table` caem aqui; `using` só conta depois de join/merge/delete (a
        // palavra vem também em `join x using (col)`): nesse caso o próximo token é `(` e é ignorado.
        let mut j = i + 1;
        loop {
            // pula ONLY / LATERAL / IF EXISTS
            while matches!(toks.get(j), Some(Tok::Word(x)) if matches!(x.as_str(), "only" | "lateral" | "if" | "exists" | "not")) {
                j += 1;
            }
            let Some((name, next)) = read_qualified(&toks, j) else { break };
            // `nome(` = função de tabela (generate_series, unnest…), não relação
            if toks.get(next) == Some(&Tok::Open) {
                j = next;
                break;
            }
            if !ctes.contains(&name) {
                rels.push(name);
            }
            j = next;
            // apelido: `as x` ou `x`
            if matches!(toks.get(j), Some(Tok::Word(a)) if a == "as") {
                j += 1;
            }
            if toks.get(j).and_then(name_of).is_some() {
                let is_kw = matches!(&toks[j], Tok::Word(a) if NOT_ALIAS.contains(&a.as_str()));
                if !is_kw {
                    j += 1;
                }
            }
            // `from a, b`: vírgula = outra relação (só no contexto de FROM)
            if w == "from" && toks.get(j) == Some(&Tok::Comma) {
                j += 1;
                continue;
            }
            break;
        }
        i = j.max(i + 1);
    }
    rels
}

fn mongo_collections(text: &str) -> Vec<String> {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r#"(?i)\bdb\s*\.\s*([A-Za-z0-9_$-]+)\s*\."#).unwrap());
    re.captures_iter(text).map(|c| c[1].to_string()).collect()
}

fn kafka_topic(text: &str) -> Option<String> {
    let mut t = text.split_whitespace();
    let head = t.next()?.to_lowercase();
    matches!(head.as_str(), "consume" | "produce" | "lag").then(|| t.next().map(str::to_string)).flatten()
}

/// O engine suporta a lista de objetos?
pub fn supported(driver: DriverKind) -> bool {
    !matches!(driver, DriverKind::Redis | DriverKind::Mcp)
}

/// Primeiro objeto citado que NÃO está na lista (para a mensagem de recusa); `None` = tudo permitido.
pub fn violation(driver: DriverKind, text: &str, patterns: &[String]) -> Option<String> {
    if patterns.is_empty() || !supported(driver) {
        return None;
    }
    let names: Vec<String> = match driver {
        DriverKind::Mongodb => mongo_collections(text),
        DriverKind::Kafka => kafka_topic(text).into_iter().collect(),
        DriverKind::Dynamodb => {
            // DSL: `scan T` / `describe T`; PartiQL: lê como SQL
            let mut t = text.split_whitespace();
            match (t.next().map(str::to_lowercase), t.next()) {
                (Some(h), Some(n)) if h == "scan" || h == "describe" => vec![n.to_string()],
                _ => sql_relations(text),
            }
        }
        _ => sql_relations(text),
    };
    for n in names {
        let schema = n.split('.').next().unwrap_or("");
        let top = n.split('.').next_back().unwrap_or(&n);
        if SYSTEM_SCHEMAS.contains(&norm(schema).as_str()) && n.contains('.') && !is_allowed(patterns, &n) {
            return Some(n);
        }
        if SYSTEM_SCHEMAS.contains(&norm(top).as_str()) && !is_allowed(patterns, &n) {
            return Some(n);
        }
        if !is_allowed(patterns, &n) {
            return Some(n);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use DriverKind::*;

    fn pats(p: &[&str]) -> Vec<String> {
        p.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn padroes_casam_sem_caixa_com_curinga() {
        let p = pats(&["pedidos", "vendas.*", "tmp_*", "public.clientes"]);
        assert!(is_allowed(&p, "PEDIDOS"));
        assert!(is_allowed(&p, "public.pedidos"));
        assert!(is_allowed(&p, "vendas.itens"));
        assert!(is_allowed(&p, "tmp_x"));
        assert!(is_allowed(&p, "public.clientes"));
        assert!(is_allowed(&p, "clientes"));
        assert!(!is_allowed(&p, "rh.clientes"));
        assert!(!is_allowed(&p, "salarios"));
        assert!(!is_allowed(&p, "pedidos_old"));
    }

    #[test]
    fn extrai_relacoes_de_sql_real() {
        assert_eq!(sql_relations("select * from pedidos"), ["pedidos"]);
        assert_eq!(sql_relations("SELECT a FROM public.pedidos p JOIN \"Itens\" i ON i.p = p.id"), ["public.pedidos", "itens"]);
        assert_eq!(sql_relations("select * from a, b c, d as e where 1=1"), ["a", "b", "d"]);
        assert_eq!(sql_relations("select * from (select * from secreto) x"), ["secreto"]);
        assert_eq!(sql_relations("with t as (select * from pedidos), u as (select * from t) select * from u"), ["pedidos"]);
        assert_eq!(sql_relations("select * from generate_series(1,3) g"), Vec::<String>::new());
        assert_eq!(sql_relations("select x from [dbo].[Vendas] with (nolock)"), ["dbo.vendas"]);
        assert_eq!(sql_relations("update clientes set a = 1 where id in (select id from rh.folha)"), ["clientes", "rh.folha"]);
        assert_eq!(sql_relations("delete from a using b where a.id = b.id"), ["a", "b"]);
        assert_eq!(sql_relations("insert into log select * from pedidos"), ["log", "pedidos"]);
        assert_eq!(sql_relations("select * from a join b using (id)"), ["a", "b"]);
        assert_eq!(sql_relations("select 'from segredo' from pedidos -- from x\n"), ["pedidos"]);
        assert_eq!(sql_relations("select 1"), Vec::<String>::new());
    }

    #[test]
    fn recusa_o_que_esta_fora_da_lista() {
        let p = pats(&["pedidos", "clientes"]);
        assert_eq!(violation(Postgres, "select * from pedidos p join clientes c on 1=1", &p), None);
        assert_eq!(violation(Postgres, "select * from pedidos, salarios", &p).as_deref(), Some("salarios"));
        assert_eq!(violation(Postgres, "select * from (select * from rh.folha) x", &p).as_deref(), Some("rh.folha"));
        assert_eq!(violation(Postgres, "select * from information_schema.tables", &p).as_deref(), Some("information_schema.tables"));
        assert_eq!(violation(Postgres, "with x as (select 1) select * from x", &p), None);
        assert_eq!(violation(Postgres, "select * from pg_catalog.pg_tables", &p).as_deref(), Some("pg_catalog.pg_tables"));
        // lista vazia = sem restrição
        assert_eq!(violation(Postgres, "select * from qualquer", &[]), None);
    }

    #[test]
    fn mongo_kafka_dynamo_e_engines_sem_suporte() {
        let p = pats(&["pedidos"]);
        assert_eq!(violation(Mongodb, "db.pedidos.find({})", &p), None);
        assert_eq!(violation(Mongodb, "db.segredos.find({})", &p).as_deref(), Some("segredos"));
        assert_eq!(violation(Kafka, "consume pedidos from latest", &p), None);
        assert_eq!(violation(Kafka, "consume financeiro limit 5", &p).as_deref(), Some("financeiro"));
        assert_eq!(violation(Dynamodb, "scan pedidos limit 5", &p), None);
        assert_eq!(violation(Dynamodb, "SELECT * FROM \"folha\"", &p).as_deref(), Some("folha"));
        // Redis e MCP não têm a lista: nunca bloqueia por ela (a UI não oferece o campo)
        assert_eq!(violation(Redis, "GET qualquer", &p), None);
        assert!(!supported(Mcp));
    }
}
