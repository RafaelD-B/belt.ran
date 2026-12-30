//! Nível de isolamento de transação como PADRÃO DA CONEXÃO.
//!
//! O painel ⚙ Sessão ajusta o isolamento na sessão viva; aqui é o padrão
//! persistido no perfil (`options["isolation"]`), reaplicado a cada conexão
//! (inclusive reconexão) pelos drivers que suportam.

use super::types::{ConnectionProfile, DriverKind};

/// Níveis válidos por driver (em maiúsculas, como vão no SQL).
fn valid_levels(driver: DriverKind) -> &'static [&'static str] {
    match driver {
        DriverKind::Postgres => &["READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"],
        // Doris fica de fora: semântica de transação limitada (usa o mesmo driver
        // do MySQL, mas SET ISOLATION não faz sentido lá).
        DriverKind::Mysql => {
            &["READ UNCOMMITTED", "READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"]
        }
        DriverKind::Sqlserver => &[
            "READ UNCOMMITTED",
            "READ COMMITTED",
            "REPEATABLE READ",
            "SERIALIZABLE",
            "SNAPSHOT",
        ],
        _ => &[],
    }
}

/// Nível configurado (normalizado em maiúsculas) se for válido para o driver.
/// `None` = usar o padrão do servidor.
pub fn level(profile: &ConnectionProfile) -> Option<String> {
    let raw = profile.options.get("isolation")?.trim();
    if raw.is_empty() {
        return None;
    }
    let up = raw.to_ascii_uppercase();
    valid_levels(profile.driver).iter().find(|v| **v == up).map(|v| v.to_string())
}

/// Statement SET para aplicar o isolamento no dialeto do driver.
pub fn set_statement(profile: &ConnectionProfile) -> Option<String> {
    let lvl = level(profile)?;
    Some(match profile.driver {
        // Define o padrão das próximas transações da sessão.
        DriverKind::Postgres => format!("SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL {lvl}"),
        DriverKind::Mysql => format!("SET SESSION TRANSACTION ISOLATION LEVEL {lvl}"),
        DriverKind::Sqlserver => format!("SET TRANSACTION ISOLATION LEVEL {lvl}"),
        _ => return None,
    })
}

/// Statement que abre a SESSÃO em modo somente-leitura no próprio banco, para
/// perfis `read_only` — defesa em profundidade: a guarda de texto (dmlguard /
/// agent::guard) pode ser contornada (ex.: `WITH d AS (DELETE …) SELECT …`), o
/// servidor não. SQLite (PRAGMA query_only) e ClickHouse (readonly=2) aplicam
/// no próprio driver; SQL Server e Doris não têm modo de sessão equivalente e
/// ficam só com a guarda de texto.
pub fn read_only_statement(profile: &ConnectionProfile) -> Option<&'static str> {
    if !profile.read_only {
        return None;
    }
    match profile.driver {
        DriverKind::Postgres => Some("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY"),
        DriverKind::Mysql => Some("SET SESSION TRANSACTION READ ONLY"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn profile(driver: DriverKind, iso: Option<&str>) -> ConnectionProfile {
        let mut options = HashMap::new();
        if let Some(v) = iso {
            options.insert("isolation".to_string(), v.to_string());
        }
        ConnectionProfile {
            driver,
            host: "h".into(),
            port: 1,
            user: "u".into(),
            password: String::new(),
            database: None,
            tls: super::super::types::TlsMode::Disable,
            ssh: None,
            options,
            read_only: false,
        }
    }

    #[test]
    fn sqlserver_snapshot() {
        let p = profile(DriverKind::Sqlserver, Some("snapshot"));
        assert_eq!(set_statement(&p).unwrap(), "SET TRANSACTION ISOLATION LEVEL SNAPSHOT");
    }

    #[test]
    fn postgres_serializable() {
        let p = profile(DriverKind::Postgres, Some("SERIALIZABLE"));
        assert_eq!(
            set_statement(&p).unwrap(),
            "SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL SERIALIZABLE"
        );
    }

    #[test]
    fn mysql_read_committed() {
        let p = profile(DriverKind::Mysql, Some("read committed"));
        assert_eq!(set_statement(&p).unwrap(), "SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED");
    }

    #[test]
    fn snapshot_invalido_no_postgres() {
        // snapshot não existe no PG → ignora.
        assert_eq!(level(&profile(DriverKind::Postgres, Some("snapshot"))), None);
    }

    #[test]
    fn vazio_ou_ausente_e_none() {
        assert_eq!(level(&profile(DriverKind::Sqlserver, None)), None);
        assert_eq!(level(&profile(DriverKind::Sqlserver, Some(""))), None);
        assert_eq!(level(&profile(DriverKind::Sqlite, Some("serializable"))), None);
    }
}
