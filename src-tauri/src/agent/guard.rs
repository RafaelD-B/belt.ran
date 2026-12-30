//! Guarda de escrita dos agentes (subcomando `beltran mcp`).
//!
//! As guardas do app vivem no front (`dmlguard.ts`, `mongoquery.ts`,
//! `mcpguard.ts`, o `produce` do Kafka no `useQueryRunner`) e só rodam com a
//! janela aberta. Isto é o porte delas para o Rust. Os vetores em
//! `tests/fixtures/write_guard.json` são lidos aqui e no vitest
//! (`src/writeguard.test.ts`) — as duas implementações não divergem.
//!
//! Onde o front ainda não tem guarda (ACLs do Kafka), o agente é mais
//! estrito: na dúvida, é escrita.

use crate::engine::types::DriverKind;

/// True se o comando escreve/muda algo no servidor (bloqueado para agentes em
/// conexões de produção ou somente-leitura).
pub fn is_write(driver: DriverKind, text: &str) -> bool {
    match driver {
        DriverKind::Postgres
        | DriverKind::Mysql
        | DriverKind::Sqlite
        | DriverKind::Sqlserver
        | DriverKind::Clickhouse
        | DriverKind::Doris
        // DynamoDB: DSL (tables/describe/scan) é leitura; PartiQL cai na regra SQL.
        | DriverKind::Dynamodb => is_write_sql(text),
        DriverKind::Mongodb => is_mongo_write(text),
        DriverKind::Kafka => is_kafka_write(text),
        DriverKind::Mcp => is_mcp_side_effect(text),
        DriverKind::Redis => is_redis_write(text),
    }
}

/* ------------------------------- SQL ------------------------------- */

/// Mesma lista de `WRITE_KEYWORDS` em `src/dmlguard.ts`.
const SQL_WRITE_KEYWORDS: &[&str] = &[
    "insert", "update", "delete", "truncate", "drop", "alter", "create", "grant", "revoke",
    "replace", "merge", "call", "comment", "vacuum", "reindex", "cluster", "copy", "rename",
];

/// Porte de `stripComments`: `-- …` até o fim da linha e `/* … */` viram espaço.
fn strip_comments(sql: &str) -> String {
    let c: Vec<char> = sql.chars().collect();
    let mut out = String::with_capacity(sql.len());
    let mut i = 0;
    while i < c.len() {
        if c[i] == '-' && c.get(i + 1) == Some(&'-') {
            while i < c.len() && c[i] != '\n' {
                i += 1;
            }
            out.push(' ');
            continue;
        }
        if c[i] == '/' && c.get(i + 1) == Some(&'*') {
            let close = (i + 2..c.len().saturating_sub(1)).find(|&j| c[j] == '*' && c[j + 1] == '/');
            if let Some(j) = close {
                out.push(' ');
                i = j + 2;
                continue;
            }
            // Sem `*/`: a regex do front não casa — mantém o texto.
        }
        out.push(c[i]);
        i += 1;
    }
    out
}

/// Porte de `splitStatements`: divide por `;` fora de aspas.
fn split_statements(sql: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    for ch in sql.chars() {
        match quote {
            Some(q) => {
                cur.push(ch);
                if ch == q {
                    quote = None;
                }
            }
            None if ch == '\'' || ch == '"' || ch == '`' => {
                quote = Some(ch);
                cur.push(ch);
            }
            None if ch == ';' => out.push(std::mem::take(&mut cur)),
            None => cur.push(ch),
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur);
    }
    out
}

/// Troca literais '…' por '' — texto dentro de string não é comando. Aspas
/// duplas/crases ficam: são identificadores no Postgres/MySQL.
fn strip_string_literals(sql: &str) -> String {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"'(?:[^'\\]|\\.|'')*'").unwrap())
        .replace_all(sql, "''")
        .into_owned()
}

const IDENT: &str = r#"[\w."`\[\]#]+"#;

/// Escrita em QUALQUER ponto do statement — espelho de WRITE_ANYWHERE e
/// READ_ONLY_ESCAPE em `src/dmlguard.ts` (mesmos vetores na fixture).
fn write_patterns() -> &'static [regex::Regex] {
    static RES: std::sync::OnceLock<Vec<regex::Regex>> = std::sync::OnceLock::new();
    RES.get_or_init(|| {
        [
            r"\binsert\s+(ignore\s+)?(into|overwrite)\b".to_string(),
            format!(r"\bupdate\s+{IDENT}(\s+(as\s+)?\w+)?\s+set\b"),
            r"\bdelete\s+from\b".to_string(),
            format!(r"\bdelete\s+{IDENT}\s+from\b"),
            r"\bmerge\s+into\b".to_string(),
            format!(r"\bmerge\s+{IDENT}(\s+(as\s+)?\w+)?\s+using\b"),
            r"\btruncate\s+table\b".to_string(),
            r"\b(drop|alter|create)\s+(or\s+replace\s+)?((temp|temporary|unlogged|global|local)\s+)?(table|view|index|unique|schema|database|function|procedure|trigger|sequence|type|role|user|materialized|extension|domain|policy|rule|event|login)\b".to_string(),
            r"\binto\s+(outfile|dumpfile)\b".to_string(),
            r"\bexec(ute)?\s+[\w\[@]".to_string(),
            // tentativas de desligar o somente-leitura imposto na sessão
            r"\bread\s+write\b".to_string(),
            r"\b(default_)?transaction_read_only\b".to_string(),
            r"\btx_read_only\b".to_string(),
            r"\bquery_only\b".to_string(),
            r"\breadonly\s*=".to_string(),
        ]
        .iter()
        .map(|p| regex::Regex::new(p).unwrap())
        .collect()
    })
}

/// `SELECT … INTO tabela … FROM` cria tabela (T-SQL/Postgres); `INTO @var` não.
fn select_into_table(stmt: &str) -> bool {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| {
        regex::Regex::new(&format!(
            r"\bselect\b[\s\S]*?\binto\s+((temp|temporary|unlogged)\s+)?([@\w.\x22`\[\]#]+)[\s\S]*\bfrom\b"
        ))
        .unwrap()
    });
    re.captures(stmt)
        .and_then(|c| c.get(3))
        .map(|m| !m.as_str().starts_with('@'))
        .unwrap_or(false)
}

fn is_write_sql(sql: &str) -> bool {
    split_statements(&strip_comments(sql)).iter().any(|raw| {
        let stmt = strip_string_literals(raw).trim().to_lowercase();
        let first = stmt.split_whitespace().next().unwrap_or("");
        SQL_WRITE_KEYWORDS.contains(&first)
            || first == "reset"
            || first == "discard"
            || write_patterns().iter().any(|re| re.is_match(&stmt))
            || select_into_table(&stmt)
    })
}

/* ------------------------------ MongoDB ----------------------------- */

/// Mesmas operações de `WRITE_OPS` em `src/mongoquery.ts` (as de escrita que o
/// driver aceita).
const MONGO_WRITE_OPS: &[&str] = &[
    "insertone", "insertmany", "updateone", "updatemany", "replaceone", "deleteone", "deletemany",
];

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// Escrita do Mongo: operações de escrita (`mongoWrite`) ou um `aggregate`
/// com `$out`/`$merge`, que grava o resultado numa coleção (`mongoAggregateWrites`).
fn is_mongo_write(cmd: &str) -> bool {
    is_mongo_write_op(cmd) || mongo_aggregate_writes(cmd)
}

fn mongo_aggregate_writes(cmd: &str) -> bool {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r#"(?is)\.aggregate\s*\([\s\S]*["']?\$(out|merge)["']?\s*:"#).unwrap())
        .is_match(cmd)
}

/// Porte de `mongoWrite(...) != null`: `\bdb\.<coll>\.<op>\s*\(`.
fn is_mongo_write_op(cmd: &str) -> bool {
    let c: Vec<char> = cmd.chars().collect();
    let lower: Vec<char> = cmd.to_lowercase().chars().collect();
    if lower.len() != c.len() {
        return false; // caixa não-ASCII mudou o tamanho: nada de db.… aqui
    }
    let mut i = 0;
    while i + 3 <= c.len() {
        let at_db = lower[i] == 'd' && lower[i + 1] == 'b' && c[i + 2] == '.';
        if !at_db || (i > 0 && is_word(c[i - 1])) {
            i += 1;
            continue;
        }
        // <coll>: [A-Za-z0-9_$-]+
        let mut j = i + 3;
        while j < c.len() && (is_word(c[j]) || c[j] == '$' || c[j] == '-') {
            j += 1;
        }
        if j == i + 3 || c.get(j) != Some(&'.') {
            i += 1;
            continue;
        }
        // <op>: letras, depois \s*\(
        let start = j + 1;
        let mut k = start;
        while k < c.len() && c[k].is_ascii_alphabetic() {
            k += 1;
        }
        let op: String = lower[start..k].iter().collect();
        while k < c.len() && c[k].is_whitespace() {
            k += 1;
        }
        if c.get(k) == Some(&'(') && MONGO_WRITE_OPS.contains(&op.as_str()) {
            return true;
        }
        i += 1;
    }
    false
}

/* ------------------------------- Kafka ------------------------------ */

/// `produce` (como no front) + `grant`/`revoke` de ACL (só o agente).
fn is_kafka_write(cmd: &str) -> bool {
    let head = cmd.split_whitespace().next().unwrap_or("").to_lowercase();
    matches!(head.as_str(), "produce" | "grant" | "revoke")
}

/* -------------------------------- MCP ------------------------------- */

/// Mesmos `READ_VERBS` de `src/mcpguard.ts`.
const MCP_READ_VERBS: &[&str] = &[
    "info", "server", "tools", "resources", "templates", "resource-templates", "prompts",
    "prompt", "read", "resource", "ping",
];

/// Mesmos prefixos de `WRITE_TOOL_RE` em `src/mcpguard.ts`.
const MCP_WRITE_PREFIXES: &[&str] = &[
    "write", "create", "delete", "remove", "destroy", "move", "rename", "update", "set", "edit",
    "put", "append", "drop", "mkdir", "insert", "upsert", "patch", "save", "send", "publish",
    "post", "revoke", "grant", "kill", "deploy", "clear", "reset", "truncate", "exec", "execute",
    "make",
];

/// Porte de `mcpIsSideEffect`: a tool invocada tem nome de mutação.
fn is_mcp_side_effect(cmd: &str) -> bool {
    let t = cmd.trim().trim_end_matches(|c: char| c == ';' || c.is_whitespace());
    let mut toks = t.split_whitespace();
    let Some(head) = toks.next() else {
        return false;
    };
    let h = head.to_lowercase();
    if MCP_READ_VERBS.contains(&h.as_str()) {
        return false;
    }
    let tool = if h == "call" || h == "tool" {
        match toks.next() {
            Some(name) => name,
            None => return false,
        }
    } else {
        head
    };
    let tool = tool.to_lowercase();
    MCP_WRITE_PREFIXES.iter().any(|p| tool.starts_with(p))
}

/* ------------------------------- Redis ------------------------------ */

/// Comandos de LEITURA liberados. Lista de permissão: comando desconhecido é
/// tratado como escrita. Mesma lista de `REDIS_READ` em `src/redisguard.ts`.
const REDIS_READ: &[&str] = &[
    // conveniências do driver
    "VIEW", "KEYS",
    // strings / genéricos
    "GET", "MGET", "STRLEN", "GETRANGE", "SUBSTR", "EXISTS", "TYPE", "TTL", "PTTL", "EXPIRETIME",
    "PEXPIRETIME", "SCAN", "RANDOMKEY", "DUMP", "GETBIT", "BITCOUNT", "BITPOS", "LCS",
    // hashes
    "HGET", "HMGET", "HGETALL", "HKEYS", "HVALS", "HLEN", "HEXISTS", "HSCAN", "HSTRLEN",
    "HRANDFIELD",
    // listas
    "LRANGE", "LLEN", "LINDEX", "LPOS",
    // sets
    "SMEMBERS", "SCARD", "SISMEMBER", "SMISMEMBER", "SRANDMEMBER", "SSCAN", "SINTER", "SUNION",
    "SDIFF", "SINTERCARD",
    // sorted sets
    "ZRANGE", "ZRANGEBYSCORE", "ZREVRANGE", "ZREVRANGEBYSCORE", "ZRANGEBYLEX", "ZREVRANGEBYLEX",
    "ZCARD", "ZSCORE", "ZMSCORE", "ZRANK", "ZREVRANK", "ZCOUNT", "ZLEXCOUNT", "ZSCAN",
    "ZRANDMEMBER", "ZINTER", "ZUNION", "ZDIFF", "ZINTERCARD",
    // streams, hyperloglog, geo
    "XRANGE", "XREVRANGE", "XLEN", "XREAD", "XINFO", "XPENDING", "PFCOUNT", "GEOPOS", "GEODIST",
    "GEOHASH", "GEOSEARCH", "GEORADIUS_RO", "GEORADIUSBYMEMBER_RO",
    // servidor (somente consulta)
    "DBSIZE", "INFO", "PING", "ECHO", "TIME", "LASTSAVE", "ROLE", "COMMAND", "MEMORY", "OBJECT",
    "SLOWLOG", "LATENCY",
];

/// Primeiro token da linha (aspas simples/duplas removidas), em maiúsculas.
fn redis_tokens(line: &str) -> Vec<String> {
    line.split_whitespace()
        .take(2)
        .map(|t| t.trim_matches(['"', '\'']).to_uppercase())
        .collect()
}

fn is_redis_write(cmd: &str) -> bool {
    cmd.lines().any(|line| {
        let toks = redis_tokens(line);
        let Some(verb) = toks.first() else {
            return false;
        };
        let sub = toks.get(1).map(String::as_str).unwrap_or("");
        match verb.as_str() {
            "CONFIG" => sub != "GET",
            "CLIENT" => !matches!(sub, "LIST" | "INFO" | "GETNAME" | "ID"),
            // SLOWLOG RESET / LATENCY RESET mudam estado.
            "SLOWLOG" | "LATENCY" => sub == "RESET",
            v => !REDIS_READ.contains(&v),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Case {
        driver: DriverKind,
        text: String,
        write: bool,
    }

    #[derive(serde::Deserialize)]
    struct Fixture {
        cases: Vec<Case>,
    }

    #[test]
    fn vetores_compartilhados_com_o_front() {
        let fx: Fixture =
            serde_json::from_str(include_str!("../../tests/fixtures/write_guard.json")).unwrap();
        assert!(fx.cases.len() > 30);
        let falhas: Vec<String> = fx
            .cases
            .iter()
            .filter(|c| is_write(c.driver, &c.text) != c.write)
            .map(|c| format!("{:?} «{}» esperava write={}", c.driver, c.text, c.write))
            .collect();
        assert!(falhas.is_empty(), "guarda divergiu:\n{}", falhas.join("\n"));
    }

    #[test]
    fn comentario_antes_da_escrita_nao_esconde() {
        assert!(is_write(DriverKind::Postgres, "/* limpeza */ delete from t"));
        assert!(is_write(DriverKind::Postgres, "-- limpeza\ndelete from t"));
    }

    #[test]
    fn texto_vazio_nao_e_escrita() {
        for d in [DriverKind::Postgres, DriverKind::Mongodb, DriverKind::Redis, DriverKind::Mcp] {
            assert!(!is_write(d, "   "));
        }
    }
}
