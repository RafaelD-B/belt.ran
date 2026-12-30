//! Licença do belt.ran (recursos pagos, ex.: «dba» = topologia de alta disponibilidade).
//!
//! Formato da chave: `BELT1-<payload>.<assinatura>`, ambos em base64url sem padding.
//! `payload` é um JSON (`LicensePayload`) e a assinatura é Ed25519 sobre os bytes do JSON.
//! A verificação é 100% offline: só a chave PÚBLICA mora no app; a privada fica com o
//! emissor (`scripts/license/issue.mjs`). A chave ativada vive em `license.key` na pasta
//! de config do app.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};

/// Chave pública Ed25519 de produção (32 bytes). Gerada por `scripts/license/keygen.mjs`.
const PUBLIC_KEY: [u8; 32] = [
    0xb0, 0x08, 0x22, 0xe8, 0x87, 0xff, 0x15, 0x53, 0x2e, 0x4e, 0x7d, 0x29, 0x07, 0x30, 0x20, 0xe3,
    0xf4, 0x84, 0x8b, 0xd3, 0x56, 0x4f, 0x90, 0xb2, 0xaa, 0x28, 0x10, 0xc5, 0x27, 0xce, 0xe1, 0x2e,
];

const PREFIX: &str = "BELT1-";
const STORE_FILE: &str = "license.key";

/// Conteúdo assinado da licença.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LicensePayload {
    /// Identificador único da licença (para suporte/revogação manual).
    pub id: String,
    /// Titular (nome ou e-mail).
    pub sub: String,
    /// Recursos liberados, ex.: `["dba"]`.
    pub features: Vec<String>,
    /// Emitida em (unix, s).
    pub iat: i64,
    /// Expira em (unix, s). `None` = perpétua.
    #[serde(default)]
    pub exp: Option<i64>,
}

/// Estado exposto ao front.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LicenseStatus {
    /// `none` | `valid` | `expired` | `invalid`
    pub state: String,
    pub license: Option<LicensePayload>,
    pub reason: Option<String>,
}

#[derive(Debug, PartialEq)]
pub enum LicenseError {
    Format,
    Signature,
    Expired(LicensePayload),
}

impl std::fmt::Display for LicenseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            LicenseError::Format => write!(f, "chave de licença em formato inválido"),
            LicenseError::Signature => write!(f, "assinatura da licença não confere"),
            LicenseError::Expired(_) => write!(f, "licença expirada"),
        }
    }
}

/// Verifica a chave contra uma chave pública (separado para os testes usarem a sua).
pub fn verify_with(token: &str, public_key: &[u8], now: i64) -> Result<LicensePayload, LicenseError> {
    // Tolera espaços/quebras de linha de quem colou a chave de um e-mail.
    let token: String = token.chars().filter(|c| !c.is_whitespace()).collect();
    let body = token.strip_prefix(PREFIX).ok_or(LicenseError::Format)?;
    let (p64, s64) = body.split_once('.').ok_or(LicenseError::Format)?;
    let payload = URL_SAFE_NO_PAD.decode(p64).map_err(|_| LicenseError::Format)?;
    let sig = URL_SAFE_NO_PAD.decode(s64).map_err(|_| LicenseError::Format)?;
    UnparsedPublicKey::new(&ED25519, public_key)
        .verify(&payload, &sig)
        .map_err(|_| LicenseError::Signature)?;
    let lic: LicensePayload = serde_json::from_slice(&payload).map_err(|_| LicenseError::Format)?;
    match lic.exp {
        Some(exp) if exp < now => Err(LicenseError::Expired(lic)),
        _ => Ok(lic),
    }
}

pub fn verify(token: &str, now: i64) -> Result<LicensePayload, LicenseError> {
    verify_with(token, &PUBLIC_KEY, now)
}

fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Estado a partir do conteúdo de `license.key` ("" = sem licença).
pub fn status_of(raw: &str, now: i64) -> LicenseStatus {
    if raw.trim().is_empty() {
        return LicenseStatus { state: "none".into(), license: None, reason: None };
    }
    match verify(raw, now) {
        Ok(lic) => LicenseStatus { state: "valid".into(), license: Some(lic), reason: None },
        Err(LicenseError::Expired(lic)) => LicenseStatus {
            state: "expired".into(),
            license: Some(lic),
            reason: Some("licença expirada".into()),
        },
        Err(e) => LicenseStatus { state: "invalid".into(), license: None, reason: Some(e.to_string()) },
    }
}

fn store_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join(STORE_FILE))
}

fn read_stored(app: &tauri::AppHandle) -> String {
    store_path(app).ok().and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default()
}

/// A licença ativada libera `feature`? Usado pelos comandos pagos no backend.
pub fn has_feature(app: &tauri::AppHandle, feature: &str) -> bool {
    matches!(verify(&read_stored(app), now_unix()), Ok(lic) if lic.features.iter().any(|f| f == feature))
}

#[tauri::command]
pub fn license_status(app: tauri::AppHandle) -> LicenseStatus {
    status_of(&read_stored(&app), now_unix())
}

/// Valida e grava a chave. Chave inválida/expirada não é gravada.
#[tauri::command]
pub fn license_activate(app: tauri::AppHandle, key: String) -> Result<LicenseStatus, String> {
    verify(&key, now_unix()).map_err(|e| e.to_string())?;
    let path = store_path(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let clean: String = key.chars().filter(|c| !c.is_whitespace()).collect();
    std::fs::write(&path, clean).map_err(|e| e.to_string())?;
    Ok(license_status(app))
}

#[tauri::command]
pub fn license_remove(app: tauri::AppHandle) -> Result<LicenseStatus, String> {
    let path = store_path(&app)?;
    match std::fs::remove_file(&path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    Ok(license_status(app))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::rand::SystemRandom;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    fn keypair() -> Ed25519KeyPair {
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
        Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap()
    }

    fn issue(kp: &Ed25519KeyPair, lic: &LicensePayload) -> String {
        let payload = serde_json::to_vec(lic).unwrap();
        let sig = kp.sign(&payload);
        format!("{PREFIX}{}.{}", URL_SAFE_NO_PAD.encode(&payload), URL_SAFE_NO_PAD.encode(sig.as_ref()))
    }

    fn lic(exp: Option<i64>) -> LicensePayload {
        LicensePayload { id: "t1".into(), sub: "Fulano".into(), features: vec!["dba".into()], iat: 100, exp }
    }

    #[test]
    fn aceita_chave_assinada() {
        let kp = keypair();
        let tok = issue(&kp, &lic(None));
        assert_eq!(verify_with(&tok, kp.public_key().as_ref(), 1_000).unwrap(), lic(None));
        // espaços/quebras coladas de e-mail não atrapalham
        let quebrada = format!("  {}\n{}  ", &tok[..20], &tok[20..]);
        assert!(verify_with(&quebrada, kp.public_key().as_ref(), 1_000).is_ok());
    }

    #[test]
    fn recusa_outra_chave_publica_e_adulteracao() {
        let kp = keypair();
        let tok = issue(&kp, &lic(None));
        assert_eq!(verify_with(&tok, keypair().public_key().as_ref(), 1_000), Err(LicenseError::Signature));
        // troca o payload mantendo a assinatura (ex.: tentar adicionar features)
        let mut outro = lic(None);
        outro.features.push("tudo".into());
        let forjado = format!(
            "{PREFIX}{}.{}",
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(&outro).unwrap()),
            tok.split_once('.').unwrap().1
        );
        assert_eq!(verify_with(&forjado, kp.public_key().as_ref(), 1_000), Err(LicenseError::Signature));
    }

    #[test]
    fn expiracao() {
        let kp = keypair();
        let tok = issue(&kp, &lic(Some(500)));
        assert!(verify_with(&tok, kp.public_key().as_ref(), 499).is_ok());
        assert_eq!(verify_with(&tok, kp.public_key().as_ref(), 501), Err(LicenseError::Expired(lic(Some(500)))));
    }

    #[test]
    fn formato_invalido() {
        let pk = keypair();
        for t in ["", "lixo", "BELT1-", "BELT1-abc", "BELT1-!!.??", "OUTRO-abc.def"] {
            assert_eq!(verify_with(t, pk.public_key().as_ref(), 0), Err(LicenseError::Format), "{t}");
        }
    }

    #[test]
    fn status_sem_licenca_e_invalida() {
        assert_eq!(status_of("", 0).state, "none");
        assert_eq!(status_of("BELT1-xx.yy", 0).state, "invalid");
    }

    // Gerado por scripts/license/keygen.mjs + issue.mjs com um par de TESTE (a privada foi
    // descartada). Não é a chave de produção. Usado só em `license::tests`.
    const FIXTURE_PUBLIC_KEY: [u8; 32] = [
        0x02, 0xd7, 0xde, 0xa8, 0x22, 0x5f, 0x9e, 0x4a, 0x79, 0xcd, 0xde, 0xc5, 0x29, 0xe1, 0x2f, 0x7d,
        0xbf, 0xef, 0x10, 0xeb, 0x66, 0x92, 0x0d, 0x3f, 0x15, 0xb9, 0xb2, 0x56, 0xc9, 0x58, 0x24, 0xe4,
    ];
    const FIXTURE_TOKEN: &str = "BELT1-eyJpZCI6ImMzMGM3OTY3LWNmMjItNDA2OC04MTY1LTU2MTZjYjRmOWM5YyIsInN1YiI6IlRlc3RlIiwiZmVhdHVyZXMiOlsiZGJhIl0sImlhdCI6MTc5MTY1NTY3OCwiZXhwIjpudWxsfQ.n7arhoi6gs9XjTOajnorHUd7r45sRquS0odqSvQIAWFoIKEZNCT8Srj3ikKVwYl7elrsaIgUcWHLLGnIjDG0CA";

    /// Chave emitida pelo `scripts/license/issue.mjs` (Node) com o par de TESTE acima:
    /// garante que o formato do emissor e o do app continuam compatíveis.
    #[test]
    fn compativel_com_o_emissor_node() {
        let lic = verify_with(FIXTURE_TOKEN, &FIXTURE_PUBLIC_KEY, 0).unwrap();
        assert_eq!(lic.sub, "Teste");
        assert_eq!(lic.features, vec!["dba".to_string()]);
    }
}
