//! Engine Redis: a "conexão" é um servidor Redis falado por **RESP** (o
//! protocolo de fio do Redis) sobre TCP ou TLS — implementado à mão, sem crate.
//! A "query" é um comando Redis por linha (`GET k`, `KEYS *`, `HGETALL h`, …);
//! cada resposta vira uma grade. `view <key>` é uma conveniência: descobre o
//! TYPE e roda o comando de leitura certo (GET/HGETALL/LRANGE/SMEMBERS/ZRANGE).

use async_trait::async_trait;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

use super::driver::{CancelHandle, DbSession};
use super::types::{ColumnInfo, ConnectionProfile, EngineError, QueryOutcome, ResultSet, TlsMode};

fn conn_err(s: impl std::fmt::Display) -> EngineError {
    EngineError::Connect(s.to_string())
}
fn query_err(s: impl std::fmt::Display) -> EngineError {
    EngineError::Query(s.to_string())
}

/// Unifica TCP puro e TLS num só tipo de stream.
trait AsyncStream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> AsyncStream for T {}

pub struct RedisSession {
    conn: BufReader<Box<dyn AsyncStream>>,
    raw: Vec<String>,
    closed: bool,
    /// Perfil da conexão — usado para abrir a conexão descartável do cancelamento.
    profile: ConnectionProfile,
    /// `CLIENT ID` desta conexão, para cancelar out-of-band de outra conexão.
    client_id: i64,
}

/// Uma resposta RESP decodificada.
#[derive(Debug, Clone)]
enum Resp {
    Nil,
    Simple(String),
    Int(i64),
    Bulk(Vec<u8>),
    Arr(Vec<Resp>),
}

impl RedisSession {
    pub async fn connect(profile: &ConnectionProfile) -> Result<Self, EngineError> {
        let (host, port) = super::tunnel::effective_endpoint(profile).await?;
        let tcp = TcpStream::connect((host.as_str(), port))
            .await
            .map_err(|e| conn_err(format!("conectar ao Redis: {e}")))?;
        tcp.set_nodelay(true).ok();

        let stream: Box<dyn AsyncStream> = if matches!(profile.tls, TlsMode::Disable) {
            Box::new(tcp)
        } else {
            let cfg = super::postgres::rustls_config(profile.tls)?;
            let connector = tokio_rustls::TlsConnector::from(std::sync::Arc::new(cfg));
            let server_name = rustls::pki_types::ServerName::try_from(host.clone())
                .map_err(|_| conn_err("invalid TLS host name"))?;
            let tls = connector
                .connect(server_name, tcp)
                .await
                .map_err(|e| conn_err(format!("Redis TLS: {e}")))?;
            Box::new(tls)
        };

        let mut s = Self {
            conn: BufReader::new(stream),
            raw: Vec::new(),
            closed: false,
            profile: profile.clone(),
            client_id: 0,
        };

        // AUTH (ACL: usuário + senha; ou só senha no modo clássico).
        if !profile.password.is_empty() {
            let user = profile.user.trim();
            let args: Vec<&str> = if user.is_empty() || user == "default" {
                vec!["AUTH", &profile.password]
            } else {
                vec!["AUTH", user, &profile.password]
            };
            s.command(&args).await.map_err(|e| conn_err(format!("AUTH: {e}")))?;
        }
        // SELECT do banco (índice numérico) quando informado.
        if let Some(db) = profile.database.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
            if db.parse::<u32>().is_ok() {
                s.command(&["SELECT", db]).await.map_err(|e| conn_err(format!("SELECT {db}: {e}")))?;
            }
        }
        s.command(&["PING"]).await.map_err(|e| conn_err(format!("PING: {e}")))?;
        // Captura o CLIENT ID para permitir cancelamento out-of-band (CLIENT
        // UNBLOCK / CLIENT KILL a partir de outra conexão). Best-effort: servidores
        // muito antigos sem CLIENT ID apenas ficam sem cancelamento (id = 0).
        if let Ok(Resp::Int(id)) = s.command(&["CLIENT", "ID"]).await {
            s.client_id = id;
        }
        s.raw.clear();
        Ok(s)
    }

    /// Envia um comando (array de bulk strings) e lê a resposta.
    async fn command(&mut self, args: &[&str]) -> Result<Resp, EngineError> {
        let mut buf = format!("*{}\r\n", args.len()).into_bytes();
        for a in args {
            buf.extend_from_slice(format!("${}\r\n", a.len()).as_bytes());
            buf.extend_from_slice(a.as_bytes());
            buf.extend_from_slice(b"\r\n");
        }
        self.conn.write_all(&buf).await.map_err(conn_err)?;
        self.conn.flush().await.map_err(conn_err)?;
        read_resp(&mut self.conn).await
    }
}

async fn read_line<R: AsyncBufReadExt + Unpin>(r: &mut R) -> Result<String, EngineError> {
    let mut line = String::new();
    let n = r.read_line(&mut line).await.map_err(conn_err)?;
    if n == 0 {
        return Err(conn_err("Redis closed the connection"));
    }
    Ok(line.trim_end_matches(['\r', '\n']).to_string())
}

/// Decodifica uma resposta RESP (recursivo para arrays). Erros `-ERR` viram Query.
async fn read_resp<R: AsyncBufReadExt + Unpin>(r: &mut R) -> Result<Resp, EngineError> {
    let line = read_line(r).await?;
    let (tag, rest) = line.split_at(1);
    match tag {
        "+" => Ok(Resp::Simple(rest.to_string())),
        "-" => Err(query_err(format!("Redis: {rest}"))),
        ":" => Ok(Resp::Int(rest.parse().unwrap_or(0))),
        "$" => {
            let len: i64 = rest.parse().map_err(|_| query_err("invalid bulk length"))?;
            if len < 0 {
                return Ok(Resp::Nil);
            }
            let mut data = vec![0u8; len as usize + 2]; // + CRLF
            r.read_exact(&mut data).await.map_err(conn_err)?;
            data.truncate(len as usize);
            Ok(Resp::Bulk(data))
        }
        "*" => {
            let count: i64 = rest.parse().map_err(|_| query_err("invalid array length"))?;
            if count < 0 {
                return Ok(Resp::Nil);
            }
            let mut items = Vec::with_capacity(count as usize);
            for _ in 0..count {
                items.push(Box::pin(read_resp(r)).await?);
            }
            Ok(Resp::Arr(items))
        }
        _ => Err(query_err(format!("RESP desconhecido: {line}"))),
    }
}

/// Divide a linha em tokens respeitando aspas simples/duplas.
fn tokenize(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut has = false;
    for ch in line.chars() {
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else {
                cur.push(ch);
            }
        } else if ch == '\'' || ch == '"' {
            quote = Some(ch);
            has = true;
        } else if ch.is_whitespace() {
            if has {
                out.push(std::mem::take(&mut cur));
                has = false;
            }
        } else {
            cur.push(ch);
            has = true;
        }
    }
    if has {
        out.push(cur);
    }
    out
}

fn scalar(r: &Resp) -> String {
    match r {
        Resp::Nil => String::new(),
        Resp::Simple(s) => s.clone(),
        Resp::Int(n) => n.to_string(),
        Resp::Bulk(b) => String::from_utf8_lossy(b).into_owned(),
        Resp::Arr(_) => "[array]".to_string(),
    }
}

fn one_cell(col: &str, v: Value) -> ResultSet {
    ResultSet {
        columns: vec![ColumnInfo { name: col.into(), type_name: String::new() }],
        rows: vec![vec![v]],
        truncated: false,
        affected_rows: None,
    }
}

fn cols(names: &[&str]) -> Vec<ColumnInfo> {
    names.iter().map(|n| ColumnInfo { name: (*n).into(), type_name: String::new() }).collect()
}

/// Renderiza uma resposta RESP como grade. `pairs` = tratar array como campo/valor.
fn render(reply: &Resp, pairs: bool) -> ResultSet {
    match reply {
        Resp::Nil => one_cell("result", Value::Null),
        Resp::Simple(s) => one_cell("result", Value::String(s.clone())),
        Resp::Int(n) => one_cell("result", Value::from(*n)),
        Resp::Bulk(b) => one_cell("result", Value::String(String::from_utf8_lossy(b).into_owned())),
        Resp::Arr(items) => {
            if pairs && items.len() % 2 == 0 {
                let rows = items
                    .chunks(2)
                    .map(|c| vec![Value::String(scalar(&c[0])), Value::String(scalar(&c[1]))])
                    .collect();
                ResultSet { columns: cols(&["field", "value"]), rows, truncated: false, affected_rows: None }
            } else {
                let rows = items
                    .iter()
                    .enumerate()
                    .map(|(i, it)| vec![Value::from(i as i64), Value::String(scalar(it))])
                    .collect();
                ResultSet { columns: cols(&["#", "value"]), rows, truncated: false, affected_rows: None }
            }
        }
    }
}

impl RedisSession {
    /// `view <key>`: descobre o TYPE e roda o comando de leitura apropriado.
    async fn view(&mut self, key: &str) -> Result<ResultSet, EngineError> {
        let ty = scalar(&self.command(&["TYPE", key]).await?);
        match ty.as_str() {
            "string" => Ok(render(&self.command(&["GET", key]).await?, false)),
            "hash" => Ok(render(&self.command(&["HGETALL", key]).await?, true)),
            "list" => Ok(render(&self.command(&["LRANGE", key, "0", "999"]).await?, false)),
            "set" => Ok(render(&self.command(&["SMEMBERS", key]).await?, false)),
            "zset" => {
                let r = self.command(&["ZRANGE", key, "0", "999", "WITHSCORES"]).await?;
                Ok(render(&r, true)) // membro/score em pares
            }
            "none" => Ok(one_cell("result", Value::String(format!("key «{key}» does not exist")))),
            other => Ok(one_cell("result", Value::String(format!("type «{other}» — use a type-specific command")))),
        }
    }

    /// SCAN iterativo (limitado) → chaves em linhas de uma coluna.
    async fn scan_keys(&mut self, pattern: &str, cap: usize) -> Result<ResultSet, EngineError> {
        let mut cursor = "0".to_string();
        let mut keys: Vec<Value> = Vec::new();
        loop {
            let reply = self
                .command(&["SCAN", &cursor, "MATCH", pattern, "COUNT", "300"])
                .await?;
            if let Resp::Arr(parts) = &reply {
                if parts.len() == 2 {
                    cursor = scalar(&parts[0]);
                    if let Resp::Arr(ks) = &parts[1] {
                        for k in ks {
                            keys.push(Value::String(scalar(k)));
                        }
                    }
                }
            }
            if cursor == "0" || keys.len() >= cap {
                break;
            }
        }
        let truncated = keys.len() >= cap;
        keys.truncate(cap);
        Ok(ResultSet {
            columns: cols(&["key"]),
            rows: keys.into_iter().map(|k| vec![k]).collect(),
            truncated,
            affected_rows: None,
        })
    }

    async fn run_line(&mut self, line: &str) -> Result<ResultSet, EngineError> {
        let toks = tokenize(line);
        if toks.is_empty() {
            return Ok(one_cell("result", Value::Null));
        }
        let verb = toks[0].to_uppercase();
        // Conveniência de leitura type-aware.
        if verb == "VIEW" {
            let key = toks.get(1).ok_or_else(|| query_err("usage: view <key>"))?;
            return self.view(key).await;
        }
        // `keys [padrão]`: SCAN limitado (seguro em bancos grandes, ao contrário
        // de KEYS) — devolve as chaves em linhas, para o explorer navegar.
        if verb == "KEYS" && toks.len() <= 2 {
            let pattern = toks.get(1).cloned().unwrap_or_else(|| "*".to_string());
            return self.scan_keys(&pattern, 1000).await;
        }
        let args: Vec<&str> = toks.iter().map(String::as_str).collect();
        let reply = self.command(&args).await?;
        // HGETALL / CONFIG GET devolvem pares campo/valor.
        let pairs = verb == "HGETALL" || (verb == "CONFIG" && toks.get(1).map(|s| s.eq_ignore_ascii_case("GET")).unwrap_or(false));
        Ok(render(&reply, pairs))
    }
}

#[async_trait]
impl DbSession for RedisSession {
    async fn execute(&mut self, sql: &str, _max_rows: usize) -> Result<QueryOutcome, EngineError> {
        let start = std::time::Instant::now();
        self.raw.clear();
        let mut last: Option<ResultSet> = None;
        for line in sql.lines() {
            let t = line.trim();
            if t.is_empty() || t.starts_with('#') {
                continue;
            }
            self.raw.push(format!("→ {t}"));
            match self.run_line(t).await {
                Ok(rs) => {
                    self.raw.push(format!("← {} linha(s)", rs.rows.len()));
                    last = Some(rs);
                }
                Err(e) => {
                    self.raw.push(format!("✗ {e}"));
                    return Err(e);
                }
            }
        }
        Ok(QueryOutcome {
            result_sets: vec![last.unwrap_or_else(|| one_cell("result", Value::Null))],
            elapsed_ms: start.elapsed().as_millis() as u64,
            messages: std::mem::take(&mut self.raw),
            reconnected: false,
        })
    }

    async fn ping(&mut self) -> Result<(), EngineError> {
        self.command(&["PING"]).await.map(|_| ()).map_err(|e| {
            self.closed = true;
            e
        })
    }

    fn is_closed(&self) -> bool {
        self.closed
    }

    fn cancel_handle(&self) -> Box<dyn CancelHandle> {
        cancel_for(self.profile.clone(), self.client_id)
    }
}

/// Cancelamento out-of-band: abre uma conexão descartável e aborta, no servidor, o
/// comando in-flight do cliente principal. `CLIENT UNBLOCK` solta comandos
/// bloqueantes (BLPOP/BRPOP/XREAD BLOCK) de forma limpa; se o cliente não estava
/// bloqueado, `CLIENT KILL ID` derruba a conexão para devolver o controle (a sessão
/// principal então reconecta sozinha). Comandos atômicos (KEYS, SORT) o Redis
/// single-thread não interrompe — limitação do Redis, não uma mentira nossa.
pub(crate) fn cancel_for(profile: ConnectionProfile, client_id: i64) -> Box<dyn CancelHandle> {
    Box::new(RedisCancel { profile, client_id })
}

struct RedisCancel {
    profile: ConnectionProfile,
    client_id: i64,
}

#[async_trait]
impl CancelHandle for RedisCancel {
    async fn cancel(&self) -> Result<(), EngineError> {
        if self.client_id == 0 {
            return Ok(()); // sem CLIENT ID conhecido — nada honesto a fazer
        }
        let mut side = RedisSession::connect(&self.profile).await?;
        let id = self.client_id.to_string();
        // Solta comandos bloqueantes de forma limpa (retorna :1 se desbloqueou).
        let unblocked = matches!(
            side.command(&["CLIENT", "UNBLOCK", &id, "ERROR"]).await,
            Ok(Resp::Int(1))
        );
        // Não estava bloqueado: derruba a conexão para abortar a espera in-flight.
        if !unblocked {
            let _ = side.command(&["CLIENT", "KILL", "ID", &id]).await;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokenize_respeita_aspas() {
        assert_eq!(tokenize("GET foo"), vec!["GET", "foo"]);
        assert_eq!(tokenize("SET k \"a b\""), vec!["SET", "k", "a b"]);
        assert_eq!(tokenize("  HGETALL   h  "), vec!["HGETALL", "h"]);
    }

    #[test]
    fn render_array_indexado() {
        let rs = render(&Resp::Arr(vec![Resp::Bulk(b"a".to_vec()), Resp::Bulk(b"b".to_vec())]), false);
        assert_eq!(rs.columns.len(), 2);
        assert_eq!(rs.rows.len(), 2);
    }

    #[test]
    fn render_pares() {
        let rs = render(
            &Resp::Arr(vec![Resp::Bulk(b"campo".to_vec()), Resp::Bulk(b"valor".to_vec())]),
            true,
        );
        assert_eq!(rs.columns[0].name, "field");
        assert_eq!(rs.rows[0][1], Value::String("valor".into()));
    }
}
