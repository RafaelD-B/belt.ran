// Integração: escrita do agente com aprovação num Gate de vários bancos. O pedido que chega ao app
// traz o BANCO escolhido pelo agente; só roda no banco certo e só se for aprovado.
// Requer o PostgreSQL do projeto (`osprey-pg`, 15432) com `scripts/demo-db/up.sh`.
// Um só teste: ele mexe na variável de ambiente da pasta de config (global ao processo).

use std::sync::Arc;
use std::time::Duration;

use beltran_lib::agent::approval;
use beltran_lib::agent::profiles::CONFIG_DIR_ENV;
use beltran_lib::agent::tools::Agent;
use serde_json::{json, Value};

async fn pg(db: &str, sql: &str) -> String {
    let out = std::process::Command::new("docker")
        .args(["exec", "-e", "PGPASSWORD=osprey", "osprey-pg", "psql", "-U", "postgres", "-d", db, "-At", "-c", sql])
        .output()
        .expect("docker");
    assert!(out.status.success(), "{sql}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

async fn wait_request(dir: &std::path::Path) -> approval::Request {
    for _ in 0..100 {
        if let Some(r) = approval::pending(dir).into_iter().next() {
            return r;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("nenhum pedido de aprovação chegou à fila");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pedido_de_aprovacao_leva_o_banco_e_so_escreve_no_certo() {
    pg("demo_rh", "drop table if exists zz_aprov; create table zz_aprov(id int, v text); insert into zz_aprov values (1,'a'),(2,'a'),(3,'a')").await;
    pg("demo_loja", "drop table if exists zz_aprov; create table zz_aprov(id int, v text); insert into zz_aprov values (1,'loja')").await;

    let dir = std::env::temp_dir().join(format!("beltran-agent-aprov-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::env::set_var(CONFIG_DIR_ENV, &dir);
    // Chave de assinatura das aprovações: de teste (não mexe no Keychain real).
    std::env::set_var("BELTRAN_APPROVAL_KEY", "teste-de-integracao");
    // usuário administrador SÓ neste teste (a escrita aprovada precisa de permissão no banco)
    std::fs::write(
        dir.join("gates.json"),
        r#"[{"id":"g-suporte","name":"suporte","driver":"postgres","host":"127.0.0.1","port":15432,"user":"postgres",
            "password":"osprey","database":"demo_loja","databases":["demo_rh"],"tls":"disable","writes":"approve"}]"#,
    )
    .unwrap();
    let agent = Arc::new(Agent::default());
    let adir = approval::dir().unwrap();
    let _ = std::fs::remove_dir_all(&adir);

    // 1) escrita em demo_rh: o pedido traz o banco; aprovada, roda NO demo_rh e não no demo_loja
    let a = agent.clone();
    let h = tokio::spawn(async move {
        a.call("query", &json!({"connection":"suporte","database":"demo_rh","query":"UPDATE zz_aprov SET v = 'b' WHERE id <= 2"}), "k1").await
    });
    let req = wait_request(&adir).await;
    assert_eq!(req.database.as_deref(), Some("demo_rh"), "o pedido tem de dizer em qual banco a escrita roda");
    assert_eq!(req.connection, "suporte");
    assert!(req.query.contains("UPDATE zz_aprov"));
    // a escrita AINDA não rodou (a pessoa não decidiu)
    assert_eq!(pg("demo_rh", "select count(*) from zz_aprov where v = 'b'").await, "0");
    approval::decide(&adir, &req.id, true).unwrap();
    let r: Value = h.await.unwrap().expect("resposta");
    assert_eq!(r["isError"], json!(false), "{r}");
    assert_eq!(pg("demo_rh", "select count(*) from zz_aprov where v = 'b'").await, "2", "aprovada: atualiza 2 linhas em demo_rh");
    assert_eq!(pg("demo_loja", "select v from zz_aprov").await, "loja", "o demo_loja não pode ter sido tocado");

    // 2) sem banco escolhido: o pedido não traz `database` (vale o do Gate)
    let a = agent.clone();
    let h = tokio::spawn(async move { a.call("query", &json!({"connection":"suporte","query":"UPDATE zz_aprov SET v = 'x'"}), "k2").await });
    let req = wait_request(&adir).await;
    assert!(req.database.is_none() || req.database.as_deref() == Some("demo_loja"), "{:?}", req.database);
    // 3) recusada: nada muda
    approval::decide(&adir, &req.id, false).unwrap();
    let r: Value = h.await.unwrap().expect("resposta");
    assert_eq!(r["isError"], json!(true));
    assert!(r["content"][0]["text"].as_str().unwrap().contains("denied"), "{r}");
    assert_eq!(pg("demo_loja", "select v from zz_aprov").await, "loja", "recusada: nada mudou");

    pg("demo_rh", "drop table zz_aprov").await;
    pg("demo_loja", "drop table zz_aprov").await;
    let _ = std::fs::remove_dir_all(&dir);
}
