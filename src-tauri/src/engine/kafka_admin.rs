//! Admin protocol cru do Kafka (ACLs + metadata de cluster).
//!
//! O rskafka não expõe `DescribeAcls`/`CreateAcls`/`DeleteAcls` (só sob a
//! feature `unstable-fuzzing`), então aqui abrimos uma conexão TCP própria ao
//! broker e falamos o protocolo na mão — usando as versões **não-flexíveis**
//! (v1) para evitar varints/tagged fields do KIP-482.
//!
//! Segurança: PLAINTEXT, SASL_PLAINTEXT e SASL_SSL/TLS; mecanismos SASL PLAIN e
//! SCRAM-SHA-256/512 (SCRAM implementado na mão: PBKDF2 + HMAC + client proof).

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use super::types::{ConnectionProfile, EngineError, TlsMode};

/* ------------------------- API keys / enums -------------------------- */

const API_METADATA: i16 = 3;
const API_SASL_HANDSHAKE: i16 = 17;
const API_SASL_AUTHENTICATE: i16 = 36;
const API_DESCRIBE_ACLS: i16 = 29;
const API_CREATE_ACLS: i16 = 30;
const API_DELETE_ACLS: i16 = 31;

// AclOperation
fn op_code(s: &str) -> Option<i8> {
    Some(match s.to_ascii_uppercase().as_str() {
        "ANY" => 1,
        "ALL" => 2,
        "READ" => 3,
        "WRITE" => 4,
        "CREATE" => 5,
        "DELETE" => 6,
        "ALTER" => 7,
        "DESCRIBE" => 8,
        "CLUSTERACTION" | "CLUSTER_ACTION" => 9,
        "DESCRIBECONFIGS" | "DESCRIBE_CONFIGS" => 10,
        "ALTERCONFIGS" | "ALTER_CONFIGS" => 11,
        "IDEMPOTENTWRITE" | "IDEMPOTENT_WRITE" => 12,
        _ => return None,
    })
}
pub fn op_name(c: i8) -> String {
    match c {
        1 => "ANY",
        2 => "ALL",
        3 => "READ",
        4 => "WRITE",
        5 => "CREATE",
        6 => "DELETE",
        7 => "ALTER",
        8 => "DESCRIBE",
        9 => "CLUSTER_ACTION",
        10 => "DESCRIBE_CONFIGS",
        11 => "ALTER_CONFIGS",
        12 => "IDEMPOTENT_WRITE",
        _ => "UNKNOWN",
    }
    .to_string()
}

// AclPermissionType
fn perm_code(s: &str) -> Option<i8> {
    Some(match s.to_ascii_uppercase().as_str() {
        "ANY" => 1,
        "DENY" => 2,
        "ALLOW" => 3,
        _ => return None,
    })
}
pub fn perm_name(c: i8) -> String {
    match c {
        1 => "ANY",
        2 => "DENY",
        3 => "ALLOW",
        _ => "UNKNOWN",
    }
    .to_string()
}

// ResourceType
fn res_code(s: &str) -> Option<i8> {
    Some(match s.to_ascii_uppercase().as_str() {
        "ANY" => 1,
        "TOPIC" => 2,
        "GROUP" => 3,
        "CLUSTER" => 4,
        "TRANSACTIONALID" | "TRANSACTIONAL_ID" | "TXID" => 5,
        "DELEGATIONTOKEN" | "DELEGATION_TOKEN" => 6,
        _ => return None,
    })
}
pub fn res_name(c: i8) -> String {
    match c {
        1 => "ANY",
        2 => "TOPIC",
        3 => "GROUP",
        4 => "CLUSTER",
        5 => "TRANSACTIONAL_ID",
        6 => "DELEGATION_TOKEN",
        _ => "UNKNOWN",
    }
    .to_string()
}

// PatternType (v1+)
fn pattern_code(s: &str) -> Option<i8> {
    Some(match s.to_ascii_uppercase().as_str() {
        "ANY" => 1,
        "MATCH" => 2,
        "LITERAL" => 3,
        "PREFIXED" => 4,
        _ => return None,
    })
}
pub fn pattern_name(c: i8) -> String {
    match c {
        1 => "ANY",
        2 => "MATCH",
        3 => "LITERAL",
        4 => "PREFIXED",
        _ => "UNKNOWN",
    }
    .to_string()
}

/* ----------------------------- modelos ------------------------------- */

/// Uma ACL como devolvida pelo broker (strings prontas para exibir).
#[derive(Debug, Clone, PartialEq)]
pub struct Acl {
    pub principal: String,
    pub host: String,
    pub resource_type: String,
    pub resource_name: String,
    pub pattern: String,
    pub operation: String,
    pub permission: String,
}

/// Especificação para criar/revogar (códigos já resolvidos).
#[derive(Debug, Clone)]
pub struct AclSpec {
    pub resource_type: i8,
    pub resource_name: String,
    pub pattern_type: i8,
    pub principal: String,
    pub host: String,
    pub operation: i8,
    pub permission: i8,
}

/// Alvo de conexão para o admin protocol (broker + SASL + TLS), do perfil.
pub struct AdminTarget {
    brokers: Vec<String>,
    sasl: Option<Sasl>,
    tls: TlsMode,
}

struct Sasl {
    mechanism: String,
    user: String,
    pass: String,
}

/// TLS efetivo: a escolha explícita do dropdown vale; mas `security` terminando
/// em `_SSL` (ex.: SASL_SSL do Confluent Cloud) liga TLS por padrão (verifyfull),
/// para "SASL_SSL" nunca conectar em claro por engano.
pub fn effective_tls(profile: &ConnectionProfile) -> TlsMode {
    if !matches!(profile.tls, TlsMode::Disable) {
        return profile.tls;
    }
    let security = profile.options.get("security").map(|s| s.as_str()).unwrap_or("");
    if security.to_ascii_uppercase().ends_with("SSL") {
        TlsMode::VerifyFull
    } else {
        TlsMode::Disable
    }
}

impl AdminTarget {
    pub fn from_profile(profile: &ConnectionProfile) -> Self {
        let host = profile.host.trim();
        let brokers = if host.contains(',') || host.contains(':') {
            host.split(',').map(|b| b.trim().to_string()).filter(|b| !b.is_empty()).collect()
        } else {
            vec![format!("{host}:{}", profile.port)]
        };
        let security = profile.options.get("security").map(|s| s.as_str()).unwrap_or("");
        let sasl = (!profile.user.is_empty() && security != "PLAINTEXT").then(|| Sasl {
            mechanism: profile
                .options
                .get("saslMechanism")
                .cloned()
                .unwrap_or_else(|| "PLAIN".into()),
            user: profile.user.clone(),
            pass: profile.password.clone(),
        });
        Self { brokers, sasl, tls: effective_tls(profile) }
    }
}

/* -------------------- writer/reader big-endian ----------------------- */

struct W(Vec<u8>);
impl W {
    fn new() -> Self {
        Self(Vec::new())
    }
    fn i8(&mut self, v: i8) {
        self.0.push(v as u8);
    }
    fn i16(&mut self, v: i16) {
        self.0.extend_from_slice(&v.to_be_bytes());
    }
    fn i32(&mut self, v: i32) {
        self.0.extend_from_slice(&v.to_be_bytes());
    }
    fn string(&mut self, s: &str) {
        self.i16(s.len() as i16);
        self.0.extend_from_slice(s.as_bytes());
    }
    fn nullable_string(&mut self, s: Option<&str>) {
        match s {
            Some(s) => self.string(s),
            None => self.i16(-1),
        }
    }
    fn bytes(&mut self, b: &[u8]) {
        self.i32(b.len() as i32);
        self.0.extend_from_slice(b);
    }
}

struct R<'a> {
    b: &'a [u8],
    pos: usize,
}
impl<'a> R<'a> {
    fn new(b: &'a [u8]) -> Self {
        Self { b, pos: 0 }
    }
    fn i8(&mut self) -> Option<i8> {
        let v = *self.b.get(self.pos)? as i8;
        self.pos += 1;
        Some(v)
    }
    fn i16(&mut self) -> Option<i16> {
        let s = self.b.get(self.pos..self.pos + 2)?;
        self.pos += 2;
        Some(i16::from_be_bytes([s[0], s[1]]))
    }
    fn i32(&mut self) -> Option<i32> {
        let s = self.b.get(self.pos..self.pos + 4)?;
        self.pos += 4;
        Some(i32::from_be_bytes(s.try_into().ok()?))
    }
    /// String não-anulável (len i16 >= 0). len negativo → vazio.
    fn string(&mut self) -> Option<String> {
        let len = self.i16()?;
        if len < 0 {
            return Some(String::new());
        }
        let s = self.b.get(self.pos..self.pos + len as usize)?;
        self.pos += len as usize;
        Some(String::from_utf8_lossy(s).into_owned())
    }
    /// Bytes (len i32 seguido do conteúdo). len negativo → vazio.
    fn bytes(&mut self) -> Option<Vec<u8>> {
        let len = self.i32()?;
        if len < 0 {
            return Some(Vec::new());
        }
        let s = self.b.get(self.pos..self.pos + len as usize)?;
        self.pos += len as usize;
        Some(s.to_vec())
    }
}

/* ------------------------- transporte -------------------------------- */

/// Stream do admin protocol: TCP puro ou TLS (SASL_SSL). Dinâmico para o
/// mesmo código falar por cima de qualquer um.
trait Conn: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send> Conn for T {}

fn conn_err<E: std::fmt::Display>(e: E) -> EngineError {
    EngineError::Connect(format!("ACL Kafka: {e}"))
}
fn query_err(s: impl Into<String>) -> EngineError {
    EngineError::Query(s.into())
}

/// `read_exact` com timeout — evita travar num descasamento de protocolo.
async fn read_exact_to(
    stream: &mut dyn Conn,
    buf: &mut [u8],
    timeout: std::time::Duration,
) -> Result<(), EngineError> {
    match tokio::time::timeout(timeout, stream.read_exact(buf)).await {
        Ok(Ok(_)) => Ok(()),
        Ok(Err(e)) => Err(conn_err(e)),
        Err(_) => Err(conn_err("timed out waiting for the broker's response")),
    }
}

/// Envia um request (header v1) e devolve o corpo da resposta já sem o
/// cabeçalho de resposta (correlation_id, header v0 não-flexível).
async fn call(
    stream: &mut dyn Conn,
    api_key: i16,
    api_version: i16,
    correlation_id: i32,
    body: &[u8],
) -> Result<Vec<u8>, EngineError> {
    let mut hdr = W::new();
    hdr.i16(api_key);
    hdr.i16(api_version);
    hdr.i32(correlation_id);
    hdr.nullable_string(Some("belt.ran"));

    let payload_len = (hdr.0.len() + body.len()) as i32;
    let mut framed = payload_len.to_be_bytes().to_vec();
    framed.extend_from_slice(&hdr.0);
    framed.extend_from_slice(body);
    stream.write_all(&framed).await.map_err(conn_err)?;
    stream.flush().await.map_err(conn_err)?;

    // Nunca travar para sempre: um descasamento de protocolo vira erro claro.
    let timeout = std::time::Duration::from_secs(10);
    let mut size_buf = [0u8; 4];
    read_exact_to(stream, &mut size_buf, timeout).await?;
    let size = i32::from_be_bytes(size_buf);
    if !(0..=100_000_000).contains(&size) {
        return Err(conn_err(format!("invalid response size ({size})")));
    }
    let mut resp = vec![0u8; size as usize];
    read_exact_to(stream, &mut resp, timeout).await?;
    // header de resposta v0 = só correlation_id (4 bytes).
    if resp.len() < 4 {
        return Err(conn_err("resposta truncada"));
    }
    Ok(resp[4..].to_vec())
}

/// Conecta ao primeiro broker que responder, faz TLS quando pedido e SASL
/// quando configurado. SASL sempre acontece por cima do TLS (SASL_SSL).
async fn connect(target: &AdminTarget) -> Result<Box<dyn Conn>, EngineError> {
    let mut last = String::from("no broker configured");
    let mut tcp = None;
    let mut chosen = String::new();
    let dial = std::time::Duration::from_secs(5);
    for b in &target.brokers {
        match tokio::time::timeout(dial, TcpStream::connect(b)).await {
            Ok(Ok(s)) => {
                chosen = b.clone();
                tcp = Some(s);
                break;
            }
            Ok(Err(e)) => last = format!("{b}: {e}"),
            Err(_) => last = format!("{b}: timed out while connecting"),
        }
    }
    let tcp = tcp.ok_or_else(|| conn_err(last))?;

    let mut stream: Box<dyn Conn> = if matches!(target.tls, TlsMode::Disable) {
        Box::new(tcp)
    } else {
        Box::new(tls_wrap(tcp, &chosen, target.tls).await?)
    };
    if let Some(sasl) = &target.sasl {
        authenticate(stream.as_mut(), sasl).await?;
    }
    Ok(stream)
}

/// Envolve o TCP em TLS (rustls), reusando o mesmo config do resto do app.
async fn tls_wrap(
    tcp: TcpStream,
    endpoint: &str,
    mode: TlsMode,
) -> Result<tokio_rustls::client::TlsStream<TcpStream>, EngineError> {
    let cfg = super::postgres::rustls_config(mode)?;
    let connector = tokio_rustls::TlsConnector::from(std::sync::Arc::new(cfg));
    // hostname para SNI/verificação (parte antes de ':').
    let host = endpoint.rsplit_once(':').map(|(h, _)| h).unwrap_or(endpoint).to_string();
    let server_name = rustls::pki_types::ServerName::try_from(host)
        .map_err(|_| conn_err("invalid TLS hostname"))?;
    connector.connect(server_name, tcp).await.map_err(conn_err)
}

/// SASL via SaslHandshake v1 + SaslAuthenticate v1. Suporta PLAIN e
/// SCRAM-SHA-256/512.
async fn authenticate(stream: &mut dyn Conn, sasl: &Sasl) -> Result<(), EngineError> {
    let mech = sasl.mechanism.to_uppercase();
    // Handshake: anuncia o mecanismo.
    let mut hs = W::new();
    hs.string(&mech);
    let resp = call(stream, API_SASL_HANDSHAKE, 1, 0, &hs.0).await?;
    let mut r = R::new(&resp);
    let err = r.i16().ok_or_else(|| conn_err("handshake truncado"))?;
    if err != 0 {
        // lista os mecanismos habilitados para orientar.
        let n = r.i32().unwrap_or(0).max(0);
        let mut mechs = Vec::new();
        for _ in 0..n {
            if let Some(m) = r.string() {
                mechs.push(m);
            }
        }
        return Err(query_err(format!(
            "SASL handshake refused {mech} (code {err}). Enabled mechanisms: {}",
            if mechs.is_empty() { "?".into() } else { mechs.join(", ") }
        )));
    }
    match mech.as_str() {
        "PLAIN" => sasl_plain(stream, sasl).await,
        "SCRAM-SHA-256" => sasl_scram(stream, sasl, ScramHash::Sha256).await,
        "SCRAM-SHA-512" => sasl_scram(stream, sasl, ScramHash::Sha512).await,
        other => Err(query_err(format!(
            "unsupported SASL mechanism {other} (use PLAIN, SCRAM-SHA-256 or SCRAM-SHA-512)"
        ))),
    }
}

/// Um round de SaslAuthenticate v1: envia `payload` e devolve os auth_bytes do
/// servidor (erro claro em código != 0).
async fn sasl_auth_round(stream: &mut dyn Conn, payload: &[u8]) -> Result<Vec<u8>, EngineError> {
    let mut w = W::new();
    w.bytes(payload);
    let resp = call(stream, API_SASL_AUTHENTICATE, 1, 0, &w.0).await?;
    let mut r = R::new(&resp);
    let err = r.i16().ok_or_else(|| conn_err("authenticate truncado"))?;
    let msg = r.string().unwrap_or_default();
    let auth = r.bytes().unwrap_or_default();
    if err != 0 {
        return Err(query_err(format!(
            "SASL authenticate failed (code {err}){}",
            if msg.is_empty() { String::new() } else { format!(": {msg}") }
        )));
    }
    Ok(auth)
}

/// PLAIN: um único round com \0user\0pass.
async fn sasl_plain(stream: &mut dyn Conn, sasl: &Sasl) -> Result<(), EngineError> {
    let mut token = Vec::new();
    token.push(0u8);
    token.extend_from_slice(sasl.user.as_bytes());
    token.push(0u8);
    token.extend_from_slice(sasl.pass.as_bytes());
    sasl_auth_round(stream, &token).await?;
    Ok(())
}

#[derive(Clone, Copy)]
enum ScramHash {
    Sha256,
    Sha512,
}

/// SCRAM (RFC 5802) sobre SaslAuthenticate: client-first → server-first →
/// client-final → server-final.
async fn sasl_scram(stream: &mut dyn Conn, sasl: &Sasl, hash: ScramHash) -> Result<(), EngineError> {
    use base64::engine::general_purpose::STANDARD as B64;
    use base64::Engine as _;

    // nonce do cliente: bytes aleatórios em base64 (sem vírgula, ok pro SCRAM).
    let mut raw = [0u8; 18];
    rand::Rng::fill(&mut rand::thread_rng(), &mut raw[..]);
    let cnonce = B64.encode(raw);

    let user = scram_escape(&sasl.user);
    let client_first_bare = format!("n={user},r={cnonce}");
    let client_first = format!("n,,{client_first_bare}");
    let server_first_b = sasl_auth_round(stream, client_first.as_bytes()).await?;
    let server_first = String::from_utf8_lossy(&server_first_b).into_owned();

    let nonce = scram_attr(&server_first, 'r')
        .ok_or_else(|| query_err("SCRAM: server-first sem nonce (r=)"))?;
    let salt_b64 = scram_attr(&server_first, 's')
        .ok_or_else(|| query_err("SCRAM: server-first sem salt (s=)"))?;
    let iters: u32 = scram_attr(&server_first, 'i')
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| query_err("SCRAM: server-first without iterations (i=)"))?;
    if !nonce.starts_with(&cnonce) {
        return Err(query_err("SCRAM: server nonce does not match (possible MITM)"));
    }
    let salt = B64
        .decode(salt_b64)
        .map_err(|_| query_err("SCRAM: invalid salt"))?;

    let client_final_bare = format!("c=biws,r={nonce}"); // biws = base64("n,,")
    let auth_message = format!("{client_first_bare},{server_first},{client_final_bare}");
    let proof = scram_client_proof(hash, sasl.pass.as_bytes(), &salt, iters, auth_message.as_bytes());
    let client_final = format!("{client_final_bare},p={}", B64.encode(proof));
    sasl_auth_round(stream, client_final.as_bytes()).await?;
    Ok(())
}

/// Escapa '=' e ',' no username conforme o SCRAM.
fn scram_escape(user: &str) -> String {
    user.replace('=', "=3D").replace(',', "=2C")
}

/// Extrai o valor de `key=` numa mensagem SCRAM (campos separados por vírgula).
fn scram_attr(msg: &str, key: char) -> Option<&str> {
    let pfx = format!("{key}=");
    msg.split(',').find_map(|kv| kv.strip_prefix(&pfx))
}

/// ClientProof = ClientKey XOR HMAC(StoredKey, AuthMessage). Monomorfizado por hash.
fn scram_client_proof(hash: ScramHash, pass: &[u8], salt: &[u8], iters: u32, auth: &[u8]) -> Vec<u8> {
    use hmac::{Hmac, Mac};
    use sha2::{Digest, Sha256, Sha512};

    macro_rules! flavor {
        ($H:ty) => {{
            let mut salted = vec![0u8; <$H as Digest>::output_size()];
            pbkdf2::pbkdf2_hmac::<$H>(pass, salt, iters, &mut salted);
            let hmac = |key: &[u8], msg: &[u8]| -> Vec<u8> {
                let mut m = <Hmac<$H>>::new_from_slice(key).expect("hmac key");
                m.update(msg);
                m.finalize().into_bytes().to_vec()
            };
            let client_key = hmac(&salted, b"Client Key");
            let stored_key = <$H as Digest>::digest(&client_key).to_vec();
            let client_sig = hmac(&stored_key, auth);
            client_key.iter().zip(&client_sig).map(|(a, b)| a ^ b).collect::<Vec<u8>>()
        }};
    }
    match hash {
        ScramHash::Sha256 => flavor!(Sha256),
        ScramHash::Sha512 => flavor!(Sha512),
    }
}

/* ------------------------- operações ACL ----------------------------- */

/// Lista todas as ACLs do cluster (DescribeAcls v1, filtro = ANY).
pub async fn describe_acls(target: &AdminTarget) -> Result<Vec<Acl>, EngineError> {
    let mut stream = connect(target).await?;
    let mut body = W::new();
    body.i8(1); // resource_type = ANY
    body.nullable_string(None); // resource_name_filter = any
    body.i8(1); // pattern_type_filter = ANY (v1+)
    body.nullable_string(None); // principal_filter = any
    body.nullable_string(None); // host_filter = any
    body.i8(1); // operation = ANY
    body.i8(1); // permission_type = ANY
    let resp = call(stream.as_mut(), API_DESCRIBE_ACLS, 1, 1, &body.0).await?;
    let mut r = R::new(&resp);
    let _throttle = r.i32();
    let err = r.i16().ok_or_else(|| conn_err("DescribeAcls truncado"))?;
    let msg = r.string().unwrap_or_default();
    if err != 0 {
        return Err(broker_error("DescribeAcls", err, &msg));
    }
    let n = r.i32().ok_or_else(|| conn_err("DescribeAcls: sem recursos"))?.max(0);
    let mut out = Vec::new();
    for _ in 0..n {
        let rtype = r.i8().ok_or_else(|| conn_err("recurso truncado"))?;
        let rname = r.string().ok_or_else(|| conn_err("recurso truncado"))?;
        let pattern = r.i8().ok_or_else(|| conn_err("recurso truncado"))?; // v1+
        let m = r.i32().ok_or_else(|| conn_err("recurso truncado"))?.max(0);
        for _ in 0..m {
            let principal = r.string().ok_or_else(|| conn_err("acl truncada"))?;
            let host = r.string().ok_or_else(|| conn_err("acl truncada"))?;
            let operation = r.i8().ok_or_else(|| conn_err("acl truncada"))?;
            let permission = r.i8().ok_or_else(|| conn_err("acl truncada"))?;
            out.push(Acl {
                principal,
                host,
                resource_type: res_name(rtype),
                resource_name: rname.clone(),
                pattern: pattern_name(pattern),
                operation: op_name(operation),
                permission: perm_name(permission),
            });
        }
    }
    Ok(out)
}

/// Cria uma ACL (CreateAcls v1). Erros por-criação são reportados.
pub async fn create_acl(target: &AdminTarget, spec: &AclSpec) -> Result<(), EngineError> {
    let mut stream = connect(target).await?;
    let mut body = W::new();
    body.i32(1); // 1 criação
    body.i8(spec.resource_type);
    body.string(&spec.resource_name);
    body.i8(spec.pattern_type); // v1+
    body.string(&spec.principal);
    body.string(&spec.host);
    body.i8(spec.operation);
    body.i8(spec.permission);
    let resp = call(stream.as_mut(), API_CREATE_ACLS, 1, 2, &body.0).await?;
    let mut r = R::new(&resp);
    let _throttle = r.i32();
    let n = r.i32().ok_or_else(|| conn_err("CreateAcls truncado"))?.max(0);
    for _ in 0..n {
        let err = r.i16().ok_or_else(|| conn_err("truncated result"))?;
        let msg = r.string().unwrap_or_default();
        if err != 0 {
            return Err(broker_error("CreateAcls", err, &msg));
        }
    }
    Ok(())
}

/// Revoga ACLs que casam com o filtro (DeleteAcls v1); devolve as removidas.
pub async fn delete_acls(target: &AdminTarget, spec: &AclSpec) -> Result<Vec<Acl>, EngineError> {
    let mut stream = connect(target).await?;
    let mut body = W::new();
    body.i32(1); // 1 filtro
    body.i8(spec.resource_type);
    body.nullable_string(Some(&spec.resource_name));
    body.i8(spec.pattern_type); // v1+
    body.nullable_string(Some(&spec.principal));
    body.nullable_string(Some(&spec.host));
    body.i8(spec.operation);
    body.i8(spec.permission);
    let resp = call(stream.as_mut(), API_DELETE_ACLS, 1, 3, &body.0).await?;
    let mut r = R::new(&resp);
    let _throttle = r.i32();
    let nf = r.i32().ok_or_else(|| conn_err("DeleteAcls truncado"))?.max(0);
    let mut removed = Vec::new();
    for _ in 0..nf {
        let ferr = r.i16().ok_or_else(|| conn_err("filtro truncado"))?;
        let fmsg = r.string().unwrap_or_default();
        if ferr != 0 {
            return Err(broker_error("DeleteAcls", ferr, &fmsg));
        }
        let m = r.i32().ok_or_else(|| conn_err("filtro truncado"))?.max(0);
        for _ in 0..m {
            let err = r.i16().ok_or_else(|| conn_err("acl removida truncada"))?;
            let _msg = r.string();
            let rtype = r.i8().ok_or_else(|| conn_err("acl removida truncada"))?;
            let rname = r.string().ok_or_else(|| conn_err("acl removida truncada"))?;
            let pattern = r.i8().ok_or_else(|| conn_err("acl removida truncada"))?; // v1+
            let principal = r.string().ok_or_else(|| conn_err("acl removida truncada"))?;
            let host = r.string().ok_or_else(|| conn_err("acl removida truncada"))?;
            let operation = r.i8().ok_or_else(|| conn_err("acl removida truncada"))?;
            let permission = r.i8().ok_or_else(|| conn_err("acl removida truncada"))?;
            if err == 0 {
                removed.push(Acl {
                    principal,
                    host,
                    resource_type: res_name(rtype),
                    resource_name: rname,
                    pattern: pattern_name(pattern),
                    operation: op_name(operation),
                    permission: perm_name(permission),
                });
            }
        }
    }
    Ok(removed)
}

/// Mensagem amigável a partir do código de erro do broker.
fn broker_error(what: &str, code: i16, msg: &str) -> EngineError {
    let hint = match code {
        54 => " (authorization is off in the cluster: enable kafka_enable_authorization)",
        58 => " (unsupported security feature)",
        29 | 30 | 31 => " (no permission — the current principal can't manage ACLs)",
        _ => "",
    };
    EngineError::Query(format!(
        "{what} failed (code {code}{}){}",
        if msg.is_empty() { String::new() } else { format!(", {msg}") },
        hint
    ))
}

/* ------------------------- metadata de cluster ----------------------- */

#[derive(Debug, Clone)]
pub struct Broker {
    pub node_id: i32,
    pub host: String,
    pub port: i32,
    pub rack: String,
}

#[derive(Debug, Clone)]
pub struct PartitionMeta {
    pub partition: i32,
    pub leader: i32,
    pub replicas: Vec<i32>,
    pub isr: Vec<i32>,
}

#[derive(Debug, Clone)]
pub struct TopicMeta {
    pub name: String,
    pub internal: bool,
    pub partitions: Vec<PartitionMeta>,
}

impl TopicMeta {
    /// Fator de replicação = nº de réplicas da 1ª partição (0 se não houver).
    pub fn replication_factor(&self) -> usize {
        self.partitions.first().map(|p| p.replicas.len()).unwrap_or(0)
    }
    /// Partições sub-replicadas: ISR menor que o conjunto de réplicas.
    pub fn under_replicated(&self) -> usize {
        self.partitions.iter().filter(|p| p.isr.len() < p.replicas.len()).count()
    }
}

#[derive(Debug, Clone)]
pub struct ClusterMeta {
    pub brokers: Vec<Broker>,
    pub controller_id: i32,
    pub topics: Vec<TopicMeta>,
}

impl ClusterMeta {
    pub fn partition_count(&self) -> usize {
        self.topics.iter().map(|t| t.partitions.len()).sum()
    }
    pub fn under_replicated(&self) -> usize {
        self.topics.iter().map(|t| t.under_replicated()).sum()
    }
    /// Só os tópicos "de usuário" (exclui internos como __consumer_offsets).
    pub fn user_topics(&self) -> impl Iterator<Item = &TopicMeta> {
        self.topics.iter().filter(|t| !t.internal && !t.name.starts_with("__"))
    }
}

/// Lê um array de i32 (len i32 seguido dos elementos).
fn read_i32_array(r: &mut R) -> Option<Vec<i32>> {
    let n = r.i32()?;
    if n < 0 {
        return Some(Vec::new());
    }
    let mut out = Vec::with_capacity(n as usize);
    for _ in 0..n {
        out.push(r.i32()?);
    }
    Some(out)
}

/// Metadata do cluster (brokers + tópicos com réplicas/ISR) via Metadata v1.
pub async fn cluster_metadata(target: &AdminTarget) -> Result<ClusterMeta, EngineError> {
    let mut stream = connect(target).await?;
    // v1: array de tópicos = null (-1) → todos os tópicos.
    let mut body = W::new();
    body.i32(-1);
    let resp = call(stream.as_mut(), API_METADATA, 1, 10, &body.0).await?;
    let mut r = R::new(&resp);

    // brokers
    let nb = r.i32().ok_or_else(|| conn_err("Metadata: brokers truncado"))?.max(0);
    let mut brokers = Vec::new();
    for _ in 0..nb {
        let node_id = r.i32().ok_or_else(|| conn_err("broker truncado"))?;
        let host = r.string().ok_or_else(|| conn_err("broker truncado"))?;
        let port = r.i32().ok_or_else(|| conn_err("broker truncado"))?;
        let rack = r.string().unwrap_or_default(); // v1 nullable
        brokers.push(Broker { node_id, host, port, rack });
    }
    let controller_id = r.i32().ok_or_else(|| conn_err("Metadata: controller truncado"))?;

    // topics
    let nt = r.i32().ok_or_else(|| conn_err("Metadata: topics truncado"))?.max(0);
    let mut topics = Vec::new();
    for _ in 0..nt {
        let _err = r.i16().ok_or_else(|| conn_err("topic truncado"))?;
        let name = r.string().ok_or_else(|| conn_err("topic truncado"))?;
        let internal = r.i8().ok_or_else(|| conn_err("topic truncado"))? != 0; // v1
        let np = r.i32().ok_or_else(|| conn_err("topic truncado"))?.max(0);
        let mut partitions = Vec::new();
        for _ in 0..np {
            let _perr = r.i16().ok_or_else(|| conn_err("truncated partition"))?;
            let partition = r.i32().ok_or_else(|| conn_err("truncated partition"))?;
            let leader = r.i32().ok_or_else(|| conn_err("truncated partition"))?;
            let replicas = read_i32_array(&mut r).ok_or_else(|| conn_err("truncated replicas"))?;
            let isr = read_i32_array(&mut r).ok_or_else(|| conn_err("isr truncado"))?;
            partitions.push(PartitionMeta { partition, leader, replicas, isr });
        }
        topics.push(TopicMeta { name, internal, partitions });
    }
    Ok(ClusterMeta { brokers, controller_id, topics })
}

/* ------------------------- DSL: grant/revoke ------------------------- */

/// Normaliza o principal: aceita "app" → "User:app".
fn normalize_principal(p: &str) -> String {
    if p.contains(':') {
        p.to_string()
    } else {
        format!("User:{p}")
    }
}

/// Interpreta `grant`/`revoke <principal> <op> on <tipo> <nome> [allow|deny]
/// [host <h>] [pattern literal|prefixed]` para um AclSpec.
pub fn parse_acl_spec(tokens: &[&str]) -> Result<AclSpec, EngineError> {
    // tokens já sem o verbo (grant/revoke).
    let usage = "usage: grant|revoke <principal> <operation> on <topic|group|cluster|txid> <name> [allow|deny] [host <h>] [pattern literal|prefixed]";
    let principal = tokens.first().ok_or_else(|| query_err(usage))?;
    let operation = tokens.get(1).ok_or_else(|| query_err(usage))?;
    // "on" opcional na posição 2.
    let mut idx = 2;
    if tokens.get(idx).map(|s| s.eq_ignore_ascii_case("on")) == Some(true) {
        idx += 1;
    }
    let rtype_s = tokens.get(idx).ok_or_else(|| query_err(usage))?;
    let op = op_code(operation)
        .ok_or_else(|| query_err(format!("invalid operation: {operation}")))?;
    let rtype = res_code(rtype_s)
        .ok_or_else(|| query_err(format!("invalid resource type: {rtype_s}")))?;
    idx += 1;
    // nome: obrigatório, exceto CLUSTER (usa "kafka-cluster").
    let resource_name = if rtype == 4 {
        tokens.get(idx).map(|s| s.to_string()).unwrap_or_else(|| "kafka-cluster".into())
    } else {
        tokens
            .get(idx)
            .map(|s| s.trim_matches(['"', '\'', '`']).to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| query_err(format!("missing the {rtype_s} name")))?
    };
    if rtype != 4 {
        idx += 1;
    } else if tokens.get(idx).is_some() {
        idx += 1;
    }

    // opções: permissão (allow/deny), host <h>, pattern <t>.
    let mut permission = 3i8; // ALLOW por padrão
    let mut host = "*".to_string();
    let mut pattern = 3i8; // LITERAL por padrão
    while idx < tokens.len() {
        let tok = tokens[idx];
        if let Some(p) = perm_code(tok) {
            permission = p;
            idx += 1;
        } else if tok.eq_ignore_ascii_case("host") {
            host = tokens.get(idx + 1).map(|s| s.to_string()).unwrap_or_else(|| "*".into());
            idx += 2;
        } else if tok.eq_ignore_ascii_case("pattern") {
            if let Some(pt) = tokens.get(idx + 1).and_then(|s| pattern_code(s)) {
                pattern = pt;
            }
            idx += 2;
        } else {
            return Err(query_err(format!("token inesperado: {tok}. {usage}")));
        }
    }

    Ok(AclSpec {
        resource_type: rtype,
        resource_name,
        pattern_type: pattern,
        principal: normalize_principal(principal),
        host,
        operation: op,
        permission,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_grant_basico() {
        let toks = ["User:app", "read", "on", "topic", "pedidos"];
        let s = parse_acl_spec(&toks).unwrap();
        assert_eq!(s.resource_type, 2); // TOPIC
        assert_eq!(s.resource_name, "pedidos");
        assert_eq!(s.operation, 3); // READ
        assert_eq!(s.permission, 3); // ALLOW
        assert_eq!(s.pattern_type, 3); // LITERAL
        assert_eq!(s.principal, "User:app");
        assert_eq!(s.host, "*");
    }

    #[test]
    fn parse_prefixa_principal_e_opcoes() {
        let toks = ["ana", "write", "group", "consumers", "deny", "host", "10.0.0.1", "pattern", "prefixed"];
        let s = parse_acl_spec(&toks).unwrap();
        assert_eq!(s.principal, "User:ana");
        assert_eq!(s.resource_type, 3); // GROUP
        assert_eq!(s.operation, 4); // WRITE
        assert_eq!(s.permission, 2); // DENY
        assert_eq!(s.host, "10.0.0.1");
        assert_eq!(s.pattern_type, 4); // PREFIXED
    }

    #[test]
    fn parse_cluster_usa_nome_padrao() {
        let toks = ["admin", "all", "on", "cluster"];
        let s = parse_acl_spec(&toks).unwrap();
        assert_eq!(s.resource_type, 4);
        assert_eq!(s.resource_name, "kafka-cluster");
        assert_eq!(s.operation, 2); // ALL
    }

    #[test]
    fn operacao_invalida_falha() {
        let toks = ["app", "voar", "on", "topic", "x"];
        assert!(parse_acl_spec(&toks).is_err());
    }
}
