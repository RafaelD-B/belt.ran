//! A «conexão» do agente: política + destino que o servidor consome (`StoredProfile`),
//! montada a partir de um Gate (`gates.rs`) — as conexões do dev (`profiles.json`) NÃO
//! passam por aqui. A senha vem do Keychain, na chave do Gate (`secret_key`). Nada é gravado daqui.

use std::path::PathBuf;

use serde::Deserialize;

use crate::engine::types::{ConnectionProfile, DriverKind};

/// = `identifier` do `tauri.conf.json` (nome da pasta de config do app).
const APP_IDENTIFIER: &str = "com.beltran.app";
/// = `KEYCHAIN_SERVICE` em `commands.rs`.
const KEYCHAIN_SERVICE: &str = "Beltran";
/// Tempo limite padrão de uma query do agente (= `AGENT_TIMEOUT_DEFAULT` no front).
pub const AGENT_TIMEOUT_DEFAULT_SECS: u64 = 60;
/// Teto do tempo limite configurável por conexão (1 hora).
pub const AGENT_TIMEOUT_MAX_SECS: u64 = 3600;
/// Sobrescreve a pasta de config (testes / builds de dev).
pub const CONFIG_DIR_ENV: &str = "BELTRAN_CONFIG_DIR";

/// Proteções extras contra injeção de prompt e excesso de alcance (só Gates). Tudo opcional; o padrão é o
/// comportamento de sempre mais a higiene dos resultados (`agent::inject`).
#[derive(Debug, Clone, Default)]
pub struct Shield {
    /// Objetos-isca (tabelas/coleções) que nenhum uso legítimo toca: citá-los desliga o Gate.
    pub decoys: Vec<String>,
    /// Toda LEITURA (`query`/`run_doc`) pede aprovação humana, como as escritas.
    pub reads_approve: bool,
    /// Só estes objetos (padrões `tabela`, `schema.*`…) são acessíveis; vazio = todos.
    pub allow_objects: Vec<String>,
    /// Teto de caracteres por célula devolvida; `None` = padrão (`inject::DEFAULT_MAX_CELL_CHARS`), 0 = sem teto.
    pub max_cell_chars: Option<usize>,
    pub injection: super::inject::InjectionMode,
}

/// Perfil como o front persiste: o `ConnectionProfile` do engine + o que só
/// importa para a política de acesso dos agentes.
#[derive(Debug, Clone, Deserialize)]
pub struct StoredProfile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub environment: Option<String>,
    #[serde(default, rename = "readOnly")]
    pub read_only: bool,
    #[serde(default, rename = "agentAccess")]
    pub agent_access: bool,
    /// Tempo limite (s) de cada query do agente nesta conexão. Ausente = padrão.
    #[serde(default, rename = "agentTimeoutSecs")]
    pub agent_timeout_secs: Option<u64>,
    /// Escritas do agente: "allow" | "approve" | "block". Ausente = padrão do
    /// ambiente (produção bloqueia; o resto permite). Ver `write_policy`.
    #[serde(default, rename = "agentWrites")]
    pub agent_writes: Option<String>,
    /// Mascarar para o agente as colunas com nome sensível (email, cpf…).
    /// Ausente = ligado.
    #[serde(default, rename = "agentMaskAuto")]
    pub agent_mask_auto: Option<bool>,
    /// Colunas mascaradas além das automáticas (nomes exatos).
    #[serde(default, rename = "agentMaskColumns")]
    pub agent_mask_columns: Vec<String>,
    /// O agente não manda SQL livre nesta conexão: só executa runbooks do time
    /// (cadernos/consultas com a tag `agent`) via `run_doc`.
    #[serde(default, rename = "agentRunbookOnly")]
    pub agent_runbook_only: bool,
    /// Texto livre para o agente escolher a conexão certa (o que é, quando usar).
    #[serde(default, rename = "agentDescription")]
    pub agent_description: Option<String>,
    /// Teto de chamadas por hora (janela móvel, contada no log de auditoria). Ausente = sem teto.
    #[serde(default, rename = "agentMaxQueriesPerHour")]
    pub agent_max_queries_per_hour: Option<u32>,
    /// Teto de linhas devolvidas por hora. Ausente = sem teto.
    #[serde(default, rename = "agentMaxRowsPerHour")]
    pub agent_max_rows_per_hour: Option<u64>,
    /// Só estes agentes (trecho do nome que o cliente MCP informa, sem caixa) enxergam o Gate.
    /// Vazio = qualquer um. O nome é AUTODECLARADO pelo cliente: organiza, não é segurança.
    #[serde(default, rename = "agentClients")]
    pub agent_clients: Vec<String>,
    /// Bancos EXTRA (além de `conn.database`) que o agente pode escolher neste servidor. Vazio = só o do Gate.
    #[serde(default, rename = "agentDatabases")]
    pub agent_databases: Vec<String>,
    /// Gate SEM banco fixo: o agente escolhe qualquer banco do servidor (a barreira é o usuário do banco,
    /// como numa conexão do app sem banco). Só o Gate liga isto; nunca vem do disco do perfil.
    #[serde(skip)]
    pub agent_any_database: bool,
    /// Banco escolhido numa chamada (`database` do agente): a sessão é por (Gate, banco). Nunca vem do disco.
    #[serde(skip)]
    pub session_db: Option<String>,
    /// Chave do segredo no Keychain quando não é o `id` (Gates: `gate:<id>`).
    #[serde(skip)]
    pub secret_key: Option<String>,
    /// Proteções extras do Gate (injeção, objetos permitidos…). Não vem do disco do perfil: o Gate preenche.
    #[serde(skip)]
    pub shield: Shield,
    #[serde(flatten)]
    pub conn: ConnectionProfile,
}

/// O que acontece quando o agente tenta ESCREVER nesta conexão.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WritePolicy {
    Allow,
    /// Pede aprovação humana no app antes de rodar a escrita.
    Approve,
    Block,
}

impl StoredProfile {
    /// Somente-leitura: sempre bloqueia. Produção: bloqueia ou pede aprovação —
    /// nunca escrita livre. O resto: permite (padrão), pede aprovação ou bloqueia.
    pub fn write_policy(&self) -> WritePolicy {
        if self.read_only {
            return WritePolicy::Block;
        }
        let prod = self.environment.as_deref() == Some("production");
        match self.agent_writes.as_deref() {
            Some("approve") => WritePolicy::Approve,
            Some("block") => WritePolicy::Block,
            _ if prod => WritePolicy::Block,
            _ => WritePolicy::Allow,
        }
    }

    /// A sessão das LEITURAS do agente abre somente-leitura no banco? Sim em
    /// tudo que não é escrita livre: com aprovação, só a escrita aprovada roda
    /// numa sessão de escrita à parte (`with_password(.., true)`).
    pub fn agent_read_only(&self) -> bool {
        self.write_policy() != WritePolicy::Allow
    }

    /// Regras de mascaramento de dados sensíveis para o agente.
    pub fn mask_rules(&self) -> super::mask::MaskRules {
        super::mask::MaskRules {
            auto: self.agent_mask_auto.unwrap_or(true),
            columns: self.agent_mask_columns.iter().filter(|c| !c.trim().is_empty()).cloned().collect(),
        }
    }

    /// Tempo limite de cada query do agente: o da conexão, ou o padrão,
    /// sempre dentro de [1 s, `AGENT_TIMEOUT_MAX_SECS`].
    pub fn agent_timeout_secs(&self) -> u64 {
        self.agent_timeout_secs
            .unwrap_or(AGENT_TIMEOUT_DEFAULT_SECS)
            .clamp(1, AGENT_TIMEOUT_MAX_SECS)
    }

    /// Motivo legível do bloqueio de escrita.
    pub fn read_only_reason(&self) -> &'static str {
        if self.environment.as_deref() == Some("production") {
            "production"
        } else {
            "read-only"
        }
    }
}

/// Mesma pasta que o Tauri resolve em `app_config_dir()`.
pub(crate) fn config_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os(CONFIG_DIR_ENV) {
        return Some(PathBuf::from(dir));
    }
    dirs::config_dir().map(|d| d.join(APP_IDENTIFIER))
}

/// Interpreta um `profiles.json` legado (só os testes de política usam: o servidor lê Gates).
#[cfg(test)]
/// Interpreta o conteúdo do `profiles.json`. Entradas que não parseiam são
/// puladas (e avisadas no stderr) em vez de derrubar a lista toda.
pub fn parse_profiles(raw: &str) -> Result<Vec<StoredProfile>, String> {
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    let items: Vec<serde_json::Value> =
        serde_json::from_str(raw).map_err(|e| format!("invalid profiles.json: {e}"))?;
    Ok(items
        .into_iter()
        .filter_map(|v| match serde_json::from_value::<StoredProfile>(v) {
            Ok(p) => Some(p),
            Err(e) => {
                eprintln!("beltran mcp: skipped a connection ({e})");
                None
            }
        })
        .collect())
}

/// Perfil pronto para conectar: senha do Keychain quando o engine usa senha.
/// `writable`: a sessão de uma escrita APROVADA (só com `WritePolicy::Approve`).
pub fn with_password(p: &StoredProfile, writable: bool) -> Result<ConnectionProfile, String> {
    let mut conn = p.conn.clone();
    // Fora da escrita livre, a sessão do agente abre somente-leitura no banco
    // (engine/isolation.rs) — não só a guarda de texto. A exceção é a sessão da
    // escrita aprovada, e nunca numa conexão somente-leitura.
    conn.read_only = if writable { p.read_only } else { p.agent_read_only() };
    // SQLite não tem senha — não toca no Keychain (nem pede acesso ao SO).
    if !conn.password.is_empty() || conn.driver == DriverKind::Sqlite {
        return Ok(conn);
    }
    let key = p.secret_key.as_deref().unwrap_or(&p.id);
    match keyring::Entry::new(KEYCHAIN_SERVICE, key).and_then(|e| e.get_password()) {
        Ok(pw) => conn.password = pw,
        Err(keyring::Error::NoEntry) => {}
        Err(e) => return Err(keychain_error(&p.name, &e)),
    }
    Ok(conn)
}

/// Erro do cofre com a dica certa para o SO. «Negado» só faz sentido no macOS;
/// no Linux sem Secret Service (ex.: sem sessão gráfica) o cofre está é
/// INDISPONÍVEL, e a mensagem precisa dizer isso.
fn keychain_error(name: &str, e: &keyring::Error) -> String {
    let hint = if cfg!(target_os = "macos") {
        "allow access when macOS asks (Keychain), then try again"
    } else if cfg!(target_os = "linux") {
        "a Secret Service (e.g. gnome-keyring or KWallet) must be running and unlocked in a logged-in session"
    } else {
        "check that the Windows Credential Manager is available"
    };
    format!("couldn't read the password for «{name}» from the system keychain: {e} — {hint}")
}

#[cfg(test)]
mod tests {
    use super::*;

    // Formato exato que o front grava (password zerada, campos só de UI).
    const RAW: &str = r##"[
      {"id":"a1","name":"Demo (local)","driver":"sqlite","host":"","port":0,"user":"",
       "password":"","database":":memory:","tls":"disable","agentAccess":true},
      {"id":"b2","name":"prod-pg","driver":"postgres","host":"db","port":5432,"user":"app",
       "password":"","database":"app","environment":"production","color":"#f00",
       "folder":"Clientes","tls":"verifyfull","ssh":null,"options":{},"agentAccess":true},
      {"id":"c3","name":"cache","driver":"redis","host":"localhost","port":6379,"user":"",
       "password":"","tls":"disable","readOnly":true},
      {"id":"d4","name":"quebrado","driver":"oracle"}
    ]"##;

    #[test]
    fn le_o_formato_do_front_e_pula_entrada_invalida() {
        let ps = parse_profiles(RAW).unwrap();
        assert_eq!(ps.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["Demo (local)", "prod-pg", "cache"]);
        assert!(ps[0].agent_access && !ps[0].agent_read_only());
        assert!(ps[1].agent_read_only());
        assert_eq!(ps[1].read_only_reason(), "production");
        assert!(!ps[2].agent_access, "agentAccess ausente = desligado");
        assert!(ps[2].agent_read_only());
        assert_eq!(ps[2].read_only_reason(), "read-only");
    }

    #[test]
    fn tempo_limite_padrao_e_teto() {
        let mut p = parse_profiles(RAW).unwrap().remove(0);
        assert_eq!(p.agent_timeout_secs(), AGENT_TIMEOUT_DEFAULT_SECS);
        p.agent_timeout_secs = Some(5);
        assert_eq!(p.agent_timeout_secs(), 5);
        p.agent_timeout_secs = Some(0);
        assert_eq!(p.agent_timeout_secs(), 1);
        p.agent_timeout_secs = Some(999_999);
        assert_eq!(p.agent_timeout_secs(), AGENT_TIMEOUT_MAX_SECS);
        let raw = r#"[{"id":"x","name":"x","driver":"sqlite","host":"","port":0,"user":"","password":"","agentTimeoutSecs":15}]"#;
        assert_eq!(parse_profiles(raw).unwrap()[0].agent_timeout_secs(), 15);
    }

    #[test]
    fn arquivo_vazio_e_lista_vazia() {
        assert!(parse_profiles("").unwrap().is_empty());
        assert!(parse_profiles("[]").unwrap().is_empty());
    }

    #[test]
    fn erro_do_cofre_explica_o_so() {
        let e = keyring::Error::NoStorageAccess("locked".into());
        let msg = keychain_error("prod-pg", &e);
        assert!(msg.contains("«prod-pg»") && msg.contains("locked"), "{msg}");
        if cfg!(target_os = "linux") {
            assert!(msg.contains("Secret Service"));
        } else if cfg!(target_os = "macos") {
            assert!(msg.contains("allow access"));
        }
    }

    #[test]
    fn sqlite_nao_consulta_o_keychain() {
        let p = &parse_profiles(RAW).unwrap()[0];
        assert_eq!(with_password(p, false).unwrap().database.as_deref(), Some(":memory:"));
    }

    #[test]
    fn politica_de_escrita_por_ambiente() {
        let p = |env: Option<&str>, ro: bool, w: Option<&str>| {
            let mut ps = parse_profiles(r#"[{"id":"a","name":"a","driver":"sqlite","host":"","port":0,"user":"","password":"","database":":memory:"}]"#).unwrap();
            let mut x = ps.remove(0);
            x.environment = env.map(str::to_string);
            x.read_only = ro;
            x.agent_writes = w.map(str::to_string);
            x
        };
        assert_eq!(p(None, false, None).write_policy(), WritePolicy::Allow);
        assert_eq!(p(None, false, Some("approve")).write_policy(), WritePolicy::Approve);
        assert_eq!(p(None, false, Some("block")).write_policy(), WritePolicy::Block);
        assert_eq!(p(Some("production"), false, None).write_policy(), WritePolicy::Block);
        assert_eq!(p(Some("production"), false, Some("approve")).write_policy(), WritePolicy::Approve);
        // produção nunca vira escrita livre, mesmo pedindo "allow"
        assert_eq!(p(Some("production"), false, Some("allow")).write_policy(), WritePolicy::Block);
        // somente-leitura vence tudo
        assert_eq!(p(None, true, Some("approve")).write_policy(), WritePolicy::Block);
        // com aprovação, as leituras ficam em sessão somente-leitura
        let ap = p(Some("production"), false, Some("approve"));
        assert!(ap.agent_read_only());
        assert!(with_password(&ap, false).unwrap().read_only);
        assert!(!with_password(&ap, true).unwrap().read_only);
        assert!(with_password(&p(None, true, Some("approve")), true).unwrap().read_only);
    }
}
