// Driver Kafka pela via oficial (SessionManager): connect + topics + consume.
// Requer os clusters de teste (19092 plain · 29092 SASL+ACL · 39092 SASL_SSL):
//   scripts/kafka-test/up.sh        (sobe, cria admin/admin-secret e aquece)
//   scripts/kafka-test/up.sh down   (remove)
// A 9092 pode estar ocupada no host — os testes nunca a usam.

use std::collections::BTreeMap;

use beltran_lib::engine::session::SessionManager;
use beltran_lib::engine::types::{ConnectionProfile, DriverKind, TlsMode};

fn kafka_profile() -> ConnectionProfile {
    ConnectionProfile {
        driver: DriverKind::Kafka,
        host: "127.0.0.1".into(),
        port: 19092,
        user: String::new(),
        password: String::new(),
        database: None,
        tls: TlsMode::Disable,
        ssh: None,
        options: Default::default(),
        read_only: false,
    }
}

/// Perfil para o cluster com AUTORIZAÇÃO + SASL ligados (ACLs), na porta 29092.
/// Sobe um Redpanda com enable_sasl=true, kafka_enable_authorization=true,
/// sasl_mechanisms=[SCRAM,PLAIN], superusers=[admin] e o usuário admin
/// (admin-secret) criado via Admin API. O cliente autentica SASL PLAIN.
fn kafka_acl_profile() -> ConnectionProfile {
    let mut options = std::collections::HashMap::new();
    options.insert("security".to_string(), "SASL_PLAINTEXT".to_string());
    options.insert("saslMechanism".to_string(), "PLAIN".to_string());
    ConnectionProfile {
        port: 29092,
        user: "admin".into(),
        password: "admin-secret".into(),
        options,
        ..kafka_profile()
    }
}

/// Perfil SASL_SSL (TLS + SCRAM) para o cluster TLS na 39092 (cert autoassinado).
fn kafka_tls_profile() -> ConnectionProfile {
    let mut options = std::collections::HashMap::new();
    options.insert("security".to_string(), "SASL_SSL".to_string());
    options.insert("saslMechanism".to_string(), "SCRAM-SHA-256".to_string());
    ConnectionProfile {
        port: 39092,
        user: "admin".into(),
        password: "admin-secret".into(),
        tls: TlsMode::Require,
        options,
        ..kafka_profile()
    }
}

/// Produz `n` mensagens num tópico via rskafka direto (setup do teste).
async fn seed(topic: &str, n: usize) {
    use chrono::Utc;
    use rskafka::client::partition::{Compression, UnknownTopicHandling};
    use rskafka::client::ClientBuilder;
    use rskafka::record::Record;

    let client = ClientBuilder::new(vec!["127.0.0.1:19092".into()]).build().await.expect("connect");
    let _ = client.controller_client().unwrap().create_topic(topic, 1, 1, 5_000).await;
    let pc = client
        .partition_client(topic, 0, UnknownTopicHandling::Retry)
        .await
        .expect("partition");
    for i in 0..n {
        let rec = Record {
            key: Some(format!("k{i}").into_bytes()),
            value: Some(format!("valor {i}").into_bytes()),
            headers: BTreeMap::from([("origem".to_string(), b"seed".to_vec())]),
            timestamp: Utc::now(),
        };
        pc.produce(vec![rec], Compression::NoCompression).await.expect("produce");
    }
}

#[tokio::test]
async fn kafka_topics_and_consume() {
    let topic = "beltran_driver";
    seed(topic, 5).await;

    let mgr = SessionManager::default();
    let id = mgr.create_session(kafka_profile()).await.expect("connect");

    // topics lista o tópico com contagem de partições.
    let out = mgr.execute(&id, "topics".into(), 1000).await.expect("topics");
    let rs = &out.result_sets[0];
    assert_eq!(rs.columns[0].name, "topic");
    let names: Vec<&str> = rs.rows.iter().filter_map(|r| r[0].as_str()).collect();
    assert!(names.contains(&topic), "tópicos: {names:?}");

    // consume traz as mensagens com as colunas esperadas.
    let out = mgr
        .execute(&id, format!("consume {topic} from earliest limit 100"), 1000)
        .await
        .expect("consume");
    let rs = &out.result_sets[0];
    assert_eq!(
        rs.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
        vec!["partition", "offset", "timestamp", "key", "value", "headers"]
    );
    assert!(rs.rows.len() >= 5, "esperava >=5 mensagens, veio {}", rs.rows.len());
    // value e headers decodificados.
    let last = rs.rows.last().unwrap();
    assert!(last[4].as_str().unwrap_or("").starts_with("valor "), "value: {:?}", last[4]);
    assert!(last[5].as_str().unwrap_or("").contains("origem"), "headers: {:?}", last[5]);
}

/* ------------------ Schema Registry — autenticação ------------------ */

/// Mock HTTP mínimo do registry: responde 200 com uma lista de subjects
/// somente se a requisição trouxer o cabeçalho `Authorization`; senão 401.
/// Atende `atende` conexões e encerra. Devolve a porta escolhida.
fn spawn_auth_registry(atende: usize) -> u16 {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for _ in 0..atende {
            let Ok((mut stream, _)) = listener.accept() else { break };
            let mut buf = [0u8; 2048];
            let n = stream.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]).to_lowercase();
            let autorizado = req.contains("authorization:");
            let body = if autorizado { "[\"beltran-value\"]" } else { "{\"error\":401}" };
            let status = if autorizado { "200 OK" } else { "401 Unauthorized" };
            let resp = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        }
    });
    port
}

#[tokio::test]
async fn kafka_schema_registry_basic_auth() {
    // Registry mock exigindo Authorization; duas chamadas (com e sem auth).
    let port = spawn_auth_registry(2);
    let base = format!("http://127.0.0.1:{port}");

    // (1) Com usuário/senha → o driver envia Basic auth → subjects OK.
    let mut opts = std::collections::HashMap::new();
    opts.insert("schemaRegistryUrl".to_string(), base.clone());
    opts.insert("schemaRegistryUser".to_string(), "ak".to_string());
    opts.insert("schemaRegistryPassword".to_string(), "secret".to_string());
    let mgr = SessionManager::default();
    let sid = mgr
        .create_session(ConnectionProfile { options: opts, ..kafka_profile() })
        .await
        .expect("connect");
    let out = mgr.execute(&sid, "schemas".into(), 100).await.expect("schemas autenticado");
    let names: Vec<&str> = out.result_sets[0].rows.iter().filter_map(|r| r[0].as_str()).collect();
    assert!(names.contains(&"beltran-value"), "subjects: {names:?}");

    // (2) Sem credenciais → sem cabeçalho → registry devolve 401 → erro claro.
    let mut opts2 = std::collections::HashMap::new();
    opts2.insert("schemaRegistryUrl".to_string(), base);
    let sid2 = mgr
        .create_session(ConnectionProfile { options: opts2, ..kafka_profile() })
        .await
        .expect("connect");
    let err = mgr.execute(&sid2, "schemas".into(), 100).await.expect_err("deveria falhar sem auth");
    assert!(err.to_string().contains("authentication refused"), "erro: {err}");
}

/* ---------------------- Schema Registry (Avro) ---------------------- */

fn kafka_profile_with_registry() -> ConnectionProfile {
    let mut options = std::collections::HashMap::new();
    options.insert("schemaRegistryUrl".to_string(), "http://127.0.0.1:18081".to_string());
    ConnectionProfile { options, ..kafka_profile() }
}

/// Registra um schema Avro via HTTP (curl) e devolve o id atribuído.
fn register_avro(subject: &str, schema_json: &str) -> u32 {
    let payload = serde_json::json!({ "schema": schema_json, "schemaType": "AVRO" }).to_string();
    let out = std::process::Command::new("curl")
        .args([
            "-s", "-X", "POST",
            "-H", "Content-Type: application/vnd.schemaregistry.v1+json",
            "--data-binary", &payload,
            &format!("http://127.0.0.1:18081/subjects/{subject}/versions"),
        ])
        .output()
        .expect("curl");
    let resp: serde_json::Value = serde_json::from_slice(&out.stdout)
        .unwrap_or_else(|_| panic!("registro falhou: {}", String::from_utf8_lossy(&out.stdout)));
    resp["id"].as_u64().expect("id no registro") as u32
}

async fn produce_wire(topic: &str, value: Vec<u8>) {
    use chrono::Utc;
    use rskafka::client::partition::{Compression, UnknownTopicHandling};
    use rskafka::client::ClientBuilder;
    use rskafka::record::Record;
    let client = ClientBuilder::new(vec!["127.0.0.1:19092".into()]).build().await.unwrap();
    let _ = client.controller_client().unwrap().create_topic(topic, 1, 1, 5_000).await;
    let pc = client.partition_client(topic, 0, UnknownTopicHandling::Retry).await.unwrap();
    pc.produce(
        vec![Record { key: None, value: Some(value), headers: BTreeMap::new(), timestamp: Utc::now() }],
        Compression::NoCompression,
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn kafka_schema_registry_avro_decode() {
    use apache_avro::types::Record as AvroRecord;
    use apache_avro::Schema as AvroSchema;

    let schema_json =
        r#"{"type":"record","name":"Person","fields":[{"name":"id","type":"long"},{"name":"name","type":"string"}]}"#;
    let topic = "beltran_avro";
    let id = register_avro(&format!("{topic}-value"), schema_json);

    // Codifica um registro Avro e monta o wire format: [0][id BE][payload].
    let schema = AvroSchema::parse_str(schema_json).unwrap();
    let mut rec = AvroRecord::new(&schema).unwrap();
    rec.put("id", 7i64);
    rec.put("name", "Ana");
    let encoded = apache_avro::to_avro_datum(&schema, rec).unwrap();
    let mut wire = vec![0u8];
    wire.extend_from_slice(&id.to_be_bytes());
    wire.extend_from_slice(&encoded);
    produce_wire(topic, wire).await;

    let mgr = SessionManager::default();
    let sid = mgr.create_session(kafka_profile_with_registry()).await.expect("connect");

    // schemas lista o subject registrado.
    let subs = mgr.execute(&sid, "schemas".into(), 100).await.expect("schemas");
    let names: Vec<&str> = subs.result_sets[0].rows.iter().filter_map(|r| r[0].as_str()).collect();
    assert!(names.iter().any(|s| s.contains(topic)), "subjects: {names:?}");

    // consume decodifica o Avro para JSON, com a coluna "schema".
    let out = mgr
        .execute(&sid, format!("consume {topic} from earliest limit 50"), 100)
        .await
        .expect("consume");
    let rs = &out.result_sets[0];
    assert!(rs.columns.iter().any(|c| c.name == "schema"), "faltou coluna schema");
    let val_idx = rs.columns.iter().position(|c| c.name == "value").unwrap();
    let ok = rs.rows.iter().any(|r| {
        let v = r[val_idx].as_str().unwrap_or("");
        v.contains("\"name\":\"Ana\"") && v.contains("\"id\":7")
    });
    assert!(ok, "esperava JSON decodificado com id/name, colunas={:?}", rs.rows.last());
}

#[tokio::test]
async fn kafka_produce_then_consume() {
    let topic = "beltran_produce";
    let mgr = SessionManager::default();
    let sid = mgr.create_session(kafka_profile()).await.expect("connect");
    // garante o tópico
    let _ = mgr.execute(&sid, format!("produce {topic} value primeira"), 10).await;

    let marker = format!("msg-{}", std::process::id());
    let out = mgr
        .execute(&sid, format!("produce {topic} key k1 value {marker}"), 10)
        .await
        .expect("produce");
    let rs = &out.result_sets[0];
    assert_eq!(rs.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), vec!["topic", "partition", "offset"]);
    assert_eq!(rs.rows[0][0].as_str(), Some(topic));
    assert_eq!(out.result_sets[0].affected_rows, Some(1));

    // consome de volta e encontra a mensagem produzida.
    let c = mgr
        .execute(&sid, format!("consume {topic} from earliest limit 200"), 500)
        .await
        .expect("consume");
    let crs = &c.result_sets[0];
    let val_idx = crs.columns.iter().position(|c| c.name == "value").unwrap();
    let key_idx = crs.columns.iter().position(|c| c.name == "key").unwrap();
    let found = crs.rows.iter().any(|r| {
        r[val_idx].as_str() == Some(marker.as_str()) && r[key_idx].as_str() == Some("k1")
    });
    assert!(found, "não encontrou a mensagem produzida ({marker})");
}

#[tokio::test]
async fn kafka_consumer_groups_and_lag() {
    use chrono::Utc;
    use rskafka::client::partition::{Compression, UnknownTopicHandling};
    use rskafka::client::ClientBuilder;
    use rskafka::record::Record;

    let topic = "beltran_group";
    let group = "beltran-testgroup";
    let committed: i64 = 2;

    let mgr = SessionManager::default();
    let sid = mgr.create_session(kafka_profile()).await.expect("connect");
    // Produz 5 mensagens no tópico (partição 0) → log_end alto → lag > 0.
    for i in 0..5 {
        mgr.execute(&sid, format!("produce {topic} value m{i}"), 10).await.expect("produce");
    }

    // Fabrica um commit de offset direto no __consumer_offsets (protocolo Kafka),
    // em vez de depender de um consumer client. O nosso decoder lê TODAS as
    // partições, então produzir na 0 basta.
    fn kstring(s: &str) -> Vec<u8> {
        let mut o = (s.len() as i16).to_be_bytes().to_vec();
        o.extend_from_slice(s.as_bytes());
        o
    }
    // OffsetKey v1: version, group, topic, partition
    let mut key = 1i16.to_be_bytes().to_vec();
    key.extend(kstring(group));
    key.extend(kstring(topic));
    key.extend(0i32.to_be_bytes());
    // OffsetCommitValue v3: version, offset, leaderEpoch, metadata, commitTimestamp
    let mut val = 3i16.to_be_bytes().to_vec();
    val.extend(committed.to_be_bytes());
    val.extend((-1i32).to_be_bytes());
    val.extend(kstring(""));
    val.extend(0i64.to_be_bytes());

    let client = ClientBuilder::new(vec!["127.0.0.1:19092".into()]).build().await.unwrap();
    let pc = client
        .partition_client("__consumer_offsets", 0, UnknownTopicHandling::Retry)
        .await
        .expect("__consumer_offsets partition");
    pc.produce(
        vec![Record { key: Some(key), value: Some(val), headers: BTreeMap::new(), timestamp: Utc::now() }],
        Compression::NoCompression,
    )
    .await
    .expect("commit sintético");

    // groups lista o grupo.
    let g = mgr.execute(&sid, "groups".into(), 500).await.expect("groups");
    let names: Vec<&str> = g.result_sets[0].rows.iter().filter_map(|r| r[0].as_str()).collect();
    assert!(names.contains(&group), "grupos: {names:?}");

    // lag: committed=2, log_end>=5 → lag = log_end - 2.
    let l = mgr.execute(&sid, format!("lag {group}"), 500).await.expect("lag");
    let lrs = &l.result_sets[0];
    assert_eq!(
        lrs.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
        vec!["topic", "partition", "committed", "log_end", "lag"]
    );
    let row = lrs.rows.iter().find(|r| r[0].as_str() == Some(topic)).expect("linha do tópico");
    assert_eq!(row[2].as_str(), Some("2"), "committed");
    let end: i64 = row[3].as_str().unwrap().parse().unwrap();
    let lag: i64 = row[4].as_str().unwrap().parse().unwrap();
    assert!(end >= 5, "log_end deveria ser >= 5, veio {end}");
    assert_eq!(lag, end - committed, "lag = log_end - committed");
}

/* ---------------------- Monitor de brokers -------------------------- */

/// Metadata do cluster via protocolo cru: `brokers` e `cluster` (KPIs) e o
/// `lag` sem grupo (resumo). Contra o cluster plaintext (19092).
#[tokio::test]
async fn kafka_monitor_brokers_cluster_lag() {
    let mgr = SessionManager::default();
    let sid = mgr.create_session(kafka_profile()).await.expect("connect");
    // garante ao menos um tópico de usuário
    let _ = mgr.execute(&sid, "produce mon_topic value oi".into(), 10).await;

    // brokers: pelo menos 1, com o controller marcado.
    let b = mgr.execute(&sid, "brokers".into(), 100).await.expect("brokers");
    let brs = &b.result_sets[0];
    assert_eq!(
        brs.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
        vec!["id", "host", "port", "rack", "role"]
    );
    assert!(!brs.rows.is_empty(), "deveria listar ao menos 1 broker");
    assert!(
        brs.rows.iter().any(|r| r[4].as_str() == Some("controller")),
        "algum broker deveria ser o controller"
    );

    // cluster: KPIs com Brokers e Tópicos.
    let c = mgr.execute(&sid, "cluster".into(), 100).await.expect("cluster");
    let crs = &c.result_sets[0];
    assert_eq!(
        crs.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
        vec!["metric", "value"]
    );
    let get = |m: &str| -> Option<i64> {
        crs.rows.iter().find(|r| r[0].as_str() == Some(m)).and_then(|r| r[1].as_str()?.parse().ok())
    };
    assert!(get("Brokers").unwrap_or(0) >= 1, "Brokers >= 1");
    assert!(get("Topics").unwrap_or(0) >= 1, "Topics >= 1");
    assert!(get("Partitions").unwrap_or(0) >= 1, "Partitions >= 1");
    assert!(get("Under-replicated").is_some(), "KPI Under-replicated presente");

    // lag (sem grupo): resumo por grupo, colunas certas.
    let l = mgr.execute(&sid, "lag".into(), 500).await.expect("lag-all");
    let lrs = &l.result_sets[0];
    assert_eq!(
        lrs.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
        vec!["consumer group", "topics", "partitions", "lag_total", "status"]
    );
}

/// SASL_SSL de ponta a ponta: o driver rskafka fala por cima do TLS (`topics`)
/// e o admin protocol também (`brokers`), na mesma conexão SASL_SSL/SCRAM.
#[tokio::test]
async fn kafka_sasl_ssl_driver_e_admin() {
    let mgr = SessionManager::default();
    let sid = mgr.create_session(kafka_tls_profile()).await.expect("connect SASL_SSL");

    // rskafka sobre TLS: metadata (list de tópicos) sem erro.
    let t = mgr.execute(&sid, "topics".into(), 100).await.expect("topics sobre TLS");
    assert_eq!(t.result_sets[0].columns[0].name, "topic");

    // admin protocol sobre TLS: brokers com o controller marcado.
    let b = mgr.execute(&sid, "brokers".into(), 100).await.expect("brokers sobre TLS");
    assert!(
        b.result_sets[0].rows.iter().any(|r| r[4].as_str() == Some("controller")),
        "brokers sobre TLS deveria marcar o controller"
    );
}

/* -------------------------- ACLs ao vivo ---------------------------- */

/// Round-trip real do admin protocol de ACLs (DescribeAcls/CreateAcls/DeleteAcls
/// falados na mão): grant → acls → revoke, contra o cluster com authz (29092).
#[tokio::test]
async fn kafka_acls_grant_list_revoke() {
    let mgr = SessionManager::default();
    let sid = mgr.create_session(kafka_acl_profile()).await.expect("connect (29092 com authz?)");

    // Limpa qualquer resíduo do principal de teste.
    let _ = mgr.execute(&sid, "revoke User:beltran-app read on topic pedidos".into(), 100).await;

    // grant: cria a ACL e devolve a linha criada.
    let g = mgr
        .execute(&sid, "grant User:beltran-app read on topic pedidos".into(), 100)
        .await
        .expect("grant");
    let grs = &g.result_sets[0];
    assert_eq!(
        grs.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
        vec!["principal", "host", "type", "resource", "pattern", "operation", "permission"]
    );
    assert_eq!(grs.affected_rows, Some(1), "grant deveria afetar 1");
    assert_eq!(grs.rows[0][0].as_str(), Some("User:beltran-app"));
    assert_eq!(grs.rows[0][3].as_str(), Some("pedidos"));
    assert_eq!(grs.rows[0][5].as_str(), Some("READ"));
    assert_eq!(grs.rows[0][6].as_str(), Some("ALLOW"));

    // acls: a ACL recém-criada aparece na lista do cluster.
    let a = mgr.execute(&sid, "acls".into(), 500).await.expect("acls");
    let ars = &a.result_sets[0];
    let found = ars.rows.iter().any(|r| {
        r[0].as_str() == Some("User:beltran-app")
            && r[3].as_str() == Some("pedidos")
            && r[5].as_str() == Some("READ")
    });
    assert!(found, "a ACL criada deveria aparecer em `acls`: {:?}", ars.rows);

    // revoke: remove e devolve a ACL removida.
    let rev = mgr
        .execute(&sid, "revoke User:beltran-app read on topic pedidos".into(), 100)
        .await
        .expect("revoke");
    let rrs = &rev.result_sets[0];
    assert_eq!(rrs.affected_rows, Some(1), "revoke deveria remover 1");
    assert_eq!(rrs.rows[0][0].as_str(), Some("User:beltran-app"));

    // acls: já não aparece mais.
    let a2 = mgr.execute(&sid, "acls".into(), 500).await.expect("acls pós-revoke");
    let still = a2.result_sets[0]
        .rows
        .iter()
        .any(|r| r[0].as_str() == Some("User:beltran-app") && r[3].as_str() == Some("pedidos"));
    assert!(!still, "a ACL deveria ter sumido após revoke");
}
