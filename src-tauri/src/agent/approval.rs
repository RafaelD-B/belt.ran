//! Aprovação humana das escritas do agente. O `beltran mcp` (processo do
//! agente) e o app (onde a pessoa aprova) se encontram numa FILA EM ARQUIVO na
//! pasta de config, no mesmo espírito da auditoria — sem IPC:
//!
//!   agent-approvals/<id>.request.json   o agente pede (atômico: tmp + rename)
//!   agent-approvals/<id>.decision.json  o app responde (aprovar/recusar)
//!
//! O agente espera até `APPROVAL_TIMEOUT_SECS`; sem resposta (app fechado,
//! ninguém viu), o pedido EXPIRA e a escrita não roda. Ao terminar, o agente
//! apaga os dois arquivos.
//!
//! A decisão é ASSINADA (HMAC-SHA256) com uma chave que mora no cofre do SO
//! (Keychain/Credential Manager/Secret Service), não na pasta de config. Sem
//! isso, qualquer processo do mesmo usuário — inclusive um agente com acesso a
//! shell — aprovaria a própria escrita só criando `<id>.decision.json`. No macOS
//! o item do Keychain pertence ao binário do belt.ran: outro programa que tente
//! ler a chave faz o SO perguntar ao usuário. A assinatura cobre o id, a decisão,
//! a hora, a conexão e o hash do texto da query, então uma decisão não serve
//! para outro pedido. Decisão sem assinatura válida é ignorada.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{profiles, seal};

const DIR: &str = "agent-approvals";
/// Quanto o agente espera por uma decisão.
pub const APPROVAL_TIMEOUT_SECS: u64 = 120;
const POLL: Duration = Duration::from_millis(250);

/// O que o app mostra para a pessoa decidir.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Request {
    pub id: String,
    /// Epoch em ms.
    pub ts: i64,
    pub expires_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<String>,
    pub connection: String,
    pub connection_id: String,
    pub driver: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<String>,
    /// Banco escolhido pelo agente (Gate com vários bancos): é onde a escrita vai rodar.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database: Option<String>,
    pub query: String,
    /// "write" (padrão, ausente) ou "read": Gate com «ler com aprovação». O app mostra o que o agente quer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Decision {
    Approved,
    Denied,
    Expired,
    Cancelled,
}

#[derive(Serialize, Deserialize)]
struct DecisionFile {
    approve: bool,
    ts: i64,
    /// HMAC-SHA256 em hex (ver `sign`). Ausente = decisão forjada ou de versão antiga.
    #[serde(default)]
    sig: Option<String>,
}

fn approval_key() -> Result<Vec<u8>, String> {
    seal::key()
}

/// O que a assinatura cobre: nada que o agente possa trocar sem invalidá-la.
fn sign(key: &[u8], req: &Request, approve: bool, ts: i64) -> String {
    let qhash = seal::hex(&Sha256::digest(req.query.as_bytes()));
    seal::hmac_hex(key, "beltran-approval-v1", &[&req.id, &approve.to_string(), &ts.to_string(), &req.connection_id, &qhash])
}

/// Confere a assinatura em tempo constante.
fn verify(key: &[u8], req: &Request, d: &DecisionFile) -> bool {
    let Some(sig) = d.sig.as_deref() else { return false };
    seal::same(&sign(key, req, d.approve, d.ts), sig)
}

pub fn dir() -> Option<PathBuf> {
    profiles::config_dir().map(|d| d.join(DIR))
}

fn safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn request_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.request.json"))
}

fn decision_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.decision.json"))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Grava atômico: quem lê nunca vê um JSON pela metade.
fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, content).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Agente: coloca o pedido na fila.
pub fn submit(dir: &Path, req: &Request) -> Result<(), String> {
    if !safe_id(&req.id) {
        return Err("invalid approval id".into());
    }
    // Falha cedo: sem a chave não há como verificar a decisão, então nem pede.
    approval_key()?;
    std::fs::create_dir_all(dir).map_err(|e| format!("approval queue unavailable: {e}"))?;
    write_atomic(&request_path(dir, &req.id), &serde_json::to_string(req).unwrap())
}

/// Agente: espera a decisão até o prazo do pedido; `cancelled()` = o cliente
/// MCP desistiu. Sempre limpa os arquivos ao sair.
pub async fn wait(dir: &Path, req: &Request, cancelled: impl Fn() -> bool) -> Decision {
    let key = approval_key().ok();
    let mut warned = false;
    let decision = loop {
        if cancelled() {
            break Decision::Cancelled;
        }
        if let Ok(raw) = std::fs::read_to_string(decision_path(dir, &req.id)) {
            if let Ok(d) = serde_json::from_str::<DecisionFile>(&raw) {
                match &key {
                    Some(k) if verify(k, req, &d) => {
                        break if d.approve { Decision::Approved } else { Decision::Denied };
                    }
                    // Sem assinatura válida (ou sem chave para conferir): não vale. Segue esperando a decisão
                    // de verdade — que sobrescreve este arquivo — até o prazo.
                    _ if !warned => {
                        eprintln!("beltran mcp: ignored an approval decision without a valid signature for request {}", req.id);
                        warned = true;
                    }
                    _ => {}
                }
            }
        }
        if now_ms() >= req.expires_at {
            break Decision::Expired;
        }
        tokio::time::sleep(POLL).await;
    };
    let _ = std::fs::remove_file(request_path(dir, &req.id));
    let _ = std::fs::remove_file(decision_path(dir, &req.id));
    decision
}

/// App: pedidos aguardando decisão, mais antigo primeiro. Expirados são
/// ignorados (o agente já desistiu deles).
pub fn pending(dir: &Path) -> Vec<Request> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let now = now_ms();
    let mut out: Vec<Request> = entries
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().ends_with(".request.json"))
        .filter_map(|e| {
            let r = serde_json::from_str::<Request>(&std::fs::read_to_string(e.path()).ok()?).ok()?;
            // o nome do arquivo tem de ser o id: um arquivo «x» não mostra o pedido de «y»
            (e.file_name().to_string_lossy() == format!("{}.request.json", r.id)).then_some(r)
        })
        .filter(|r| r.expires_at > now && !decision_path(dir, &r.id).exists())
        .collect();
    out.sort_by_key(|r| r.ts);
    out
}

/// App: grava a decisão. Recusa se o pedido não existe mais (expirou, foi
/// cancelado) — aprovar no vazio não pode virar uma escrita futura.
pub fn decide(dir: &Path, id: &str, approve: bool) -> Result<(), String> {
    if !safe_id(id) {
        return Err("invalid approval id".into());
    }
    let req: Request = std::fs::read_to_string(request_path(dir, id))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .ok_or("this request is no longer pending (expired or cancelled by the agent)")?;
    if req.expires_at <= now_ms() {
        return Err("this request expired".into());
    }
    let key = approval_key()?;
    let ts = now_ms();
    let sig = Some(sign(&key, &req, approve, ts));
    write_atomic(&decision_path(dir, id), &serde_json::to_string(&DecisionFile { approve, ts, sig }).unwrap())
}

/// Monta o pedido com prazo de `APPROVAL_TIMEOUT_SECS`.
pub fn new_request(
    client: Option<String>,
    connection: &str,
    connection_id: &str,
    driver: String,
    environment: Option<String>,
    query: &str,
) -> Request {
    let ts = now_ms();
    Request {
        id: uuid::Uuid::new_v4().to_string(),
        ts,
        expires_at: ts + (APPROVAL_TIMEOUT_SECS as i64) * 1000,
        client,
        connection: connection.to_string(),
        connection_id: connection_id.to_string(),
        driver,
        environment,
        database: None,
        query: query.to_string(),
        kind: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        std::env::temp_dir().join(format!("beltran-approval-{}", uuid::Uuid::new_v4()))
    }

    fn req(expires_in_ms: i64) -> Request {
        let mut r = new_request(Some("claude-code 2".into()), "loja-producao", "p1", "postgres".into(), Some("production".into()), "DELETE FROM x");
        r.expires_at = now_ms() + expires_in_ms;
        r
    }

    #[tokio::test]
    async fn aprovado_pelo_app_libera_e_limpa_a_fila() {
        let dir = tmp();
        let r = req(10_000);
        submit(&dir, &r).unwrap();
        assert_eq!(pending(&dir), vec![r.clone()]);
        let d2 = dir.clone();
        let id = r.id.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            decide(&d2, &id, true).unwrap();
        });
        assert_eq!(wait(&dir, &r, || false).await, Decision::Approved);
        assert!(pending(&dir).is_empty());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0, "arquivos apagados");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn recusado_expirado_e_cancelado() {
        let dir = tmp();
        let r = req(10_000);
        submit(&dir, &r).unwrap();
        decide(&dir, &r.id, false).unwrap();
        assert!(pending(&dir).is_empty(), "decidido sai da lista");
        assert_eq!(wait(&dir, &r, || false).await, Decision::Denied);

        let r = req(400);
        submit(&dir, &r).unwrap();
        assert_eq!(wait(&dir, &r, || false).await, Decision::Expired);
        // aprovar depois de expirar não vale (não pode virar escrita futura)
        assert!(decide(&dir, &r.id, true).is_err());

        let r = req(10_000);
        submit(&dir, &r).unwrap();
        assert_eq!(wait(&dir, &r, || true).await, Decision::Cancelled);
        assert!(pending(&dir).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn banco_escolhido_vai_no_pedido_e_some_quando_ausente() {
        let mut r = req(1000);
        assert!(!serde_json::to_string(&r).unwrap().contains("database"));
        r.database = Some("demo_rh".into());
        let j = serde_json::to_string(&r).unwrap();
        assert!(j.contains("\"database\":\"demo_rh\""));
        assert_eq!(serde_json::from_str::<Request>(&j).unwrap().database.as_deref(), Some("demo_rh"));
    }

    #[tokio::test]
    async fn decisao_forjada_ou_alterada_nao_vale() {
        let dir = tmp();
        let r = req(900);
        submit(&dir, &r).unwrap();
        // Quem só escreve o arquivo (sem a chave) tenta se autoaprovar.
        let forged = DecisionFile { approve: true, ts: now_ms(), sig: None };
        std::fs::write(decision_path(&dir, &r.id), serde_json::to_string(&forged).unwrap()).unwrap();
        let forged = DecisionFile { approve: true, ts: now_ms(), sig: Some("00".repeat(32)) };
        std::fs::write(decision_path(&dir, &r.id), serde_json::to_string(&forged).unwrap()).unwrap();
        assert_eq!(wait(&dir, &r, || false).await, Decision::Expired, "forjada não aprova; o pedido expira");

        // Decisão verdadeira de OUTRO pedido (mesma chave) não serve para este.
        let other = req(10_000);
        let key = approval_key().unwrap();
        let ts = now_ms();
        let valid_for_other = DecisionFile { approve: true, ts, sig: Some(sign(&key, &other, true, ts)) };
        let r2 = req(900);
        submit(&dir, &r2).unwrap();
        std::fs::write(decision_path(&dir, &r2.id), serde_json::to_string(&valid_for_other).unwrap()).unwrap();
        assert_eq!(wait(&dir, &r2, || false).await, Decision::Expired);

        // E trocar a query depois de assinada invalida.
        let r3 = req(900);
        submit(&dir, &r3).unwrap();
        let ts = now_ms();
        let signed = DecisionFile { approve: true, ts, sig: Some(sign(&key, &r3, true, ts)) };
        let mut tampered = r3.clone();
        tampered.query = "DROP TABLE x".into();
        assert!(verify(&key, &r3, &signed));
        assert!(!verify(&key, &tampered, &signed));
        let flipped = DecisionFile { approve: false, ts, sig: signed.sig.clone() };
        assert!(!verify(&key, &r3, &flipped), "mudar o sentido da decisão invalida");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn id_estranho_e_recusado() {
        let dir = tmp();
        assert!(decide(&dir, "../profiles", true).is_err());
        let mut r = req(1000);
        r.id = "../x".into();
        assert!(submit(&dir, &r).is_err());
    }
}
