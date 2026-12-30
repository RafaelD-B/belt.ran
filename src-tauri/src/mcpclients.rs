//! «Conectar agentes» em um clique: registra o `beltran mcp` (este executável)
//! nos clientes MCP — Claude Code, Claude Desktop, Cursor e Codex.
//!
//! - Cursor e Claude Desktop: JSON `{ "mcpServers": { "beltran": … } }`, mesclado
//!   preservando o resto do arquivo (e a ordem das chaves).
//! - Codex: TOML `[mcp_servers.beltran]`, editado como texto — só o bloco do
//!   belt.ran muda; comentários e o resto do arquivo ficam como estão.
//! - Claude Code: pelo próprio CLI (`claude mcp add`), porque o `~/.claude.json`
//!   é reescrito o tempo todo pelo Claude Code aberto; editar por fora correria.
//!
//! Antes da primeira alteração de um arquivo, guarda `<arquivo>.beltran.bak`.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{json, Value};

const SERVER: &str = "beltran";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ClientKind {
    ClaudeCode,
    ClaudeDesktop,
    Cursor,
    Codex,
}

pub const ALL: [ClientKind; 4] = [ClientKind::ClaudeCode, ClientKind::ClaudeDesktop, ClientKind::Cursor, ClientKind::Codex];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum State {
    /// O cliente não parece instalado nesta máquina.
    NotInstalled,
    /// Instalado, sem o belt.ran.
    NotConnected,
    /// Conectado a ESTE executável.
    Connected,
    /// Tem uma entrada `beltran`, mas aponta para outro executável (ex.: build antigo).
    Outdated,
}

#[derive(Debug, Clone, Serialize)]
pub struct ClientStatus {
    pub kind: ClientKind,
    pub state: State,
    /// Arquivo de configuração que o belt.ran edita/lê.
    pub config_path: Option<String>,
}

// ------------------------------------------------------------ JSON (Cursor, Desktop) --

/// Grava/atualiza `mcpServers.beltran` mantendo o resto do documento.
pub fn json_upsert(raw: &str, exe: &str) -> Result<String, String> {
    let mut doc: Value = if raw.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(raw).map_err(|e| format!("invalid JSON config: {e}"))?
    };
    let obj = doc.as_object_mut().ok_or("config is not a JSON object")?;
    let servers = obj.entry("mcpServers").or_insert_with(|| json!({}));
    let servers = servers.as_object_mut().ok_or("`mcpServers` is not an object")?;
    servers.insert(SERVER.into(), json!({ "command": exe, "args": ["mcp"] }));
    Ok(serde_json::to_string_pretty(&doc).unwrap() + "\n")
}

pub fn json_remove(raw: &str) -> Result<String, String> {
    if raw.trim().is_empty() {
        return Ok(String::new());
    }
    let mut doc: Value = serde_json::from_str(raw).map_err(|e| format!("invalid JSON config: {e}"))?;
    if let Some(servers) = doc.get_mut("mcpServers").and_then(Value::as_object_mut) {
        servers.remove(SERVER);
    }
    Ok(serde_json::to_string_pretty(&doc).unwrap() + "\n")
}

/// O comando registrado para o belt.ran num JSON de config (se houver).
pub fn json_command(raw: &str) -> Option<String> {
    let doc: Value = serde_json::from_str(raw).ok()?;
    doc.get("mcpServers")?.get(SERVER)?.get("command")?.as_str().map(str::to_string)
}

// ------------------------------------------------------------------ TOML (Codex) --

fn toml_string(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// É cabeçalho da nossa tabela (`[mcp_servers.beltran]` ou uma subtabela dela)?
fn is_our_header(line: &str) -> bool {
    let t = line.trim();
    let name = format!("mcp_servers.{SERVER}");
    t == format!("[{name}]") || t.starts_with(&format!("[{name}."))
}

/// Remove o(s) bloco(s) `[mcp_servers.beltran]` (e subtabelas) do texto.
fn toml_strip(raw: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    let mut skipping = false;
    for line in raw.lines() {
        let t = line.trim_start();
        if t.starts_with('[') {
            skipping = is_our_header(line);
        }
        if !skipping {
            out.push(line);
        }
    }
    while out.last().is_some_and(|l| l.trim().is_empty()) {
        out.pop();
    }
    let mut s = out.join("\n");
    if !s.is_empty() {
        s.push('\n');
    }
    s
}

pub fn toml_upsert(raw: &str, exe: &str) -> String {
    let mut s = toml_strip(raw);
    if !s.is_empty() {
        s.push('\n');
    }
    s.push_str(&format!("[mcp_servers.{SERVER}]\ncommand = {}\nargs = [\"mcp\"]\n", toml_string(exe)));
    s
}

pub fn toml_remove(raw: &str) -> String {
    toml_strip(raw)
}

/// `command` do bloco `[mcp_servers.beltran]`, se houver.
pub fn toml_command(raw: &str) -> Option<String> {
    let mut inside = false;
    for line in raw.lines() {
        let t = line.trim();
        if t.starts_with('[') {
            inside = t == format!("[mcp_servers.{SERVER}]");
            continue;
        }
        if inside {
            if let Some(v) = t.strip_prefix("command").map(str::trim_start).and_then(|r| r.strip_prefix('=')) {
                let v = v.trim();
                return serde_json::from_str::<String>(v).ok().or_else(|| Some(v.trim_matches('"').to_string()));
            }
        }
    }
    None
}

// ---------------------------------------------------------------- caminhos --

/// Pastas-base (injetáveis nos testes).
#[derive(Debug, Clone)]
pub struct Bases {
    pub home: PathBuf,
    /// `~/Library/Application Support` (mac), `%APPDATA%` (win), `~/.config` (linux).
    pub config: PathBuf,
    /// `CODEX_HOME`, quando definido.
    pub codex_home: Option<PathBuf>,
}

impl Bases {
    pub fn system() -> Option<Self> {
        Some(Bases {
            home: dirs::home_dir()?,
            config: dirs::config_dir()?,
            codex_home: std::env::var_os("CODEX_HOME").map(PathBuf::from),
        })
    }

    /// Pasta cuja existência indica o cliente instalado + o arquivo de config.
    pub fn paths(&self, kind: ClientKind) -> (PathBuf, PathBuf) {
        match kind {
            ClientKind::ClaudeCode => (self.home.join(".claude"), self.home.join(".claude.json")),
            ClientKind::ClaudeDesktop => {
                let dir = self.config.join("Claude");
                (dir.clone(), dir.join("claude_desktop_config.json"))
            }
            ClientKind::Cursor => {
                let dir = self.home.join(".cursor");
                (dir.clone(), dir.join("mcp.json"))
            }
            ClientKind::Codex => {
                let dir = self.codex_home.clone().unwrap_or_else(|| self.home.join(".codex"));
                (dir.clone(), dir.join("config.toml"))
            }
        }
    }
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap_or_default()
}

/// Grava guardando, uma vez, o original em `<arquivo>.beltran.bak`.
fn write_with_backup(path: &Path, content: &str) -> Result<(), String> {
    if path.exists() {
        let bak = PathBuf::from(format!("{}.beltran.bak", path.display()));
        if !bak.exists() {
            std::fs::copy(path, &bak).map_err(|e| format!("backup failed: {e}"))?;
        }
    } else if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, content).map_err(|e| e.to_string())
}

fn same_exe(a: &str, b: &str) -> bool {
    let canon = |p: &str| std::fs::canonicalize(p).unwrap_or_else(|_| PathBuf::from(p));
    a == b || canon(a) == canon(b)
}

pub fn status(bases: &Bases, kind: ClientKind, exe: &str) -> ClientStatus {
    let (marker, config) = bases.paths(kind);
    let installed = marker.exists()
        || config.exists()
        || (kind == ClientKind::ClaudeCode && find_claude_cli(bases).is_some());
    let raw = read(&config);
    let registered = match kind {
        ClientKind::Codex => toml_command(&raw),
        _ => json_command(&raw),
    };
    let state = match registered {
        Some(cmd) if same_exe(&cmd, exe) => State::Connected,
        Some(_) => State::Outdated,
        None if installed => State::NotConnected,
        None => State::NotInstalled,
    };
    ClientStatus { kind, state, config_path: Some(config.to_string_lossy().into_owned()) }
}

/// Executável do CLI do Claude Code (apps de GUI não herdam o PATH do shell).
pub fn find_claude_cli(bases: &Bases) -> Option<PathBuf> {
    let exe = if cfg!(windows) { "claude.exe" } else { "claude" };
    let mut candidates: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).map(|d| d.join(exe)).collect())
        .unwrap_or_default();
    candidates.extend([
        bases.home.join(".local/bin").join(exe),
        bases.home.join(".claude/local").join(exe),
        PathBuf::from("/opt/homebrew/bin").join(exe),
        PathBuf::from("/usr/local/bin").join(exe),
    ]);
    candidates.into_iter().find(|p| p.is_file())
}

pub fn connect(bases: &Bases, kind: ClientKind, exe: &str) -> Result<ClientStatus, String> {
    let (_, config) = bases.paths(kind);
    match kind {
        ClientKind::ClaudeCode => {
            let cli = find_claude_cli(bases).ok_or_else(|| {
                format!("Claude Code CLI not found. Run in a terminal: {}", crate::commands::mcp_add_command(exe, cfg!(windows)))
            })?;
            // Uma entrada antiga (outro executável) faria o `add` falhar.
            let _ = std::process::Command::new(&cli).args(["mcp", "remove", SERVER, "--scope", "user"]).output();
            let out = std::process::Command::new(&cli)
                .args(["mcp", "add", "--scope", "user", SERVER, "--", exe, "mcp"])
                .output()
                .map_err(|e| e.to_string())?;
            if !out.status.success() {
                return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
            }
        }
        ClientKind::Codex => write_with_backup(&config, &toml_upsert(&read(&config), exe))?,
        _ => write_with_backup(&config, &json_upsert(&read(&config), exe)?)?,
    }
    Ok(status(bases, kind, exe))
}

pub fn disconnect(bases: &Bases, kind: ClientKind, exe: &str) -> Result<ClientStatus, String> {
    let (_, config) = bases.paths(kind);
    match kind {
        ClientKind::ClaudeCode => {
            let cli = find_claude_cli(bases).ok_or("Claude Code CLI not found. Run: claude mcp remove beltran --scope user")?;
            let out = std::process::Command::new(&cli)
                .args(["mcp", "remove", SERVER, "--scope", "user"])
                .output()
                .map_err(|e| e.to_string())?;
            if !out.status.success() {
                return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
            }
        }
        ClientKind::Codex if config.exists() => write_with_backup(&config, &toml_remove(&read(&config)))?,
        ClientKind::ClaudeDesktop | ClientKind::Cursor if config.exists() => {
            write_with_backup(&config, &json_remove(&read(&config))?)?
        }
        _ => {}
    }
    Ok(status(bases, kind, exe))
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXE: &str = "/Applications/belt.ran.app/Contents/MacOS/beltran";

    #[test]
    fn json_mescla_sem_perder_o_resto_nem_a_ordem() {
        let raw = r#"{"zeta":1,"mcpServers":{"outro":{"command":"x"}},"alfa":true}"#;
        let out = json_upsert(raw, EXE).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["mcpServers"]["outro"]["command"], "x");
        assert_eq!(v["mcpServers"]["beltran"], json!({"command": EXE, "args": ["mcp"]}));
        let keys: Vec<&String> = v.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["zeta", "mcpServers", "alfa"], "ordem preservada");
        assert_eq!(json_command(&out).as_deref(), Some(EXE));
        let removed = json_remove(&out).unwrap();
        assert!(json_command(&removed).is_none());
        assert_eq!(serde_json::from_str::<Value>(&removed).unwrap()["mcpServers"]["outro"]["command"], "x");
        // arquivo vazio/novo
        assert_eq!(json_command(&json_upsert("", EXE).unwrap()).as_deref(), Some(EXE));
        assert!(json_upsert("[1,2]", EXE).is_err());
    }

    #[test]
    fn toml_troca_so_o_bloco_do_beltran() {
        let raw = "# meu config\nmodel = \"gpt\"\n\n[mcp_servers.beltran]\ncommand = \"/velho/beltran\"\nargs = [\"mcp\"]\n\n[mcp_servers.beltran.env]\nX = \"1\"\n\n[mcp_servers.outro]\ncommand = \"uvx\"\n";
        assert_eq!(toml_command(raw).as_deref(), Some("/velho/beltran"));
        let out = toml_upsert(raw, "C:\\Program Files\\belt.ran\\beltran.exe");
        assert!(out.starts_with("# meu config\nmodel = \"gpt\"\n"), "{out}");
        assert!(out.contains("[mcp_servers.outro]\ncommand = \"uvx\""), "{out}");
        assert!(!out.contains("/velho/beltran") && !out.contains("X = \"1\""), "{out}");
        assert_eq!(out.matches("[mcp_servers.beltran]").count(), 1);
        assert_eq!(toml_command(&out).as_deref(), Some("C:\\Program Files\\belt.ran\\beltran.exe"));
        let removed = toml_remove(&out);
        assert!(toml_command(&removed).is_none());
        assert!(removed.contains("[mcp_servers.outro]"));
        assert_eq!(toml_command(&toml_upsert("", EXE)).as_deref(), Some(EXE));
    }

    #[test]
    fn conecta_cursor_desktop_e_codex_com_backup() {
        let root = std::env::temp_dir().join(format!("beltran-clients-{}", uuid::Uuid::new_v4()));
        let bases = Bases { home: root.join("home"), config: root.join("config"), codex_home: None };
        std::fs::create_dir_all(bases.home.join(".cursor")).unwrap();
        std::fs::create_dir_all(bases.home.join(".codex")).unwrap();
        std::fs::write(bases.home.join(".codex/config.toml"), "model = \"o3\"\n").unwrap();

        assert_eq!(status(&bases, ClientKind::Cursor, EXE).state, State::NotConnected);
        assert_eq!(status(&bases, ClientKind::ClaudeDesktop, EXE).state, State::NotInstalled);

        assert_eq!(connect(&bases, ClientKind::Cursor, EXE).unwrap().state, State::Connected);
        assert_eq!(connect(&bases, ClientKind::Codex, EXE).unwrap().state, State::Connected);
        assert_eq!(connect(&bases, ClientKind::ClaudeDesktop, EXE).unwrap().state, State::Connected);
        // backup do original só quando havia arquivo
        assert_eq!(std::fs::read_to_string(bases.home.join(".codex/config.toml.beltran.bak")).unwrap(), "model = \"o3\"\n");
        assert!(!bases.home.join(".cursor/mcp.json.beltran.bak").exists());

        // outro executável = desatualizado; reconectar corrige
        assert_eq!(status(&bases, ClientKind::Codex, "/outro/beltran").state, State::Outdated);

        assert_eq!(disconnect(&bases, ClientKind::Codex, EXE).unwrap().state, State::NotConnected);
        assert!(std::fs::read_to_string(bases.home.join(".codex/config.toml")).unwrap().contains("model = \"o3\""));
        assert_eq!(disconnect(&bases, ClientKind::Cursor, EXE).unwrap().state, State::NotConnected);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
