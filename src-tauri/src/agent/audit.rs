//! Log de auditoria do servidor MCP: cada chamada do agente que toca um banco
//! (`query`, `describe`) vira uma linha JSON em `agent-audit.jsonl`, na pasta de
//! config do app. O processo `beltran mcp` só ACRESCENTA; o app (aba «Atividade
//! dos agentes») só LÊ — os dois se encontram no arquivo, sem IPC.
//!
//! Fica tudo local: o SQL completo é gravado (é o que o usuário quer auditar),
//! mas nunca senha — ela não passa por aqui.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::profiles;

const AUDIT_FILE: &str = "agent-audit.jsonl";
/// Arquivo anterior após a rotação (uma geração só).
const AUDIT_FILE_OLD: &str = "agent-audit.1.jsonl";
/// Passou disto, o atual vira o `.1` e começa um novo.
const ROTATE_BYTES: u64 = 5 * 1024 * 1024;
/// Texto da query/erro guardado por linha (o resto é cortado com «…»).
const MAX_TEXT: usize = 20_000;

/// Desfecho de uma chamada.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    /// Rodou e devolveu resultado.
    Ok,
    /// O banco (ou a conexão) devolveu erro.
    Error,
    /// Escrita recusada pela política (produção / somente-leitura).
    Blocked,
    /// Estourou o tempo limite da conexão e foi cancelada no servidor.
    Timeout,
    /// O próprio agente cancelou (`notifications/cancelled`).
    Cancelled,
}

/// Uma linha do log. Campos opcionais ficam fora do JSON quando vazios.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    /// Epoch em ms.
    pub ts: i64,
    /// Cliente MCP (`clientInfo` do initialize), ex.: "claude-code 2.1.0".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<String>,
    /// `query` ou `describe`.
    pub tool: String,
    pub connection: String,
    pub connection_id: String,
    /// Banco escolhido pelo agente na chamada (`database`), quando não era o padrão do Gate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database: Option<String>,
    pub driver: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<String>,
    pub query: String,
    pub status: Status,
    /// Linhas devolvidas (soma dos result sets).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rows: Option<u64>,
    /// Linhas afetadas (soma), quando o engine informa.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub affected: Option<u64>,
    pub elapsed_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Escrita que passou pela aprovação humana: "approved" | "denied" | "expired".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval: Option<String>,
    /// Marcas de segurança da chamada: `injection:N` (células que parecem instrução a uma IA), `hidden-text:N`,
    /// `truncated:N`, `tripwire`, `objects` (objeto fora da lista). Vazio = nada a registrar.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub flags: Vec<String>,
}

/// Corta texto longo num limite de caracteres (não de bytes: não parte UTF-8).
pub fn clip(s: &str) -> String {
    match s.char_indices().nth(MAX_TEXT) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s.to_string(),
    }
}

/// Caminho do log (mesma pasta do `profiles.json`).
pub fn log_path() -> Option<PathBuf> {
    profiles::config_dir().map(|d| d.join(AUDIT_FILE))
}

/// Acrescenta uma linha. Falhar ao gravar NÃO derruba a chamada do agente —
/// só avisa no stderr (o stdout é do protocolo).
pub fn append(entry: &Entry) {
    let Some(path) = log_path() else { return };
    if let Err(e) = append_to(&path, entry) {
        eprintln!("beltran mcp: couldn't write the audit log ({}): {e}", path.display());
    }
}

fn append_to(path: &Path, entry: &Entry) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    if std::fs::metadata(path).map(|m| m.len() >= ROTATE_BYTES).unwrap_or(false) {
        let _ = std::fs::rename(path, path.with_file_name(AUDIT_FILE_OLD));
    }
    let mut line = serde_json::to_string(entry).map_err(std::io::Error::other)?;
    line.push('\n');
    // Um write só por linha, em modo append: vários `beltran mcp` (um por
    // cliente) podem gravar ao mesmo tempo sem intercalar linhas.
    OpenOptions::new().create(true).append(true).open(path)?.write_all(line.as_bytes())
}

/// As `limit` entradas mais recentes (mais nova primeiro), lendo o arquivo
/// atual e, se faltar, o da geração anterior. Linhas inválidas são puladas.
pub fn read_recent(path: &Path, limit: usize) -> Vec<Entry> {
    let mut out: Vec<Entry> = Vec::new();
    for p in [path.to_path_buf(), path.with_file_name(AUDIT_FILE_OLD)] {
        if out.len() >= limit {
            break;
        }
        let Ok(raw) = std::fs::read_to_string(&p) else { continue };
        for line in raw.lines().rev() {
            if out.len() >= limit {
                break;
            }
            if let Ok(e) = serde_json::from_str::<Entry>(line) {
                out.push(e);
            }
        }
    }
    out
}

/// Uso de uma conexão/Gate numa janela (para os limites por hora).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Usage {
    /// Chamadas que chegaram ao banco (as bloqueadas antes de executar não contam).
    pub calls: u32,
    /// Linhas devolvidas.
    pub rows: u64,
    /// Instante (ms) da chamada mais antiga na janela: quando ela sair, abre vaga.
    pub oldest: Option<i64>,
}

/// Soma o uso de `connection_id` desde `since_ms`, lendo até `scan` entradas do log (compartilhado
/// por todos os processos `beltran mcp`, então o limite vale para todos os agentes juntos).
pub fn usage_since(path: &Path, connection_id: &str, since_ms: i64, scan: usize) -> Usage {
    let mut u = Usage::default();
    for e in read_recent(path, scan) {
        if e.ts < since_ms {
            break; // mais nova primeiro: o resto é mais velho
        }
        if e.connection_id != connection_id || e.status == Status::Blocked {
            continue;
        }
        u.calls += 1;
        u.rows += e.rows.unwrap_or(0);
        u.oldest = Some(u.oldest.map_or(e.ts, |o| o.min(e.ts)));
    }
    u
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(ts: i64, status: Status) -> Entry {
        Entry {
            ts,
            client: Some("claude-code 2.1".into()),
            tool: "query".into(),
            connection: "prod-pg".into(),
            connection_id: "b2".into(),
            database: None,
            driver: "postgres".into(),
            environment: Some("production".into()),
            query: "select 1".into(),
            status,
            rows: Some(1),
            affected: None,
            elapsed_ms: 3,
            error: None,
            approval: None,
            flags: Vec::new(),
        }
    }

    #[test]
    fn uso_na_janela_conta_chamadas_e_linhas_sem_as_bloqueadas() {
        let path = tmp();
        let mut other = entry(5_000, Status::Ok);
        other.connection_id = "outro".into();
        for e in [entry(1_000, Status::Ok), entry(2_000, Status::Ok), entry(3_000, Status::Blocked), entry(4_000, Status::Error), other] {
            append_to(&path, &e).unwrap();
        }
        // janela desde 1500: pega 2000 (ok) e 4000 (erro); ignora 1000 (fora), 3000 (bloqueada) e o outro Gate
        let u = usage_since(&path, "b2", 1_500, 100);
        assert_eq!(u, Usage { calls: 2, rows: 2, oldest: Some(2_000) });
        assert_eq!(usage_since(&path, "b2", 9_000, 100), Usage::default());
        assert_eq!(usage_since(&path, "nao-existe", 0, 100).calls, 0);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    fn tmp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("beltran-audit-{}", uuid::Uuid::new_v4()));
        dir.join(AUDIT_FILE)
    }

    #[test]
    fn grava_e_le_da_mais_nova_para_a_mais_antiga() {
        let path = tmp();
        append_to(&path, &entry(1, Status::Ok)).unwrap();
        append_to(&path, &entry(2, Status::Blocked)).unwrap();
        append_to(&path, &entry(3, Status::Timeout)).unwrap();
        let got = read_recent(&path, 10);
        assert_eq!(got.iter().map(|e| e.ts).collect::<Vec<_>>(), [3, 2, 1]);
        assert_eq!(got[1].status, Status::Blocked);
        assert_eq!(read_recent(&path, 2).len(), 2);
    }

    #[test]
    fn status_em_minusculas_e_opcionais_omitidos() {
        let line = serde_json::to_string(&entry(1, Status::Timeout)).unwrap();
        assert!(line.contains(r#""status":"timeout""#), "{line}");
        assert!(!line.contains("affected") && !line.contains(r#""error""#), "{line}");
    }

    #[test]
    fn pula_linha_quebrada_e_le_a_geracao_anterior() {
        let path = tmp();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let old = serde_json::to_string(&entry(1, Status::Ok)).unwrap();
        std::fs::write(path.with_file_name(AUDIT_FILE_OLD), format!("{old}\n")).unwrap();
        let cur = serde_json::to_string(&entry(2, Status::Error)).unwrap();
        std::fs::write(&path, format!("{{lixo\n{cur}\n")).unwrap();
        let got = read_recent(&path, 10);
        assert_eq!(got.iter().map(|e| e.ts).collect::<Vec<_>>(), [2, 1]);
    }

    #[test]
    fn arquivo_inexistente_e_lista_vazia() {
        assert!(read_recent(&tmp(), 10).is_empty());
    }

    #[test]
    fn clip_corta_por_caractere() {
        let s = "é".repeat(MAX_TEXT + 5);
        let c = clip(&s);
        assert_eq!(c.chars().count(), MAX_TEXT + 1);
        assert!(c.ends_with('…'));
        assert_eq!(clip("curto"), "curto");
    }
}
