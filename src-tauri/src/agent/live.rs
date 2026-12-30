//! O que o agente está rodando AGORA, visível no app — e o botão Cancelar.
//! Mesmo padrão da auditoria e da aprovação (arquivos na pasta de config):
//!
//!   agent-live/<id>.json     o `beltran mcp` grava ao começar; apaga ao terminar
//!   agent-live/<id>.cancel   o app pede o cancelamento; o agente vê e cancela
//!                            a query NO SERVIDOR (o mesmo do botão Cancelar)
//!
//! Se o processo do agente morrer no meio, o registro tem prazo (`deadline`):
//! passado ele, o app ignora e apaga.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::profiles;

const DIR: &str = "agent-live";
const POLL: Duration = Duration::from_millis(300);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Running {
    pub id: String,
    /// Início (epoch ms).
    pub ts: i64,
    /// Depois disto o registro é velho (tempo limite + folga).
    pub deadline: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<String>,
    pub tool: String,
    pub connection: String,
    pub connection_id: String,
    pub driver: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<String>,
    pub query: String,
}

pub fn dir() -> Option<PathBuf> {
    profiles::config_dir().map(|d| d.join(DIR))
}

fn safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn entry_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.json"))
}

fn cancel_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.cancel"))
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Registro de uma execução em andamento; ao sair de escopo, some (e o
/// pedido de cancelamento junto).
pub struct LiveGuard {
    dir: PathBuf,
    pub id: String,
}

impl Drop for LiveGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(entry_path(&self.dir, &self.id));
        let _ = std::fs::remove_file(cancel_path(&self.dir, &self.id));
    }
}

/// Agente: publica a execução. Falha de disco não impede a query (só não aparece).
pub fn start(dir: &Path, r: &Running) -> Option<LiveGuard> {
    if !safe_id(&r.id) || std::fs::create_dir_all(dir).is_err() {
        return None;
    }
    let path = entry_path(dir, &r.id);
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, serde_json::to_string(r).ok()?).ok()?;
    std::fs::rename(&tmp, &path).ok()?;
    Some(LiveGuard { dir: dir.to_path_buf(), id: r.id.clone() })
}

/// Agente: espera até a pessoa pedir o cancelamento no app.
pub async fn cancel_requested(dir: &Path, id: &str) {
    loop {
        if cancel_path(dir, id).exists() {
            return;
        }
        tokio::time::sleep(POLL).await;
    }
}

/// App: execuções em andamento, mais antiga primeiro. Registros vencidos
/// (agente que morreu no meio) são apagados.
pub fn list(dir: &Path) -> Vec<Running> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let now = now_ms();
    let mut out = Vec::new();
    for e in entries.filter_map(Result::ok) {
        let name = e.file_name().to_string_lossy().into_owned();
        let Some(id) = name.strip_suffix(".json") else { continue };
        let Some(r) = std::fs::read_to_string(e.path()).ok().and_then(|raw| serde_json::from_str::<Running>(&raw).ok()) else {
            continue;
        };
        if r.id != id {
            continue;
        }
        if r.deadline < now {
            let _ = std::fs::remove_file(e.path());
            let _ = std::fs::remove_file(cancel_path(dir, id));
            continue;
        }
        out.push(r);
    }
    out.sort_by_key(|r| r.ts);
    out
}

/// App: pede o cancelamento. Só vale para uma execução que ainda existe.
pub fn request_cancel(dir: &Path, id: &str) -> Result<(), String> {
    if !safe_id(id) {
        return Err("invalid id".into());
    }
    if !entry_path(dir, id).exists() {
        return Err("this query already finished".into());
    }
    std::fs::write(cancel_path(dir, id), now_ms().to_string()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn running(id: &str, deadline_in: i64) -> Running {
        Running {
            id: id.into(),
            ts: now_ms(),
            deadline: now_ms() + deadline_in,
            client: Some("claude-code 2".into()),
            tool: "query".into(),
            connection: "prod".into(),
            connection_id: "p".into(),
            driver: "postgres".into(),
            environment: Some("production".into()),
            query: "select pg_sleep(60)".into(),
        }
    }

    #[tokio::test]
    async fn publica_lista_cancela_e_limpa() {
        let dir = std::env::temp_dir().join(format!("beltran-live-{}", uuid::Uuid::new_v4()));
        let g = start(&dir, &running("a1", 60_000)).unwrap();
        assert_eq!(list(&dir).len(), 1);
        let d2 = dir.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(200)).await;
            request_cancel(&d2, "a1").unwrap();
        });
        tokio::time::timeout(Duration::from_secs(3), cancel_requested(&dir, "a1")).await.expect("viu o pedido");
        drop(g);
        assert!(list(&dir).is_empty());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0, "arquivos apagados");
        assert!(request_cancel(&dir, "a1").is_err(), "terminada: não cancela");
        assert!(request_cancel(&dir, "../x").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn registro_vencido_some() {
        let dir = std::env::temp_dir().join(format!("beltran-live-{}", uuid::Uuid::new_v4()));
        let g = start(&dir, &running("velho", -1)).unwrap();
        std::mem::forget(g); // simula o agente que morreu sem limpar
        assert!(list(&dir).is_empty());
        assert!(!dir.join("velho.json").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
