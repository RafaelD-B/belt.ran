use serde::Serialize;
use tauri::{Manager, State};

use crate::engine::driver;
use crate::engine::session::SessionManager;
use crate::engine::stream::StreamManager;
use crate::engine::types::{ConnectionProfile, DriverKind, QueryOutcome, StreamPage};

#[derive(Serialize)]
pub struct TestResult {
    /// Versão do servidor (best-effort; None quando o driver não expõe fácil).
    pub server_version: Option<String>,
    /// Tempo do connect+ping em milissegundos.
    pub elapsed_ms: u64,
}

/// Query de versão por engine (None = sem query simples de versão).
fn version_query(driver: &DriverKind) -> Option<&'static str> {
    match driver {
        DriverKind::Postgres | DriverKind::Mysql | DriverKind::Doris | DriverKind::Clickhouse => {
            Some("SELECT version()")
        }
        DriverKind::Sqlserver => Some("SELECT @@VERSION"),
        DriverKind::Sqlite => Some("SELECT sqlite_version()"),
        DriverKind::Mongodb | DriverKind::Kafka | DriverKind::Mcp | DriverKind::Redis | DriverKind::Dynamodb => None,
    }
}

/// Sistema operacional real (fonte de verdade do Rust, não heurística do webview):
/// Caminho do executável a registrar nos clientes MCP. Num AppImage, `current_exe()` é um ponto de
/// montagem TEMPORÁRIO (`/tmp/.mount_xxx/usr/bin/beltran`) que some quando o app fecha — o `claude mcp
/// add` ficaria apontando para o nada. O caminho estável é o do próprio arquivo `.AppImage`, que o
/// runtime expõe em `$APPIMAGE`. Fora de um AppImage vale o `current_exe()`.
pub(crate) fn pick_app_exe(
    current: std::path::PathBuf,
    appimage: Option<std::ffi::OsString>,
    is_file: impl Fn(&std::path::Path) -> bool,
) -> std::path::PathBuf {
    match appimage.map(std::path::PathBuf::from) {
        Some(p) if !p.as_os_str().is_empty() && is_file(&p) => p,
        _ => current,
    }
}

pub(crate) fn app_exe() -> Result<std::path::PathBuf, String> {
    let current = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(pick_app_exe(current, std::env::var_os("APPIMAGE"), |p| p.is_file()))
}

/// O app consegue se atualizar sozinho? macOS e Windows, sim. No Linux só como AppImage: o `.deb`/`.rpm`
/// pertence ao gerenciador de pacotes (o updater não pode trocar `/usr/bin/beltran`).
pub(crate) fn self_update_supported(os: &str, appimage: bool) -> bool {
    os != "linux" || appimage
}

#[tauri::command]
pub fn can_self_update() -> bool {
    self_update_supported(std::env::consts::OS, std::env::var_os("APPIMAGE").is_some())
}

/// Comando que registra o servidor MCP do belt.ran (`beltran mcp`) no Claude
/// Code, com o caminho REAL deste executável — instalado ou de dev. Mostrado no
/// formulário de conexão quando «Acesso para agentes» está ligado.
#[tauri::command]
pub fn agent_mcp_command() -> Result<String, String> {
    let exe = app_exe()?;
    Ok(mcp_add_command(&exe.to_string_lossy(), cfg!(windows)))
}

/// O que os agentes estão rodando agora (painel «Agente rodando»).
#[tauri::command]
pub async fn agent_live() -> Vec<crate::agent::live::Running> {
    let Some(dir) = crate::agent::live::dir() else { return Vec::new() };
    tokio::task::spawn_blocking(move || crate::agent::live::list(&dir))
        .await
        .unwrap_or_default()
}

/// Cancela (no servidor) uma query que o agente está rodando.
#[tauri::command]
pub async fn agent_live_cancel(id: String) -> Result<(), String> {
    let dir = crate::agent::live::dir().ok_or("agent folder unavailable")?;
    tokio::task::spawn_blocking(move || crate::agent::live::request_cancel(&dir, &id))
        .await
        .map_err(|e| e.to_string())?
}

/// Escritas de agentes esperando aprovação humana (fila em arquivo do
/// `beltran mcp`), mais antiga primeiro.
#[tauri::command]
pub async fn agent_approvals_pending() -> Vec<crate::agent::approval::Request> {
    let Some(dir) = crate::agent::approval::dir() else { return Vec::new() };
    tokio::task::spawn_blocking(move || crate::agent::approval::pending(&dir))
        .await
        .unwrap_or_default()
}

/// Aprova/recusa uma escrita do agente. Falha se o pedido já expirou.
#[tauri::command]
pub async fn agent_approval_decide(id: String, approve: bool) -> Result<(), String> {
    let dir = crate::agent::approval::dir().ok_or("approval queue unavailable")?;
    tokio::task::spawn_blocking(move || crate::agent::approval::decide(&dir, &id, approve))
        .await
        .map_err(|e| e.to_string())?
}

/// Clientes MCP (Claude Code, Claude Desktop, Cursor, Codex) e se o belt.ran
/// está registrado em cada um — o «Conectar agentes» em um clique.
#[tauri::command]
pub async fn agent_clients() -> Result<Vec<crate::mcpclients::ClientStatus>, String> {
    let exe = app_exe()?.to_string_lossy().into_owned();
    let bases = crate::mcpclients::Bases::system().ok_or("home directory not found")?;
    tokio::task::spawn_blocking(move || {
        crate::mcpclients::ALL.iter().map(|k| crate::mcpclients::status(&bases, *k, &exe)).collect()
    })
    .await
    .map_err(|e| e.to_string())
}

/// Registra o `beltran mcp` (este executável) no cliente escolhido.
#[tauri::command]
pub async fn agent_client_connect(kind: crate::mcpclients::ClientKind) -> Result<crate::mcpclients::ClientStatus, String> {
    let exe = app_exe()?.to_string_lossy().into_owned();
    let bases = crate::mcpclients::Bases::system().ok_or("home directory not found")?;
    tokio::task::spawn_blocking(move || crate::mcpclients::connect(&bases, kind, &exe))
        .await
        .map_err(|e| e.to_string())?
}

/// Tira o belt.ran do cliente escolhido.
#[tauri::command]
pub async fn agent_client_disconnect(kind: crate::mcpclients::ClientKind) -> Result<crate::mcpclients::ClientStatus, String> {
    let exe = app_exe()?.to_string_lossy().into_owned();
    let bases = crate::mcpclients::Bases::system().ok_or("home directory not found")?;
    tokio::task::spawn_blocking(move || crate::mcpclients::disconnect(&bases, kind, &exe))
        .await
        .map_err(|e| e.to_string())?
}

/// Log de auditoria do servidor MCP (`agent-audit.jsonl`), mais recente
/// primeiro. Alimenta a aba «Atividade dos agentes». Async: lê disco fora da
/// thread da janela.
#[tauri::command]
pub async fn agent_audit(limit: Option<usize>) -> Vec<crate::agent::audit::Entry> {
    let Some(path) = crate::agent::audit::log_path() else { return Vec::new() };
    let limit = limit.unwrap_or(1_000).clamp(1, 10_000);
    tokio::task::spawn_blocking(move || crate::agent::audit::read_recent(&path, limit))
        .await
        .unwrap_or_default()
}

/// Monta o `claude mcp add`, citando o caminho quando precisa (espaços etc.).
pub(crate) fn mcp_add_command(exe: &str, windows: bool) -> String {
    let needs_quotes = exe.chars().any(|c| c.is_whitespace() || "'\"$&()".contains(c));
    let path = if !needs_quotes {
        exe.to_string()
    } else if windows {
        format!("\"{exe}\"")
    } else {
        format!("'{}'", exe.replace('\'', r"'\''"))
    };
    format!("claude mcp add --scope user beltran -- {path} mcp")
}

#[cfg(test)]
mod agent_command_tests {
    use super::{mcp_add_command, pick_app_exe, self_update_supported};
    use std::path::{Path, PathBuf};

    #[test]
    fn appimage_usa_o_arquivo_e_nao_o_ponto_de_montagem() {
        let mnt = PathBuf::from("/tmp/.mount_beltraXYZ/usr/bin/beltran");
        let img = "/home/ana/Apps/belt.ran_0.27.0_amd64.AppImage";
        // com $APPIMAGE apontando para um arquivo que existe: vale ele
        let r = pick_app_exe(mnt.clone(), Some(img.into()), |p| p == Path::new(img));
        assert_eq!(r, PathBuf::from(img));
        // $APPIMAGE ausente, vazio ou apontando para algo que não existe: cai no executável atual
        assert_eq!(pick_app_exe(mnt.clone(), None, |_| true), mnt);
        assert_eq!(pick_app_exe(mnt.clone(), Some("".into()), |_| true), mnt);
        assert_eq!(pick_app_exe(mnt.clone(), Some(img.into()), |_| false), mnt);
    }

    #[test]
    fn auto_update_so_no_appimage_dentro_do_linux() {
        assert!(self_update_supported("macos", false));
        assert!(self_update_supported("windows", false));
        assert!(!self_update_supported("linux", false), ".deb/.rpm: quem atualiza é o gerenciador de pacotes");
        assert!(self_update_supported("linux", true), "AppImage se atualiza sozinho");
    }

    #[test]
    fn cita_o_caminho_so_quando_precisa() {
        assert_eq!(
            mcp_add_command("/Applications/belt.ran.app/Contents/MacOS/beltran", false),
            "claude mcp add --scope user beltran -- /Applications/belt.ran.app/Contents/MacOS/beltran mcp"
        );
        assert_eq!(
            mcp_add_command("/Users/Ana Lima/beltran", false),
            "claude mcp add --scope user beltran -- '/Users/Ana Lima/beltran' mcp"
        );
        assert_eq!(
            mcp_add_command(r"C:\Program Files\belt.ran\beltran.exe", true),
            r#"claude mcp add --scope user beltran -- "C:\Program Files\belt.ran\beltran.exe" mcp"#
        );
    }
}

/// "macos" | "windows" | "linux" | "freebsd" | … — usado para exibir os atalhos
/// com o modificador certo (⌘ no mac, Ctrl no resto).
#[tauri::command]
pub fn os_platform() -> &'static str {
    std::env::consts::OS
}

#[tauri::command]
pub async fn test_connection(profile: ConnectionProfile) -> Result<TestResult, String> {
    let start = std::time::Instant::now();
    let mut session = driver::connect(&profile).await.map_err(|e| e.to_string())?;
    session.ping().await.map_err(|e| e.to_string())?;
    let server_version = match version_query(&profile.driver) {
        Some(sql) => session
            .execute(sql, 1)
            .await
            .ok()
            .and_then(|o| o.result_sets.into_iter().next())
            .and_then(|rs| rs.rows.into_iter().next())
            .and_then(|row| row.into_iter().next())
            .and_then(|v| v.as_str().map(|s| s.to_string())),
        None => None,
    };
    Ok(TestResult {
        server_version,
        elapsed_ms: start.elapsed().as_millis() as u64,
    })
}

#[tauri::command]
pub async fn create_session(
    manager: State<'_, SessionManager>,
    profile: ConnectionProfile,
) -> Result<String, String> {
    manager
        .create_session(profile)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn close_session(
    manager: State<'_, SessionManager>,
    session_id: String,
) -> Result<(), String> {
    manager.close_session(&session_id);
    Ok(())
}

#[tauri::command]
pub async fn execute(
    manager: State<'_, SessionManager>,
    session_id: String,
    sql: String,
    max_rows: Option<usize>,
) -> Result<QueryOutcome, String> {
    manager
        .execute(&session_id, sql, max_rows.unwrap_or(10_000))
        .await
        .map_err(|e| e.to_string())
}

/// Origem (schema.tabela.coluna) de cada coluna que o SELECT devolveria, sem executá-lo: é o que
/// o modo edição do grid usa para gerar o UPDATE na tabela certa quando o SELECT tem JOIN.
/// `null` = o engine não informa (o front usa o fallback por parse do SQL).
#[tauri::command]
pub async fn describe_columns(
    manager: State<'_, SessionManager>,
    session_id: String,
    sql: String,
) -> Result<Option<Vec<Option<crate::engine::types::ColumnOrigin>>>, String> {
    manager.describe_columns(&session_id, sql).await.map_err(|e| e.to_string())
}

/// Consulta pedida pelo ASSISTENTE DE IA (tool `run_query` do `ai.ts`). Diferente do `execute` comum: passa
/// pela guarda estrita dos agentes (`agent::strict::ai_check`) e o resultado volta com a máscara automática,
/// porque segue para o provedor do modelo.
#[tauri::command]
pub async fn ai_run_query(
    manager: State<'_, SessionManager>,
    session_id: String,
    driver: crate::engine::types::DriverKind,
    sql: String,
    max_rows: Option<usize>,
) -> Result<QueryOutcome, String> {
    crate::agent::strict::ai_check(driver, &sql)?;
    let mut out = manager
        .execute(&session_id, sql, max_rows.unwrap_or(200))
        .await
        .map_err(|e| e.to_string())?;
    crate::agent::mask::mask_outcome(&mut out, &crate::agent::mask::MaskRules { auto: true, columns: Vec::new() });
    // O assistente não tem canal de aviso: texto escondido sai, célula enorme é cortada e o que parece
    // instrução para uma IA é trocado (mesma higiene dos Gates, `agent::inject`).
    crate::agent::inject::harden_outcome(&mut out, crate::agent::inject::InjectionMode::Redact, crate::agent::inject::DEFAULT_MAX_CELL_CHARS);
    Ok(out)
}

/// Grava o conteúdo exportado (CSV/JSON/backup SQL) no caminho escolhido
/// pelo usuário via diálogo de salvar.
#[tauri::command]
pub async fn save_text_file(path: String, content: String) -> Result<(), String> {
    tokio::fs::write(&path, content)
        .await
        .map_err(|e| e.to_string())
}

/// Lê um arquivo SQL escolhido pelo usuário via diálogo de abrir
/// (restore de backup / abrir script).
#[tauri::command]
pub async fn read_text_file(path: String) -> Result<String, String> {
    tokio::fs::read_to_string(&path)
        .await
        .map_err(|e| e.to_string())
}

/// Cria um diretório (e os pais). Biblioteca em pasta: raiz e subpastas.
#[tauri::command]
pub async fn create_dir(path: String) -> Result<(), String> {
    tokio::fs::create_dir_all(&path).await.map_err(|e| e.to_string())
}

/// Renomeia/move um arquivo ou diretório (renomear item, mover entre pastas).
/// Recusa sobrescrever um destino que já existe.
#[tauri::command]
pub async fn rename_path(from: String, to: String) -> Result<(), String> {
    if tokio::fs::try_exists(&to).await.unwrap_or(false) {
        return Err(format!("destino já existe: {to}"));
    }
    if let Some(parent) = std::path::Path::new(&to).parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|e| e.to_string())?;
    }
    tokio::fs::rename(&from, &to).await.map_err(|e| e.to_string())
}

/// Manda um arquivo/diretório para a Lixeira do sistema (recuperável). Se
/// falhar, nada é apagado.
#[tauri::command]
pub async fn move_to_trash(path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || trash_path(&path))
        .await
        .map_err(|e| e.to_string())?
}

fn trash_path(path: &str) -> Result<(), String> {
    if !std::path::Path::new(path).exists() {
        return Err(format!("não existe: {path}"));
    }
    trash::delete(path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod library_fs_tests {
    use super::*;

    #[test]
    fn move_to_trash_caminho_inexistente_falha_sem_apagar() {
        let dir = std::env::temp_dir().join(format!("beltran-trash-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let keep = dir.join("fica.md");
        std::fs::write(&keep, "x").unwrap();
        let err = trash_path(dir.join("nao-existe.md").to_str().unwrap()).unwrap_err();
        assert!(err.starts_with("não existe:"), "{err}");
        assert!(keep.exists(), "nenhum outro arquivo é tocado");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn rename_path_recusa_sobrescrever() {
        let dir = std::env::temp_dir().join(format!("beltran-ren-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.md");
        let b = dir.join("b.md");
        std::fs::write(&a, "A").unwrap();
        std::fs::write(&b, "B").unwrap();
        let r = rename_path(a.to_string_lossy().into(), b.to_string_lossy().into()).await;
        assert!(r.is_err());
        assert_eq!(std::fs::read_to_string(&b).unwrap(), "B");
        let c = dir.join("sub").join("c.md");
        rename_path(a.to_string_lossy().into(), c.to_string_lossy().into()).await.unwrap();
        assert!(!a.exists() && c.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[derive(Serialize)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

/// Lista o conteúdo de um diretório (pastas + arquivos), ordenado
/// pastas-primeiro. Usado pelo explorador de arquivos de scripts.
#[tauri::command]
pub async fn list_dir(path: String) -> Result<Vec<DirEntry>, String> {
    let mut rd = tokio::fs::read_dir(&path).await.map_err(|e| e.to_string())?;
    let mut entries: Vec<DirEntry> = Vec::new();
    while let Some(entry) = rd.next_entry().await.map_err(|e| e.to_string())? {
        let name = entry.file_name().to_string_lossy().into_owned();
        // pula ocultos
        if name.starts_with('.') {
            continue;
        }
        let is_dir = entry
            .file_type()
            .await
            .map(|t| t.is_dir())
            .unwrap_or(false);
        entries.push(DirEntry {
            name,
            path: entry.path().to_string_lossy().into_owned(),
            is_dir,
        });
    }
    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    Ok(entries)
}

/// Lê um arquivo binário como base64 — usado para importar .xlsx.
#[tauri::command]
pub async fn read_file_base64(path: String) -> Result<String, String> {
    use base64::Engine;
    let bytes = tokio::fs::read(&path).await.map_err(|e| e.to_string())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Grava conteúdo binário (base64) — usado para exportar .xlsx.
#[tauri::command]
pub async fn save_base64_file(path: String, base64: String) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64.as_bytes())
        .map_err(|e| e.to_string())?;
    tokio::fs::write(&path, bytes)
        .await
        .map_err(|e| e.to_string())
}

/* Store durável em disco (diretório de config do app) — sobrevive a reinstalar
 * o programa, diferente do localStorage do webview. Usado para as CONEXÕES, que
 * não podem se perder. Caminho: ~/Library/Application Support/com.beltran.app/. */

fn app_store_path(app: &tauri::AppHandle, name: &str) -> Result<std::path::PathBuf, String> {
    // só nomes simples de arquivo (sem travessia de diretório)
    if name.is_empty() || name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err("invalid store name".into());
    }
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join(name))
}

/// Lê um arquivo do store durável. Ausente → string vazia (não é erro).
#[tauri::command]
pub fn read_app_store(app: tauri::AppHandle, name: String) -> Result<String, String> {
    let path = app_store_path(&app, &name)?;
    match std::fs::read_to_string(&path) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e.to_string()),
    }
}

/// Grava um arquivo no store durável (cria o diretório se preciso).
#[tauri::command]
pub fn write_app_store(app: tauri::AppHandle, name: String, content: String) -> Result<(), String> {
    let path = app_store_path(&app, &name)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, &content).map_err(|e| e.to_string())?;
    // Os Gates definem o que o agente pode fazer: o app sela o arquivo (agent/seal.rs) para o
    // `beltran mcp` perceber alteração feita por fora.
    if name == "gates.json" {
        crate::agent::seal::seal_gates(path.parent().ok_or("invalid store path")?, &content)?;
    }
    Ok(())
}

/// Estado do selo do `gates.json`: `legacy` (o app ainda não selou), `valid` ou `tampered`
/// (mexeram no arquivo fora do belt.ran; os agentes ficam bloqueados até o usuário confirmar).
#[tauri::command]
pub fn gates_integrity(app: tauri::AppHandle) -> Result<String, String> {
    use crate::agent::seal::{gates_status, Seal};
    let path = app_store_path(&app, "gates.json")?;
    let raw = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok("valid".into()),
        Err(e) => return Err(e.to_string()),
    };
    Ok(match gates_status(path.parent().ok_or("invalid store path")?, &raw)? {
        Seal::Legacy => "legacy",
        Seal::Valid => "valid",
        Seal::Tampered => "tampered",
    }
    .into())
}

/// O usuário revisou o `gates.json` atual e confia nele (ou é a adoção do selo): sela o conteúdo.
#[tauri::command]
pub fn gates_trust(app: tauri::AppHandle) -> Result<(), String> {
    let path = app_store_path(&app, "gates.json")?;
    let raw = std::fs::read_to_string(&path).unwrap_or_default();
    crate::agent::seal::seal_gates(path.parent().ok_or("invalid store path")?, &raw)
}

/// Busca no registro oficial de servidores MCP (registry.modelcontextprotocol.io).
/// Vai pelo backend para evitar CORS no webview. Retorna o array `servers` cru;
/// o frontend extrai command/args (stdio) ou url (http) de cada um.
#[tauri::command]
pub async fn mcp_registry_search(query: Option<String>) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::new();
    let mut req = client
        .get("https://registry.modelcontextprotocol.io/v0/servers")
        .header("User-Agent", "belt.ran")
        .query(&[("limit", "60")]);
    if let Some(q) = query.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        req = req.query(&[("search", q)]);
    }
    let resp = req.send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("registro MCP respondeu {}", resp.status()));
    }
    let body = resp.text().await.map_err(|e| e.to_string())?;
    let json: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    Ok(json.get("servers").cloned().unwrap_or(serde_json::Value::Array(vec![])))
}

/// Base da API REST do Patroni (sem `/cluster` nem `/` no fim). Só http(s).
fn patroni_base(base: &str) -> Result<String, String> {
    let base = base.trim().trim_end_matches('/');
    if !(base.starts_with("http://") || base.starts_with("https://")) {
        return Err("o endereço do Patroni precisa começar com http:// ou https://".into());
    }
    Ok(base.strip_suffix("/cluster").unwrap_or(base).to_string())
}

/// URL do `GET /cluster` do Patroni a partir da base configurada no perfil.
/// Só http(s); aceita a base com ou sem `/` final e com ou sem `/cluster`.
pub(crate) fn patroni_cluster_url(base: &str) -> Result<String, String> {
    Ok(format!("{}/cluster", patroni_base(base)?))
}

/// Separa usuário/senha embutidos na URL (`http://user:senha@pg1:8008`) para o Basic Auth
/// da API do Patroni (`restapi.authentication`). Devolve a URL sem as credenciais.
fn patroni_split_auth(url: &str) -> Result<(String, Option<(String, String)>), String> {
    let mut u = reqwest::Url::parse(url).map_err(|e| format!("endereço do Patroni inválido: {e}"))?;
    if u.username().is_empty() {
        return Ok((url.to_string(), None));
    }
    let auth = (percent_decode(u.username()), percent_decode(u.password().unwrap_or("")));
    let _ = u.set_username("");
    let _ = u.set_password(None);
    Ok((u.to_string(), Some(auth)))
}

/// Decodifica `%XX` (usuário/senha na URL); bytes inválidos ficam como estão.
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 3 <= b.len() {
            if let Some(v) = s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn patroni_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())
}

fn require_dba(app: &tauri::AppHandle) -> Result<(), String> {
    if crate::license::has_feature(app, "dba") {
        Ok(())
    } else {
        Err("recurso do modo DBA: ative uma licença em Configurações".into())
    }
}

/// Topologia Patroni (modo DBA, recurso licenciado): `GET <url>/cluster` pelo backend
/// (sem CORS no webview). Só leitura.
#[tauri::command]
pub async fn patroni_cluster(app: tauri::AppHandle, url: String) -> Result<serde_json::Value, String> {
    require_dba(&app)?;
    let (url, auth) = patroni_split_auth(&patroni_cluster_url(&url)?)?;
    let mut req = patroni_client()?.get(&url).header("User-Agent", "belt.ran");
    if let Some((user, pass)) = auth {
        req = req.basic_auth(user, Some(pass));
    }
    let resp = req.send().await.map_err(|e| format!("Patroni inacessível ({url}): {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Patroni respondeu {} em {url}", resp.status()));
    }
    let body = resp.text().await.map_err(|e| e.to_string())?;
    serde_json::from_str(&body).map_err(|e| format!("resposta do Patroni não é JSON: {e}"))
}

/// Configuração dinâmica do Patroni (`GET /config`): modo síncrono, pg_hba etc.
#[tauri::command]
pub async fn patroni_config(app: tauri::AppHandle, url: String) -> Result<serde_json::Value, String> {
    require_dba(&app)?;
    patroni_get(&url, "/config").await
}

/// Estado do próprio nó na API do Patroni dele (`GET /patroni`): nome, papel, restart pendente.
#[tauri::command]
pub async fn patroni_member(app: tauri::AppHandle, url: String) -> Result<serde_json::Value, String> {
    require_dba(&app)?;
    patroni_get(&url, "/patroni").await
}

async fn patroni_get(url: &str, path: &str) -> Result<serde_json::Value, String> {
    let (url, auth) = patroni_split_auth(&format!("{}{path}", patroni_base(url)?))?;
    let mut req = patroni_client()?.get(&url).header("User-Agent", "belt.ran");
    if let Some((user, pass)) = auth {
        req = req.basic_auth(user, Some(pass));
    }
    let resp = req.send().await.map_err(|e| format!("Patroni inacessível ({url}): {e}"))?;
    let status = resp.status();
    let body = resp.text().await.map_err(|e| e.to_string())?;
    // O /patroni responde 503 com o estado no corpo quando o PostgreSQL do nó está parado
    // (no meio de um restart): o estado interessa do mesmo jeito.
    if !status.is_success() && !(path == "/patroni" && status.as_u16() == 503) {
        return Err(format!("Patroni respondeu {status} em {url}"));
    }
    serde_json::from_str(&body).map_err(|e| format!("resposta do Patroni não é JSON: {e}"))
}

/// Requisição de uma ação guiada no Patroni: método, caminho e corpo. Só as ações
/// que o app oferece (com confirmação na tela) — nada de endpoint arbitrário.
pub(crate) fn patroni_action_request(
    action: &str,
    leader: Option<&str>,
    candidate: Option<&str>,
    lines: Option<&[String]>,
    params: Option<&serde_json::Value>,
) -> Result<(reqwest::Method, &'static str, serde_json::Value), String> {
    match action {
        "switchover" => {
            let leader = leader.filter(|s| !s.is_empty()).ok_or("switchover precisa do líder atual")?;
            let candidate = candidate.filter(|s| !s.is_empty()).ok_or("switchover precisa do candidato")?;
            Ok((
                reqwest::Method::POST,
                "/switchover",
                serde_json::json!({ "leader": leader, "candidate": candidate }),
            ))
        }
        "pause" => Ok((reqwest::Method::PATCH, "/config", serde_json::json!({ "pause": true }))),
        "resume" => Ok((reqwest::Method::PATCH, "/config", serde_json::json!({ "pause": false }))),
        // Só reinicia se o Patroni marcou restart pendente neste nó (parâmetro que exige restart).
        "restart" => Ok((reqwest::Method::POST, "/restart", serde_json::json!({ "restart_pending": true }))),
        // Refaz a réplica do zero (apaga o data dir e copia do líder). Vai para a API do próprio
        // membro, e o Patroni recusa no líder. `force`: vale mesmo com o PostgreSQL em loop de restart.
        "reinitialize" => Ok((reqwest::Method::POST, "/reinitialize", serde_json::json!({ "force": true }))),
        "set_params" => {
            let params = params.ok_or("parâmetros ausentes")?;
            let obj = params.as_object().filter(|o| !o.is_empty()).ok_or("parâmetros vazios")?;
            // Nome de GUC: letras, dígitos, _ e . (extensões); valor: texto, número, bool ou null (remove).
            for (k, v) in obj {
                if k.is_empty() || !k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.') {
                    return Err(format!("nome de parâmetro inválido: {k}"));
                }
                if !(v.is_null() || v.is_string() || v.is_number() || v.is_boolean()) {
                    return Err(format!("valor inválido para {k}"));
                }
            }
            Ok((
                reqwest::Method::PATCH,
                "/config",
                serde_json::json!({ "postgresql": { "parameters": params } }),
            ))
        }
        "sync_on" => Ok((reqwest::Method::PATCH, "/config", serde_json::json!({ "synchronous_mode": true }))),
        "sync_off" => Ok((reqwest::Method::PATCH, "/config", serde_json::json!({ "synchronous_mode": false }))),
        "set_hba" => {
            let lines = patroni_hba_lines(lines.ok_or("pg_hba sem linhas")?)?;
            Ok((
                reqwest::Method::PATCH,
                "/config",
                serde_json::json!({ "postgresql": { "pg_hba": lines } }),
            ))
        }
        other => Err(format!("ação do Patroni desconhecida: {other}")),
    }
}

/// Linhas do pg_hba que vão para a configuração dinâmica do Patroni (ele reescreve o arquivo
/// em todos os nós). Uma linha por item: nada de quebra de linha embutida nem lista vazia,
/// que deixaria o servidor sem nenhuma regra de acesso.
fn patroni_hba_lines(lines: &[String]) -> Result<Vec<String>, String> {
    let out: Vec<String> = lines.iter().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
    if !out.iter().any(|l| !l.starts_with('#')) {
        return Err("o pg_hba precisa de pelo menos uma regra".into());
    }
    if out.len() > 1000 {
        return Err("pg_hba com linhas demais (máximo 1000)".into());
    }
    if let Some(l) = out.iter().find(|l| l.len() > 1000 || l.chars().any(|c| c.is_control() && c != '\t')) {
        return Err(format!("linha inválida no pg_hba: {}", l.chars().take(80).collect::<String>()));
    }
    Ok(out)
}

/// Ação guiada no Patroni (modo DBA, licenciado): switchover ou pausa/retomada do
/// failover automático. Devolve o texto da resposta do Patroni.
#[tauri::command]
pub async fn patroni_action(
    app: tauri::AppHandle,
    url: String,
    action: String,
    leader: Option<String>,
    candidate: Option<String>,
    lines: Option<Vec<String>>,
    params: Option<serde_json::Value>,
) -> Result<String, String> {
    require_dba(&app)?;
    let (method, path, body) = patroni_action_request(&action, leader.as_deref(), candidate.as_deref(), lines.as_deref(), params.as_ref())?;
    let (url, auth) = patroni_split_auth(&format!("{}{path}", patroni_base(&url)?))?;
    let mut req = patroni_client()?
        .request(method, &url)
        .header("User-Agent", "belt.ran")
        .header("Content-Type", "application/json")
        .body(body.to_string());
    if let Some((user, pass)) = auth {
        req = req.basic_auth(user, Some(pass));
    }
    // O switchover espera o novo líder assumir: dá mais tempo que a leitura.
    let resp = req
        .timeout(std::time::Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| format!("Patroni inacessível ({url}): {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Patroni respondeu {status}: {}", text.trim()));
    }
    // O PATCH /config devolve a configuração inteira: não interessa na tela.
    Ok(if path == "/config" { String::new() } else { text.trim().to_string() })
}

#[tauri::command]
pub async fn cancel(
    manager: State<'_, SessionManager>,
    session_id: String,
) -> Result<(), String> {
    manager.cancel(&session_id).await.map_err(|e| e.to_string())
}

/// Cria (se preciso) o banco de demonstração em arquivo, na pasta de config do app, e devolve o
/// caminho. É a mesma pasta que o `beltran mcp` lê, então o agente enxerga os mesmos dados.
#[tauri::command(async)]
pub fn ensure_demo_database() -> Result<String, String> {
    crate::demo::ensure().map(|p| p.to_string_lossy().into_owned())
}

/* Senhas ficam no Keychain do macOS, nunca em disco/localStorage.
 * O serviço é fixo ("Beltran") e a conta é o id do perfil de conexão. */

const KEYCHAIN_SERVICE: &str = "Beltran";

/* `(async)`: comando síncrono roda na thread principal do Tauri e o Keychain pode
 * demorar (ou abrir prompt) — travando a interface. Assim roda em outra thread. */

#[tauri::command(async)]
pub fn keychain_set(profile_id: String, password: String) -> Result<(), String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, &profile_id)
        .and_then(|e| e.set_password(&password))
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn keychain_get(profile_id: String) -> Result<String, String> {
    match keyring::Entry::new(KEYCHAIN_SERVICE, &profile_id).and_then(|e| e.get_password()) {
        Ok(pw) => Ok(pw),
        // Sem entrada = perfil sem senha salva → "" (não é falha; não re-pergunta).
        Err(keyring::Error::NoEntry) => Ok(String::new()),
        // Falha real (ex.: usuário NEGOU o acesso ao Keychain) → erro, para o
        // front NÃO cachear e re-perguntar na próxima tentativa.
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command(async)]
pub fn keychain_delete(profile_id: String) -> Result<(), String> {
    match keyring::Entry::new(KEYCHAIN_SERVICE, &profile_id).and_then(|e| e.delete_credential()) {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[derive(Serialize)]
pub struct StreamStartPayload {
    pub stream_id: String,
}

#[tauri::command]
pub async fn stream_start(
    streams: State<'_, StreamManager>,
    profile: ConnectionProfile,
    sql: String,
    page_size: Option<usize>,
) -> Result<StreamStartPayload, String> {
    let started = streams
        .start(profile, sql, page_size.unwrap_or(5_000))
        .await
        .map_err(|e| e.to_string())?;
    Ok(StreamStartPayload {
        stream_id: started.stream_id,
    })
}

#[tauri::command]
pub async fn stream_next(
    streams: State<'_, StreamManager>,
    stream_id: String,
) -> Result<StreamPage, String> {
    streams.next(&stream_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn stream_stop(
    streams: State<'_, StreamManager>,
    stream_id: String,
) -> Result<(), String> {
    streams.stop(&stream_id).await;
    Ok(())
}

#[cfg(test)]
mod patroni_tests {
    use super::{patroni_action_request, patroni_cluster_url, patroni_split_auth};

    #[test]
    fn monta_url_do_cluster() {
        assert_eq!(patroni_cluster_url("http://pg1:8008").unwrap(), "http://pg1:8008/cluster");
        assert_eq!(patroni_cluster_url(" https://pg1:8008/ ").unwrap(), "https://pg1:8008/cluster");
        assert_eq!(patroni_cluster_url("http://pg1:8008/cluster").unwrap(), "http://pg1:8008/cluster");
        assert!(patroni_cluster_url("pg1:8008").is_err());
        assert!(patroni_cluster_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn credenciais_na_url_viram_basic_auth() {
        let (url, auth) = patroni_split_auth("http://admin:s%40nha@pg1:8008/cluster").unwrap();
        assert_eq!(url, "http://pg1:8008/cluster");
        assert_eq!(auth, Some(("admin".to_string(), "s@nha".to_string())));
        let (url, auth) = patroni_split_auth("http://pg1:8008/cluster").unwrap();
        assert_eq!(url, "http://pg1:8008/cluster");
        assert_eq!(auth, None);
    }

    #[test]
    fn so_as_acoes_conhecidas() {
        let (m, path, body) = patroni_action_request("switchover", Some("pg1"), Some("pg2"), None, None).unwrap();
        assert_eq!((m, path), (reqwest::Method::POST, "/switchover"));
        assert_eq!(body, serde_json::json!({ "leader": "pg1", "candidate": "pg2" }));
        assert!(patroni_action_request("switchover", Some("pg1"), None, None, None).is_err());
        let (m, path, body) = patroni_action_request("pause", None, None, None, None).unwrap();
        assert_eq!((m, path, body), (reqwest::Method::PATCH, "/config", serde_json::json!({ "pause": true })));
        let (m, path, body) = patroni_action_request("restart", None, None, None, None).unwrap();
        assert_eq!((m, path, body), (reqwest::Method::POST, "/restart", serde_json::json!({ "restart_pending": true })));
        let p = serde_json::json!({ "work_mem": "8MB", "max_connections": 200, "old_param": null });
        let (_, _, body) = patroni_action_request("set_params", None, None, None, Some(&p)).unwrap();
        assert_eq!(body, serde_json::json!({ "postgresql": { "parameters": p } }));
        assert!(patroni_action_request("set_params", None, None, None, Some(&serde_json::json!({ "a;b": 1 }))).is_err());
        assert!(patroni_action_request("set_params", None, None, None, Some(&serde_json::json!({ "x": { "y": 1 } }))).is_err());
        assert!(patroni_action_request("set_params", None, None, None, Some(&serde_json::json!({}))).is_err());
        let (m, path, body) = patroni_action_request("reinitialize", None, None, None, None).unwrap();
        assert_eq!((m, path, body), (reqwest::Method::POST, "/reinitialize", serde_json::json!({ "force": true })));
        assert!(patroni_action_request("reinit", None, None, None, None).is_err());
        let (_, _, body) = patroni_action_request("sync_off", None, None, None, None).unwrap();
        assert_eq!(body, serde_json::json!({ "synchronous_mode": false }));
    }

    #[test]
    fn pg_hba_validado() {
        let l = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let (m, path, body) =
            patroni_action_request("set_hba", None, None, Some(&l(&["# acesso", " local all all peer ", "", "host all all 10.0.0.0/8 scram-sha-256"])), None)
                .unwrap();
        assert_eq!((m, path), (reqwest::Method::PATCH, "/config"));
        assert_eq!(
            body,
            serde_json::json!({ "postgresql": { "pg_hba": ["# acesso", "local all all peer", "host all all 10.0.0.0/8 scram-sha-256"] } })
        );
        // sem linhas, só comentários ou com quebra de linha embutida: recusado
        assert!(patroni_action_request("set_hba", None, None, None, None).is_err());
        assert!(patroni_action_request("set_hba", None, None, Some(&l(&["# nada", ""])), None).is_err());
        assert!(patroni_action_request("set_hba", None, None, Some(&l(&["local all all trust\nhost all all 0.0.0.0/0 trust"])), None).is_err());
    }
}
