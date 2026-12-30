//! Selo de integridade dos arquivos que definem o que o agente pode fazer.
//!
//! `gates.json` diz se um Gate escreve, quais colunas mascara, até quando vale. Está na pasta de
//! config do usuário: um processo do mesmo usuário — inclusive um agente com acesso a shell — poderia
//! reescrevê-lo (`writes: "allow"`, sem máscara, sem prazo) e anular as guardas. O app grava um selo
//! (`gates.json.sig`, HMAC-SHA256) com uma chave que mora no cofre do SO; o `beltran mcp` recusa um
//! `gates.json` cujo selo não confere. No macOS o item do Keychain pertence ao binário do belt.ran:
//! quem tentar ler a chave por fora faz o sistema perguntar ao usuário.
//!
//! Adoção sem quebrar quem já usa: até o app selar pela primeira vez (marcador no cofre), o arquivo
//! é aceito como antes (modo «legado»). Depois do marcador, selo ausente ou errado bloqueia os agentes
//! até o usuário confirmar o arquivo no app («Confiar neste arquivo»).

use std::path::{Path, PathBuf};

use hmac::{Hmac, Mac};
use sha2::Sha256;

const SERVICE: &str = "Beltran";
const KEY_ACCOUNT: &str = "approval-key";
const MARKER_ACCOUNT: &str = "gates-seal";
const GATES_SIG: &str = "gates.json.sig";

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// HMAC-SHA256 (hex) de campos separados por `|`, com prefixo de domínio para que uma assinatura de
/// um uso (aprovação) nunca valha em outro (Gates).
pub fn hmac_hex(key: &[u8], domain: &str, parts: &[&str]) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC aceita qualquer tamanho de chave");
    mac.update(domain.as_bytes());
    for p in parts {
        mac.update(b"|");
        mac.update(p.as_bytes());
    }
    hex(&mac.finalize().into_bytes())
}

/// Comparação em tempo constante de duas strings hex.
pub fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn keychain_fail(e: keyring::Error) -> String {
    format!(
        "the system keychain is needed to protect agent settings ({e}); \
         allow access when the OS asks, or make sure a keychain/Secret Service is running"
    )
}

/// Chave de 32 bytes no cofre do SO, criada no primeiro uso (o app e o `beltran mcp` são o mesmo
/// binário e compartilham o item sem pedir permissão extra).
pub fn key() -> Result<Vec<u8>, String> {
    // Testes (unitários e de integração em debug) não mexem no cofre real.
    #[cfg(test)]
    return Ok(b"beltran-test-seal-key".to_vec());
    #[cfg(all(not(test), debug_assertions))]
    if let Ok(k) = std::env::var("BELTRAN_APPROVAL_KEY") {
        if !k.is_empty() {
            return Ok(k.into_bytes());
        }
    }
    #[cfg(not(test))]
    {
        static CACHE: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
        if let Some(k) = CACHE.get() {
            return Ok(k.clone());
        }
        let entry = keyring::Entry::new(SERVICE, KEY_ACCOUNT).map_err(keychain_fail)?;
        let got = match entry.get_password() {
            Ok(h) if h.len() >= 32 => h.into_bytes(),
            Ok(_) | Err(keyring::Error::NoEntry) => {
                use rand::RngCore;
                let mut raw = [0u8; 32];
                rand::thread_rng().fill_bytes(&mut raw);
                entry.set_password(&hex(&raw)).map_err(keychain_fail)?;
                // Dois processos criando ao mesmo tempo: vale o que ficou gravado.
                entry.get_password().map_err(keychain_fail)?.into_bytes()
            }
            Err(e) => return Err(keychain_fail(e)),
        };
        let _ = CACHE.set(got.clone());
        Ok(got)
    }
}

/// O app já selou o `gates.json` alguma vez? (Depois disso o selo é obrigatório.)
fn marker_exists() -> Result<bool, String> {
    #[cfg(test)]
    return Ok(false);
    #[cfg(all(not(test), debug_assertions))]
    if std::env::var(super::profiles::CONFIG_DIR_ENV).is_ok() {
        return Ok(false); // testes de integração com pasta de config temporária
    }
    #[cfg(not(test))]
    {
        static SEEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        if SEEN.load(std::sync::atomic::Ordering::Relaxed) {
            return Ok(true);
        }
        let entry = keyring::Entry::new(SERVICE, MARKER_ACCOUNT).map_err(keychain_fail)?;
        match entry.get_password() {
            Ok(_) => {
                SEEN.store(true, std::sync::atomic::Ordering::Relaxed);
                Ok(true)
            }
            Err(keyring::Error::NoEntry) => Ok(false),
            Err(e) => Err(keychain_fail(e)),
        }
    }
}

fn set_marker() -> Result<(), String> {
    #[cfg(test)]
    return Ok(());
    // Testes de integração com pasta de config temporária não gravam no cofre real.
    #[cfg(all(not(test), debug_assertions))]
    if std::env::var(super::profiles::CONFIG_DIR_ENV).is_ok() {
        return Ok(());
    }
    #[cfg(not(test))]
    keyring::Entry::new(SERVICE, MARKER_ACCOUNT)
        .and_then(|e| e.set_password("1"))
        .map_err(keychain_fail)
}

pub fn sig_path(dir: &Path) -> PathBuf {
    dir.join(GATES_SIG)
}

fn gates_sig(key: &[u8], raw: &str) -> String {
    hmac_hex(key, "beltran-gates-v1", &[raw])
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Seal {
    /// O app ainda não selou nada: aceito como antes (e o app sela na próxima abertura).
    Legacy,
    /// Selo confere.
    Valid,
    /// Selo obrigatório e ausente/errado: alguém mexeu fora do belt.ran.
    Tampered,
}

/// Decisão pura (testável): marcador + selo gravado + chave → estado.
pub fn judge(required: bool, stored_sig: Option<&str>, key: &[u8], raw: &str) -> Seal {
    match (required, stored_sig) {
        (false, _) => Seal::Legacy,
        (true, Some(sig)) if same(sig.trim(), &gates_sig(key, raw)) => Seal::Valid,
        (true, _) => Seal::Tampered,
    }
}

/// Estado do `gates.json` lido (`raw`) na pasta `dir`.
pub fn gates_status(dir: &Path, raw: &str) -> Result<Seal, String> {
    let required = marker_exists()?;
    if !required {
        return Ok(Seal::Legacy);
    }
    let key = key()?;
    let stored = std::fs::read_to_string(sig_path(dir)).ok();
    Ok(judge(true, stored.as_deref(), &key, raw))
}

/// Grava o selo do conteúdo (e liga o modo obrigatório). Chamado pelo app ao gravar os Gates e quando
/// o usuário confirma o arquivo.
pub fn seal_gates(dir: &Path, raw: &str) -> Result<(), String> {
    let key = key()?;
    std::fs::write(sig_path(dir), gates_sig(&key, raw)).map_err(|e| e.to_string())?;
    set_marker()
}

/// `beltran mcp`: bloqueia um `gates.json` adulterado, com a mensagem certa.
pub fn require_valid(dir: &Path, raw: &str) -> Result<(), String> {
    match gates_status(dir, raw)? {
        Seal::Legacy => Ok(()),
        Seal::Valid => Ok(()),
        Seal::Tampered => Err(
            "gates.json was changed outside belt.ran, so no gate is available to agents until you review it: \
             open belt.ran → Agents and choose «Trust this file» (or re-save your gates)"
                .into(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &[u8] = b"k";

    #[test]
    fn legado_aceita_qualquer_coisa() {
        assert_eq!(judge(false, None, KEY, "[]"), Seal::Legacy);
        assert_eq!(judge(false, Some("lixo"), KEY, "[]"), Seal::Legacy);
    }

    #[test]
    fn selado_confere_so_com_o_conteudo_exato() {
        let raw = r#"[{"id":"g1","writes":"block"}]"#;
        let sig = gates_sig(KEY, raw);
        assert_eq!(judge(true, Some(&sig), KEY, raw), Seal::Valid);
        // o agente troca writes e mantém o selo antigo
        let tampered = r#"[{"id":"g1","writes":"allow"}]"#;
        assert_eq!(judge(true, Some(&sig), KEY, tampered), Seal::Tampered);
        // apagar o selo não volta ao modo legado
        assert_eq!(judge(true, None, KEY, raw), Seal::Tampered);
        // selo com outra chave (forjado sem o cofre)
        assert_eq!(judge(true, Some(&gates_sig(b"outra", raw)), KEY, raw), Seal::Tampered);
        // espaço extra no fim do arquivo também é mudança
        assert_eq!(judge(true, Some(&sig), KEY, &format!("{raw}\n")), Seal::Tampered);
    }

    #[test]
    fn dominios_nao_se_misturam() {
        assert_ne!(hmac_hex(KEY, "a", &["x"]), hmac_hex(KEY, "b", &["x"]));
        assert_ne!(hmac_hex(KEY, "a", &["x", "y"]), hmac_hex(KEY, "a", &["xy"]));
    }
}
