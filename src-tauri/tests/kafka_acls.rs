// ACLs do Kafka pelo admin protocol cru — testado DIRETO (sem rskafka),
// isolando o protocolo de DescribeAcls/CreateAcls/DeleteAcls + SASL PLAIN.
//
// Requer um Redpanda com autorização + SASL em 127.0.0.1:29092 (superuser
// admin/admin-secret). O listener precisa de authentication_method=sasl no
// node config (o dev-container reescreve o yaml, então passe por --set), e as
// configs de cluster (enable_sasl etc.) via .bootstrap.yaml. Setup:
//
//   printf 'enable_sasl: true\nkafka_enable_authorization: true\nsuperusers:\n  - admin\nsasl_mechanisms:\n  - SCRAM\n  - PLAIN\n' > /tmp/rp-bootstrap.yaml
//   docker run -d --name beltran-kafka-acl -p 29092:29092 \
//     -e RP_BOOTSTRAP_USER=admin:admin-secret:SCRAM-SHA-256 \
//     -v /tmp/rp-bootstrap.yaml:/etc/redpanda/.bootstrap.yaml:ro \
//     redpandadata/redpanda:latest redpanda start --mode dev-container --smp 1 \
//     --set 'redpanda.kafka_api[0].address=0.0.0.0' \
//     --set 'redpanda.kafka_api[0].port=29092' \
//     --set 'redpanda.kafka_api[0].name=internal' \
//     --set 'redpanda.kafka_api[0].authentication_method=sasl' \
//     --set 'redpanda.advertised_kafka_api[0].address=127.0.0.1' \
//     --set 'redpanda.advertised_kafka_api[0].port=29092' \
//     --set 'redpanda.advertised_kafka_api[0].name=internal'
//
// O teste SASL_SSL (acl_sasl_ssl_scram_lista) exige um SEGUNDO Redpanda com
// TLS em 127.0.0.1:39092. Gere um cert autoassinado e monte em /etc/redpanda/
// certs, repetindo o setup acima na porta 39092 e somando:
//   openssl req -x509 -newkey rsa:2048 -keyout certs/broker.key -out certs/broker.crt \
//     -days 3650 -nodes -subj '/CN=localhost' -addext 'subjectAltName=IP:127.0.0.1'
//   … -v "$PWD/certs:/etc/redpanda/certs:ro" …
//     --set 'redpanda.kafka_api_tls[0].name=internal' \
//     --set 'redpanda.kafka_api_tls[0].enabled=true' \
//     --set 'redpanda.kafka_api_tls[0].cert_file=/etc/redpanda/certs/broker.crt' \
//     --set 'redpanda.kafka_api_tls[0].key_file=/etc/redpanda/certs/broker.key' \
//     --set 'redpanda.kafka_api_tls[0].require_client_auth=false'
// Semeie a ACL: rpk security acl create --allow-principal User:tlsapp \
//   --operation read --topic segredos  (com -X tls.enabled=true -X tls.insecure_skip_verify=true).

use std::collections::HashMap;

use beltran_lib::engine::kafka_admin::{create_acl, delete_acls, describe_acls, parse_acl_spec, AdminTarget};
use beltran_lib::engine::types::{ConnectionProfile, DriverKind, TlsMode};

fn acl_target_mech(mechanism: &str) -> AdminTarget {
    let mut options = HashMap::new();
    options.insert("security".to_string(), "SASL_PLAINTEXT".to_string());
    options.insert("saslMechanism".to_string(), mechanism.to_string());
    let profile = ConnectionProfile {
        driver: DriverKind::Kafka,
        host: "127.0.0.1".into(),
        port: 29092,
        user: "admin".into(),
        password: "admin-secret".into(),
        database: None,
        tls: TlsMode::Disable,
        ssh: None,
        options,
        read_only: false,
    };
    AdminTarget::from_profile(&profile)
}

fn acl_target() -> AdminTarget {
    acl_target_mech("PLAIN")
}

/// SCRAM-SHA-256: o admin do cluster foi criado com esse mecanismo, então
/// autenticar e listar ACLs prova a implementação do SCRAM na mão.
#[tokio::test]
async fn acl_scram_sha256_autentica_e_lista() {
    let target = acl_target_mech("SCRAM-SHA-256");
    let acls = describe_acls(&target).await.expect("describe via SCRAM-SHA-256");
    // o cluster foi semeado com ACLs (User:app etc.) — a lista não deve falhar.
    // (pode estar vazia se ninguém semeou, mas a autenticação SCRAM tem de passar.)
    let _ = acls;
}

/// SASL_SSL (TLS + SCRAM) — o cenário de Kafka de nuvem. Cluster TLS na 39092
/// (cert autoassinado → tls=require). Deve listar a ACL semeada (User:tlsapp).
#[tokio::test]
async fn acl_sasl_ssl_scram_lista() {
    let mut options = HashMap::new();
    options.insert("security".to_string(), "SASL_SSL".to_string());
    options.insert("saslMechanism".to_string(), "SCRAM-SHA-256".to_string());
    let profile = ConnectionProfile {
        driver: DriverKind::Kafka,
        host: "127.0.0.1".into(),
        port: 39092,
        user: "admin".into(),
        password: "admin-secret".into(),
        database: None,
        tls: TlsMode::Require, // aceita o autoassinado
        ssh: None,
        options,
        read_only: false,
    };
    let target = AdminTarget::from_profile(&profile);
    let acls = describe_acls(&target).await.expect("describe via SASL_SSL/SCRAM");
    assert!(
        acls.iter().any(|a| a.principal == "User:tlsapp" && a.resource_name == "segredos"),
        "deveria listar a ACL semeada sobre TLS: {acls:?}"
    );
}

#[tokio::test]
async fn acl_grant_list_revoke_direto() {
    let target = acl_target();
    let spec = parse_acl_spec(&["User:beltran-direct", "read", "on", "topic", "pedidos"]).unwrap();

    // limpa resíduo
    let _ = delete_acls(&target, &spec).await;

    // cria
    create_acl(&target, &spec).await.expect("create_acl");

    // lista e encontra
    let acls = describe_acls(&target).await.expect("describe_acls");
    let found = acls.iter().any(|a| {
        a.principal == "User:beltran-direct" && a.resource_name == "pedidos" && a.operation == "READ"
    });
    assert!(found, "ACL criada deveria aparecer: {acls:?}");

    // revoga e confirma remoção
    let removed = delete_acls(&target, &spec).await.expect("delete_acls");
    assert_eq!(removed.len(), 1, "deveria remover 1");
    let acls2 = describe_acls(&target).await.expect("describe pós-revoke");
    assert!(
        !acls2.iter().any(|a| a.principal == "User:beltran-direct" && a.resource_name == "pedidos"),
        "ACL deveria ter sumido"
    );
}
