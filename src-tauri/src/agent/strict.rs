//! Guarda ESTRITA dos agentes, por cima de `guard::is_write` (que tem paridade
//! com o front). Vale para conexões fora da escrita livre (aprovação/bloqueio):
//! na dúvida, é escrita — vira pedido de aprovação ou bloqueio, nunca execução.
//!
//! Cobre o que um agente usaria para escapar da guarda de texto ou da sessão
//! somente-leitura: comentário executável do MySQL, troca de GUC por função,
//! blocos `DO`, efeitos colaterais que o modo leitura do banco aceita (matar
//! sessões, locks, conexões externas) e, nos engines sem modo leitura no banco,
//! a decisão sobre o comando JÁ PARSEADO (Mongo) ou listas de permissão (MCP).

use crate::engine::mongodb::{parse_command, MongoCmd};
use crate::engine::types::DriverKind;

use super::guard;

/// Escrita (ou efeito colateral) para fins de aprovação/bloqueio do agente.
pub fn agent_is_write(driver: DriverKind, text: &str) -> bool {
    if guard::is_write(driver, text) {
        return true;
    }
    match driver {
        DriverKind::Postgres
        | DriverKind::Mysql
        | DriverKind::Sqlite
        | DriverKind::Sqlserver
        | DriverKind::Clickhouse
        | DriverKind::Doris
        | DriverKind::Dynamodb => sql_side_effect(text),
        DriverKind::Mongodb => !mongo_is_read(text),
        DriverKind::Mcp => mcp_not_read(text),
        DriverKind::Redis => redis_extra(text),
        DriverKind::Kafka => false,
    }
}

/// Engines SQL: quantos statements o texto tem (fora de aspas). Nas conexões
/// guardadas, leitura com mais de um é recusada — `commit;` no meio abriria
/// caminho para o resto rodar fora da transação somente-leitura.
pub fn sql_statement_count(text: &str) -> usize {
    let mut n = 0;
    let mut cur_has_code = false;
    let mut quote: Option<char> = None;
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        match quote {
            Some(q) => {
                if ch == q {
                    quote = None;
                }
            }
            None => match ch {
                '\'' | '"' | '`' => {
                    quote = Some(ch);
                    cur_has_code = true;
                }
                '-' if chars.peek() == Some(&'-') => {
                    for c in chars.by_ref() {
                        if c == '\n' {
                            break;
                        }
                    }
                }
                ';' => {
                    if cur_has_code {
                        n += 1;
                    }
                    cur_has_code = false;
                }
                c if !c.is_whitespace() => cur_has_code = true,
                _ => {}
            },
        }
    }
    if cur_has_code {
        n += 1;
    }
    n
}

/// Guarda do ASSISTENTE DE IA do app (`run_query` do `ai.ts`): a consulta vai por uma sessão de leitura e
/// escrita do próprio usuário (não por um Gate), e o resultado segue para o provedor do modelo. Por isso vale
/// a mesma guarda estrita dos agentes — UMA consulta, sem escrita nem efeito colateral — e a máscara automática
/// (coluna sensível só como coluna simples). Texto que começa com `SELECT`/`WITH` não basta: `WITH d AS (DELETE
/// … RETURNING *) SELECT …` e `EXPLAIN ANALYZE DELETE …` escrevem.
pub fn ai_check(driver: DriverKind, text: &str) -> Result<(), String> {
    if text.trim().is_empty() {
        return Err("empty query".into());
    }
    if agent_is_write(driver, text) {
        return Err("only read-only queries are allowed here (this one writes or has a side effect)".into());
    }
    if is_sql_engine(driver) && sql_statement_count(text) != 1 {
        return Err("send exactly one statement per call".into());
    }
    let rules = super::mask::MaskRules { auto: true, columns: Vec::new() };
    if let Some(col) = super::mask::query_violation(driver, text, &rules) {
        return Err(format!(
            "column «{col}» is sensitive and masked: select it only as a plain column (no alias, function, cast, filter, join or ordering)"
        ));
    }
    Ok(())
}

pub fn is_sql_engine(driver: DriverKind) -> bool {
    matches!(
        driver,
        DriverKind::Postgres | DriverKind::Mysql | DriverKind::Sqlite | DriverKind::Sqlserver | DriverKind::Clickhouse | DriverKind::Doris
    )
}

fn sql_side_effect(text: &str) -> bool {
    let low = text.to_lowercase();
    // Comentário executável/hint do MySQL: o servidor roda o conteúdo.
    if low.contains("/*!") || low.contains("/*+") {
        return true;
    }
    static ANY: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    // Procurado no texto CRU (literais inclusos): nomes de GUC/funções dentro
    // de string ('default_transaction_read_only') também contam.
    let any = ANY.get_or_init(|| {
        regex::Regex::new(concat!(
            r"\b(set_config|transaction_read_only|default_transaction_read_only|tx_read_only|transaction_isolation)\b",
            r"|session\s+characteristics|session\s+authorization|\bset\s+(role|global|persist|persist_only)\b",
            r"|\bdblink\w*|\bpg_(terminate_backend|cancel_backend|advisory\w*|reload_conf|rotate_logfile|switch_wal|promote|notify|read_file|write_file|ls_dir)\b",
            r"|\blo_(import|export|unlink|put|from_bytea)\b|\bload_extension\b",
            r"|\bexec(ute)?\b|\bxp_\w+|\bsp_configure\b|\bopen(rowset|datasource|query)\b|\bbulk\s+insert\b",
            r"|\bdbcc\b|\bshutdown\b|\binto\s+(outfile|dumpfile)\b",
        ))
        .unwrap()
    });
    if any.is_match(&low) {
        return true;
    }
    // Primeira palavra de cada statement que muda algo, mesmo sem DML.
    const HEADS: &[&str] = &[
        "do", "kill", "system", "optimize", "attach", "detach", "lock", "unlock", "handler", "install",
        "uninstall", "flush", "purge", "notify", "listen", "backup", "restore", "deny", "set", "begin",
        "start", "commit", "end", "rollback", "savepoint", "release", "prepare", "deallocate", "load",
        "import", "export", "use", "pragma", "analyze", "checkpoint", "refresh", "security",
    ];
    low.split(';').any(|stmt| {
        let first = stmt
            .split_whitespace()
            .find(|w| !w.starts_with("--"))
            .unwrap_or("")
            .trim_start_matches('(');
        // PRAGMA de leitura (sem `=`) é consulta comum no SQLite.
        if first == "pragma" {
            return stmt.contains('=');
        }
        HEADS.contains(&first)
    })
}

/// Mongo: decide sobre o comando já interpretado pelo MESMO parser do driver
/// (espaços, aspas, escapes não enganam). Lista de permissão de leitura.
fn mongo_is_read(text: &str) -> bool {
    match parse_command(text) {
        Ok(MongoCmd::ShowDbs)
        | Ok(MongoCmd::ShowCollections)
        | Ok(MongoCmd::Find { .. })
        | Ok(MongoCmd::CountDocuments { .. })
        | Ok(MongoCmd::GetIndexes { .. })
        | Ok(MongoCmd::ServerStatus)
        | Ok(MongoCmd::CurrentOp)
        | Ok(MongoCmd::CollStats)
        | Ok(MongoCmd::MonitorNote) => true,
        Ok(MongoCmd::Aggregate { pipeline, .. }) => {
            !pipeline.iter().any(|stage| stage.keys().any(|k| k == "$out" || k == "$merge"))
        }
        // Escritas, killOp e o que vier a existir: não é leitura.
        Ok(_) => false,
        // Não parseia = o driver também não executa: não há o que bloquear.
        Err(_) => true,
    }
}

/// MCP: só os verbos de consulta são leitura; todo `call`/`tool` (qualquer
/// tool, qualquer nome) e verbo desconhecido contam como efeito colateral.
fn mcp_not_read(text: &str) -> bool {
    const READ: &[&str] = &[
        "info", "server", "tools", "resources", "templates", "resource-templates", "prompts", "prompt",
        "read", "resource", "ping",
    ];
    let head = text.split_whitespace().next().unwrap_or("").to_lowercase();
    !head.is_empty() && !READ.contains(&head.as_str())
}

fn redis_extra(text: &str) -> bool {
    let toks: Vec<String> = text.split_whitespace().take(2).map(str::to_lowercase).collect();
    matches!(toks.as_slice(), [a, b] if a == "memory" && b == "purge")
}

#[cfg(test)]
mod tests {
    use super::*;
    use DriverKind::*;

    #[test]
    fn escapes_da_sessao_somente_leitura_sao_escrita() {
        for (d, q) in [
            (Postgres, "select set_config('default_transaction_read_only','off',false); commit; do $$begin execute 'delete from pedidos'; end$$"),
            (Postgres, "select set_config('default_transaction_read_only','off',false)"),
            (Postgres, "do $$ begin perform 1; end $$"),
            (Postgres, "select dblink_exec('dbname=x', 'delete from t')"),
            (Postgres, "select pg_terminate_backend(pid) from pg_stat_activity"),
            (Postgres, "select pg_advisory_lock(1)"),
            (Postgres, "commit"),
            (Postgres, "set role admin"),
            (Mysql, "/*! SET SESSION TRANSACTION READ WRITE */"),
            (Mysql, "/*! DELETE FROM pedidos */"),
            (Mysql, "UPDATE t SET a=1 /*! , is_admin=1 */ WHERE id=5"),
            (Mysql, "kill 42"),
            (Mysql, "set global max_connections = 1"),
            (Sqlserver, "exec('DEL'+'ETE FROM t')"),
            (Sqlserver, "EXEC (@s)"),
            (Sqlserver, "bulk insert t from 'x.csv'"),
            (Sqlserver, "dbcc freeproccache"),
            (Clickhouse, "system shutdown"),
            (Clickhouse, "kill query where 1"),
            (Clickhouse, "optimize table t final"),
            (Sqlite, "pragma writable_schema = 1"),
            (Sqlite, "attach database 'x.db' as x"),
        ] {
            assert!(agent_is_write(d, q), "{d:?}: {q}");
        }
    }

    #[test]
    fn leituras_comuns_continuam_leitura() {
        for (d, q) in [
            (Postgres, "select * from backup_logs where restore_date > now()"),
            (Postgres, "with t as (select 1) select * from t"),
            (Postgres, "explain select * from pedidos"),
            (Mysql, "show tables"),
            (Sqlite, "pragma table_info('t')"),
            (Clickhouse, "select count() from system.parts"),
            (Sqlserver, "select name from sys.tables"),
        ] {
            assert!(!agent_is_write(d, q), "{d:?}: {q}");
        }
    }

    #[test]
    fn mongo_decide_pelo_comando_parseado() {
        for q in [
            "db .c.deleteMany({})",
            "db.c .deleteMany({})",
            "db.killOp(12)",
            r#"db.c.aggregate([{"$merge": "x"}])"#,
            r#"db.c.aggregate([{"$out": "x"}])"#,
        ] {
            assert!(agent_is_write(Mongodb, q), "{q}");
        }
        for q in ["db.c.find({})", "show collections", "db.c.countDocuments({})", r#"db.c.aggregate([{"$match": {}}])"#] {
            assert!(!agent_is_write(Mongodb, q), "{q}");
        }
    }

    #[test]
    fn mcp_todo_call_e_efeito() {
        assert!(agent_is_write(Mcp, "call run_sql {\"sql\":\"drop table x\"}"));
        assert!(agent_is_write(Mcp, "call github_comment {}"));
        assert!(!agent_is_write(Mcp, "tools"));
        assert!(!agent_is_write(Mcp, "read file:///x"));
        assert!(agent_is_write(Redis, "MEMORY PURGE"));
    }

    #[test]
    fn assistente_de_ia_so_le_uma_consulta() {
        for q in [
            "with d as (delete from pedidos returning *) select * from d",
            "explain analyze delete from pedidos",
            "select 1; select 2",
            "select * into nova from pedidos",
            "select pg_terminate_backend(pid) from pg_stat_activity",
            "select set_config('default_transaction_read_only','off',false)",
            "select email as e from clientes",
            "select * from clientes where email like 'a%'",
            "",
        ] {
            assert!(ai_check(Postgres, q).is_err(), "deveria recusar: {q}");
        }
        for q in [
            "select count(*) from pedidos",
            "with t as (select 1 as n) select * from t",
            "explain select * from pedidos",
            "select id, email from clientes",
            "show tables",
        ] {
            assert!(ai_check(Postgres, q).is_ok(), "deveria aceitar: {q}");
        }
        assert!(ai_check(Mongodb, "db.c.deleteMany({})").is_err());
        assert!(ai_check(Mongodb, "db.c.find({})").is_ok());
        assert!(ai_check(Redis, "FLUSHALL").is_err());
        assert!(ai_check(Redis, "GET k").is_ok());
    }

    #[test]
    fn conta_statements_fora_de_aspas() {
        assert_eq!(sql_statement_count("select 1"), 1);
        assert_eq!(sql_statement_count("select 1;"), 1);
        assert_eq!(sql_statement_count("select ';' ; select 2"), 2);
        assert_eq!(sql_statement_count("select 1; -- fim\n"), 1);
        assert_eq!(sql_statement_count("select 1; commit; delete from t"), 3);
    }
}
