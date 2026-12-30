//! Gates: o que o agente enxerga. Um Gate é um objeto próprio (`gates.json`, na
//! pasta de config do app), separado das conexões do dev: tem papel (nome),
//! destino, **credencial própria** (Keychain, chave `gate:<id>`) e a política
//! do agente — escrita, máscara, tempo limite, só-runbooks. O agente nunca vê
//! pasta, perfil nem senha do dev.

use serde::Deserialize;

use crate::engine::types::ConnectionProfile;

use super::profiles::{self, StoredProfile};

/// = `GATES_STORE` em `src/gates.ts`.
const GATES_STORE: &str = "gates.json";
/// Prefixo da chave do Keychain (= `gateSecretKey` em `src/gates.ts`).
pub const SECRET_PREFIX: &str = "gate:";

/// Política do time sobre o Gate (teto): o membro pode endurecer, nunca afrouxar.
/// Espelho de `effectivePolicy` em `src/teams.ts`. Ausente num campo = fechado.
#[derive(Debug, Clone, Deserialize)]
pub struct TeamPolicy {
    #[serde(default, rename = "agentAccess")]
    pub agent_access: bool,
    #[serde(default, rename = "readOnly")]
    pub read_only: bool,
    #[serde(default)]
    pub writes: Option<String>,
}

fn writes_rank(w: &str) -> u8 {
    match w {
        "allow" => 0,
        "approve" => 1,
        _ => 2, // "block" e qualquer valor desconhecido = o mais fechado
    }
}

/// Gate como o front persiste: campos de conexão (sem senha) + política.
#[derive(Debug, Clone, Deserialize)]
pub struct Gate {
    pub id: String,
    /// Papel: é o nome que o agente usa em `query` («analista-leitura»).
    pub name: String,
    /// Para o agente escolher o Gate certo (o que é, quando usar).
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub environment: Option<String>,
    /// "block" (padrão) | "approve" | "allow". Produção nunca vira "allow".
    #[serde(default)]
    pub writes: Option<String>,
    #[serde(default, rename = "maskAuto")]
    pub mask_auto: Option<bool>,
    #[serde(default, rename = "maskColumns")]
    pub mask_columns: Vec<String>,
    #[serde(default, rename = "timeoutSecs")]
    pub timeout_secs: Option<u64>,
    #[serde(default, rename = "runbookOnly")]
    pub runbook_only: bool,
    /// Desligado pelo próprio dono. Ausente = ligado.
    #[serde(default)]
    pub enabled: Option<bool>,
    /// Fim do acesso (epoch ms): passado esse instante o Gate some para o agente.
    #[serde(default, rename = "expiresAt")]
    pub expires_at: Option<i64>,
    #[serde(default, rename = "maxQueriesPerHour")]
    pub max_queries_per_hour: Option<u32>,
    #[serde(default, rename = "maxRowsPerHour")]
    pub max_rows_per_hour: Option<u64>,
    /// Bancos extras do MESMO servidor que o agente pode escolher (`database` em query/describe).
    /// Vazio/ausente = só o banco do próprio Gate.
    #[serde(default)]
    pub databases: Vec<String>,
    /// Usuário de banco criado pelo assistente («Gate a partir de uma conexão»): os GRANTs só valem nos bancos
    /// escolhidos ali, então esse Gate nunca fica «sem banco fixo». Só a presença importa aqui.
    #[serde(default)]
    pub managed: Option<serde_json::Value>,
    /// Agentes que podem usar o Gate (trechos do nome do cliente MCP). Vazio/ausente = todos.
    #[serde(default)]
    pub clients: Vec<String>,
    /// Objetos-isca: citá-los desliga o Gate na hora (sinal quase certo de agente desviado).
    #[serde(default)]
    pub decoys: Vec<String>,
    /// "approve": toda leitura do agente pede aprovação humana no app. Ausente = leitura livre.
    #[serde(default)]
    pub reads: Option<String>,
    /// Só estes objetos ficam acessíveis ao agente (padrões `tabela`, `schema.*`). Vazio = todos.
    #[serde(default, rename = "allowObjects")]
    pub allow_objects: Vec<String>,
    /// Teto de caracteres por célula (0 = sem teto). Ausente = padrão.
    #[serde(default, rename = "maxCellChars")]
    pub max_cell_chars: Option<usize>,
    /// Detecção de instruções nos dados: "flag" (padrão) | "redact" | "off".
    #[serde(default)]
    pub injection: Option<String>,
    /// Política do time (Gate compartilhado): vale a mais restritiva entre ela e a do Gate.
    #[serde(default, rename = "teamPolicy")]
    pub team_policy: Option<TeamPolicy>,
    #[serde(flatten)]
    pub conn: ConnectionProfile,
}

impl Gate {
    /// O agente só enxerga Gates ligados — pelo dono E pelo time (se houver política).
    pub fn is_enabled(&self) -> bool {
        self.is_enabled_at(chrono::Utc::now().timestamp_millis())
    }

    /// `is_enabled` num instante dado (testável): ligado, com o time de acordo e dentro do prazo.
    pub fn is_enabled_at(&self, now_ms: i64) -> bool {
        self.enabled != Some(false)
            && self.team_policy.as_ref().is_none_or(|p| p.agent_access)
            && self.expires_at.is_none_or(|t| now_ms < t)
    }

    /// Por que o agente não enxerga este Gate agora (para o aviso e a auditoria); `None` = disponível.
    pub fn unavailable_reason(&self, now_ms: i64) -> Option<&'static str> {
        if self.enabled == Some(false) {
            Some("turned off")
        } else if self.expires_at.is_some_and(|t| now_ms >= t) {
            Some("expired")
        } else if self.team_policy.as_ref().is_some_and(|p| !p.agent_access) {
            Some("turned off by the team policy")
        } else {
            None
        }
    }

    /// Escrita efetiva: a mais restritiva entre `writes` do Gate e a do time.
    fn effective_writes(&self) -> String {
        let own = self.writes.clone().unwrap_or_else(|| "block".into());
        let Some(team) = &self.team_policy else { return own };
        if team.read_only {
            return "block".into();
        }
        let cap = team.writes.as_deref().unwrap_or("block");
        if writes_rank(cap) > writes_rank(&own) { cap.to_string() } else { own }
    }

    /// A forma que o resto do servidor (guardas, sessões, auditoria) já consome.
    /// Sem `writes`, o padrão é BLOQUEAR — o Gate é opt-in a escrita, não o contrário.
    pub fn into_profile(self) -> StoredProfile {
        let secret_key = Some(format!("{SECRET_PREFIX}{}", self.id));
        let writes = self.effective_writes();
        let no_fixed_db = self.conn.database.as_deref().is_none_or(|d| d.trim().is_empty());
        StoredProfile {
            id: self.id,
            name: self.name,
            environment: self.environment,
            read_only: self.conn.read_only,
            agent_access: true,
            agent_timeout_secs: self.timeout_secs,
            agent_writes: Some(writes),
            agent_mask_auto: self.mask_auto,
            agent_databases: self.databases.iter().map(|d| d.trim().to_string()).filter(|d| !d.is_empty()).collect(),
            agent_any_database: no_fixed_db && self.managed.is_none(),
            session_db: None,
            agent_clients: self.clients.iter().map(|c| c.trim().to_string()).filter(|c| !c.is_empty()).collect(),
            agent_max_queries_per_hour: self.max_queries_per_hour,
            agent_max_rows_per_hour: self.max_rows_per_hour,
            agent_mask_columns: self.mask_columns,
            agent_runbook_only: self.runbook_only,
            agent_description: self.description,
            secret_key,
            shield: super::profiles::Shield {
                decoys: self.decoys.iter().map(|d| d.trim().to_string()).filter(|d| !d.is_empty()).collect(),
                reads_approve: self.reads.as_deref() == Some("approve"),
                allow_objects: self.allow_objects.iter().map(|d| d.trim().to_string()).filter(|d| !d.is_empty()).collect(),
                max_cell_chars: self.max_cell_chars,
                injection: super::inject::InjectionMode::parse(self.injection.as_deref()),
            },
            conn: self.conn,
        }
    }
}

/// Interpreta `gates.json`. Entradas inválidas são puladas (e avisadas no stderr).
pub fn parse_gates(raw: &str) -> Result<Vec<Gate>, String> {
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    let items: Vec<serde_json::Value> = serde_json::from_str(raw).map_err(|e| format!("invalid gates.json: {e}"))?;
    Ok(items
        .into_iter()
        .filter_map(|v| match serde_json::from_value::<Gate>(v) {
            Ok(g) => Some(g),
            Err(e) => {
                eprintln!("beltran mcp: skipped a gate ({e})");
                None
            }
        })
        .collect())
}

/// Os Gates salvos, relidos a cada chamada. `None` = o app ainda não gravou
/// `gates.json` (≠ lista vazia: o usuário apagou todos os Gates).
pub fn load() -> Result<Option<Vec<Gate>>, String> {
    let dir = profiles::config_dir().ok_or("system configuration folder not found")?;
    match std::fs::read_to_string(dir.join(GATES_STORE)) {
        Ok(mut raw) => {
            // Um `gates.json` mexido fora do app (política, máscara, prazo) não vale para o agente.
            // Uma releitura cobre a janela de milissegundos entre o app gravar o arquivo e o selo.
            if super::seal::require_valid(&dir, &raw).is_err() {
                std::thread::sleep(std::time::Duration::from_millis(150));
                raw = std::fs::read_to_string(dir.join(GATES_STORE)).unwrap_or(raw);
                super::seal::require_valid(&dir, &raw)?;
            }
            parse_gates(&raw).map(Some)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Desliga um Gate (`enabled: false`) escrevendo `gates.json` e o selo, como o app faria. Usado pela armadilha:
/// um agente que toca um objeto-isca perde o Gate na hora, sem esperar o usuário.
pub fn disable(id: &str) -> Result<(), String> {
    let dir = profiles::config_dir().ok_or("system configuration folder not found")?;
    let path = dir.join(GATES_STORE);
    let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mut items: Vec<serde_json::Value> = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let mut found = false;
    for it in items.iter_mut() {
        if it.get("id").and_then(|v| v.as_str()) == Some(id) {
            it["enabled"] = serde_json::Value::Bool(false);
            found = true;
        }
    }
    if !found {
        return Err(format!("gate {id} not found"));
    }
    let out = serde_json::to_string_pretty(&items).map_err(|e| e.to_string())?;
    super::seal::seal_gates(&dir, &out)?;
    std::fs::write(&path, out).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::profiles::WritePolicy;

    const RAW: &str = r#"[
      {"id":"g1","name":"analista-leitura","description":"vendas, só leitura","driver":"postgres",
       "host":"db","port":5432,"user":"claude_ro","password":"","database":"vendas","tls":"require"},
      {"id":"g2","name":"suporte-prod","driver":"mysql","host":"p","port":3306,"user":"ro","password":"",
       "environment":"production","writes":"approve","runbookOnly":true,"timeoutSecs":10},
      {"id":"g3","name":"x","driver":"sqlite","host":"","port":0,"user":"","password":"","database":":memory:","writes":"allow","maskColumns":["cpf"]},
      {"id":"g4","name":"quebrado","driver":"oracle"}
    ]"#;

    #[test]
    fn le_gates_e_pula_entrada_invalida() {
        let gs = parse_gates(RAW).unwrap();
        assert_eq!(gs.iter().map(|g| g.name.as_str()).collect::<Vec<_>>(), ["analista-leitura", "suporte-prod", "x"]);
        assert!(parse_gates("").unwrap().is_empty());
    }

    #[test]
    fn gate_sem_writes_bloqueia_e_tem_segredo_proprio() {
        let p = parse_gates(RAW).unwrap().remove(0).into_profile();
        assert_eq!(p.write_policy(), WritePolicy::Block);
        assert!(p.agent_read_only());
        assert_eq!(p.secret_key.as_deref(), Some("gate:g1"));
        assert_eq!(p.agent_description.as_deref(), Some("vendas, só leitura"));
    }

    #[test]
    fn gate_sem_banco_fixo_libera_qualquer_banco_do_servidor() {
        let pg = |extra: &str| {
            let raw = format!(r#"[{{"id":"p","name":"p","driver":"postgres","host":"h","port":5432,"user":"u","password":""{extra}}}]"#);
            parse_gates(&raw).unwrap().remove(0).into_profile()
        };
        // sem banco (ou só espaços): qualquer banco, como uma conexão do app sem banco
        assert!(pg("").agent_any_database);
        assert!(pg(r#","database":"  ""#).agent_any_database);
        // banco fixo: só ele e os extras da lista
        assert!(!pg(r#","database":"vendas""#).agent_any_database);
        // usuário criado pelo assistente: os GRANTs só valem nos bancos escolhidos, então não abre
        assert!(!pg(r#","managed":{"adminProfileId":"a","role":"belt_ro_x"}"#).agent_any_database);
    }

    #[test]
    fn politica_do_gate_vira_politica_do_agente() {
        let mut gs = parse_gates(RAW).unwrap();
        let prod = gs.remove(1).into_profile();
        assert_eq!(prod.write_policy(), WritePolicy::Approve);
        assert!(prod.agent_runbook_only);
        assert_eq!(prod.agent_timeout_secs(), 10);
        let livre = gs.remove(1).into_profile();
        assert_eq!(livre.write_policy(), WritePolicy::Allow);
        assert_eq!(livre.mask_rules().columns, vec!["cpf".to_string()]);
    }

    #[test]
    fn politica_do_time_so_endurece_e_pode_desligar() {
        let gate = |extra: &str| {
            let raw = format!(
                r#"[{{"id":"t","name":"t","driver":"sqlite","host":"","port":0,"user":"","password":"",
                  "database":":memory:","writes":"allow"{extra}}}]"#
            );
            parse_gates(&raw).unwrap().remove(0)
        };
        // sem política do time: vale o do Gate
        assert!(gate("").is_enabled());
        assert_eq!(gate("").into_profile().write_policy(), WritePolicy::Allow);
        // o time limita a «aprovação»; o Gate (allow) não afrouxa
        let g = gate(r#","teamPolicy":{"agentAccess":true,"writes":"approve"}"#);
        assert!(g.is_enabled());
        assert_eq!(g.into_profile().write_policy(), WritePolicy::Approve);
        // o dono endurece além do time
        let raw = r#"[{"id":"t","name":"t","driver":"sqlite","host":"","port":0,"user":"","password":"",
          "database":":memory:","writes":"block","teamPolicy":{"agentAccess":true,"writes":"allow"}}]"#;
        assert_eq!(parse_gates(raw).unwrap().remove(0).into_profile().write_policy(), WritePolicy::Block);
        // somente-leitura do time vence tudo
        let g = gate(r#","teamPolicy":{"agentAccess":true,"readOnly":true,"writes":"allow"}"#);
        assert_eq!(g.into_profile().write_policy(), WritePolicy::Block);
        // política do time sem agentAccess (ou fechada por omissão) desliga o Gate
        assert!(!gate(r#","teamPolicy":{"writes":"allow"}"#).is_enabled());
        assert!(!gate(r#","teamPolicy":{"agentAccess":false}"#).is_enabled());
        // o dono desliga o próprio Gate
        assert!(!gate(r#","enabled":false"#).is_enabled());
    }

    #[test]
    fn prazo_do_gate_e_limites_viram_politica() {
        let raw = r#"[{"id":"t","name":"t","driver":"sqlite","host":"","port":0,"user":"","password":"",
          "database":":memory:","expiresAt":1000,"maxQueriesPerHour":30,"maxRowsPerHour":5000}]"#;
        let g = parse_gates(raw).unwrap().remove(0);
        assert!(g.is_enabled_at(999), "antes do prazo");
        assert!(!g.is_enabled_at(1000), "no instante do prazo já expirou");
        assert!(!g.is_enabled_at(5000));
        let p = g.into_profile();
        assert_eq!((p.agent_max_queries_per_hour, p.agent_max_rows_per_hour), (Some(30), Some(5000)));
        // sem prazo nunca expira
        let raw = r#"[{"id":"t","name":"t","driver":"sqlite","host":"","port":0,"user":"","password":"","database":":memory:"}]"#;
        assert!(parse_gates(raw).unwrap().remove(0).is_enabled_at(i64::MAX));
    }

    #[test]
    fn producao_nunca_vira_escrita_livre() {
        let raw = r#"[{"id":"p","name":"p","driver":"sqlite","host":"","port":0,"user":"","password":"",
          "database":":memory:","environment":"production","writes":"allow"}]"#;
        assert_eq!(parse_gates(raw).unwrap().remove(0).into_profile().write_policy(), WritePolicy::Block);
    }
}
