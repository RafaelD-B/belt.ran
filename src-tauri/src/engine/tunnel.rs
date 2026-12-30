use std::collections::HashMap;
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;

use tokio::io::AsyncReadExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::process::{Child, Command};

use super::types::{ConnectionProfile, EngineError, SshConfig};

struct Tunnel {
    local_port: u16,
    child: Child,
}

/// Túneis ativos, um por (bastion, destino). O processo `ssh` do sistema
/// cuida de chaves, agent e known_hosts — nada de credencial nova no app.
static TUNNELS: Mutex<Option<HashMap<String, Tunnel>>> = Mutex::new(None);

fn tunnel_key(ssh: &SshConfig, host: &str, port: u16) -> String {
    format!("{}@{}:{}->{}:{}", ssh.user, ssh.host, ssh.port, host, port)
}

async fn port_open(port: u16) -> bool {
    tokio::time::timeout(
        Duration::from_millis(400),
        TcpStream::connect(("127.0.0.1", port)),
    )
    .await
    .map(|r| r.is_ok())
    .unwrap_or(false)
}

async fn free_local_port() -> Result<u16, EngineError> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| EngineError::Internal(e.to_string()))?;
    let port = listener
        .local_addr()
        .map_err(|e| EngineError::Internal(e.to_string()))?
        .port();
    drop(listener);
    Ok(port)
}

/// Resolve o endpoint efetivo do banco: direto, ou 127.0.0.1:porta-do-túnel
/// quando o perfil tem SSH configurado (abrindo/reutilizando o túnel).
pub async fn effective_endpoint(profile: &ConnectionProfile) -> Result<(String, u16), EngineError> {
    let Some(ssh) = &profile.ssh else {
        return Ok((profile.host.clone(), profile.port));
    };
    let key = tunnel_key(ssh, &profile.host, profile.port);

    // Reutiliza túnel vivo (consulta sob lock; o await fica fora dele).
    let reusable_port: Option<u16> = {
        let mut guard = TUNNELS.lock().unwrap();
        let map = guard.get_or_insert_with(HashMap::new);
        if let Some(tunnel) = map.get_mut(&key) {
            if tunnel.child.try_wait().ok().flatten().is_none() {
                Some(tunnel.local_port)
            } else {
                map.remove(&key);
                None
            }
        } else {
            None
        }
    };
    if let Some(port) = reusable_port {
        if port_open(port).await {
            return Ok(("127.0.0.1".to_string(), port));
        }
        if let Some(map) = TUNNELS.lock().unwrap().as_mut() {
            map.remove(&key);
        }
    }

    let local_port = free_local_port().await?;
    let mut child = Command::new("ssh")
        .args([
            "-N",
            "-L",
            &format!("127.0.0.1:{local_port}:{}:{}", profile.host, profile.port),
            "-p",
            &ssh.port.to_string(),
            &format!("{}@{}", ssh.user, ssh.host),
            "-o",
            "BatchMode=yes",
            "-o",
            "StrictHostKeyChecking=accept-new",
            "-o",
            "ServerAliveInterval=30",
            "-o",
            "ExitOnForwardFailure=yes",
            "-o",
            "ConnectTimeout=10",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(false)
        .spawn()
        .map_err(|e| EngineError::Connect(format!("failed to start ssh: {e}")))?;

    // Espera o forward local aceitar conexões (ou o ssh morrer com erro).
    for _ in 0..60 {
        if let Ok(Some(status)) = child.try_wait() {
            let mut stderr_text = String::new();
            if let Some(mut stderr) = child.stderr.take() {
                let _ = stderr.read_to_string(&mut stderr_text).await;
            }
            return Err(EngineError::Connect(format!(
                "SSH tunnel failed ({status}): {}",
                stderr_text.trim()
            )));
        }
        if port_open(local_port).await {
            TUNNELS.lock().unwrap().as_mut().unwrap().insert(
                key,
                Tunnel {
                    local_port,
                    child,
                },
            );
            return Ok(("127.0.0.1".to_string(), local_port));
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let _ = child.start_kill();
    Err(EngineError::Connect(
        "SSH tunnel did not respond within 12s (check the key/agent and the host)".into(),
    ))
}
