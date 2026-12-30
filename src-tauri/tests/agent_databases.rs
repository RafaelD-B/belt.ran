// Integração: o agente (MCP) escolhe o banco de um Gate no PostgreSQL — `database` em query/describe,
// `list_databases`, lista de bancos permitidos, auditoria do banco e fechamento ao desligar o Gate.
// Requer o PostgreSQL do projeto com os bancos de demonstração:
//   docker run -d --name osprey-pg -e POSTGRES_PASSWORD=osprey -p 15432:5432 postgres:16-alpine
//   scripts/demo-db/up.sh        (cria demo_loja, demo_rh, demo_financeiro e o papel só-leitura demo_ro)
// Um só teste: ele mexe na variável de ambiente da pasta de config (global ao processo).

use beltran_lib::agent::profiles::CONFIG_DIR_ENV;
use beltran_lib::agent::tools::Agent;
use serde_json::{json, Value};

fn gate(extra: &str) -> String {
    format!(
        r#"[{{"id":"g-loja","name":"demo-loja","driver":"postgres","host":"127.0.0.1","port":15432,"user":"demo_ro",
            "password":"demo_ro","database":"demo_loja","tls":"disable"{extra}}}]"#
    )
}

async fn call(agent: &Agent, tool: &str, args: Value, n: u32) -> (bool, String) {
    let r = agent.call(tool, &args, &format!("k{n}")).await.expect("resposta");
    (r["isError"].as_bool().unwrap(), r["content"][0]["text"].as_str().unwrap().to_string())
}

fn first_cell(text: &str) -> String {
    let v: Value = serde_json::from_str(text).unwrap_or_else(|e| panic!("json inválido ({e}): {text}"));
    v["result_sets"][0]["rows"][0][0].as_str().unwrap().to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agente_escolhe_o_banco_do_gate_no_postgres() {
    let dir = std::env::temp_dir().join(format!("beltran-agent-db-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::env::set_var(CONFIG_DIR_ENV, &dir);
    std::fs::write(dir.join("gates.json"), gate(r#","databases":["demo_rh","demo_financeiro"]"#)).unwrap();
    let agent = Agent::default();
    let mut n = 0;
    let mut next = || {
        n += 1;
        n
    };

    // list_connections e list_databases mostram o que dá para escolher
    let (e, t) = call(&agent, "list_connections", json!({}), next()).await;
    assert!(!e, "{t}");
    let list: Value = serde_json::from_str(&t).unwrap();
    assert_eq!(list[0]["databases"], json!(["demo_loja", "demo_rh", "demo_financeiro"]));
    let (e, t) = call(&agent, "list_databases", json!({"connection":"demo-loja"}), next()).await;
    let ld: Value = serde_json::from_str(&t).unwrap();
    assert!(!e && ld["default"] == "demo_loja" && ld["databases"].as_array().unwrap().len() == 3, "{t}");

    // o relato: trocar de banco pelo Gate
    let cur = "select current_database()";
    assert_eq!(first_cell(&call(&agent, "query", json!({"connection":"demo-loja","query":cur}), next()).await.1), "demo_loja");
    for db in ["demo_rh", "demo_financeiro", "demo_loja", "demo_rh"] {
        let (e, t) = call(&agent, "query", json!({"connection":"demo-loja","database":db,"query":cur}), next()).await;
        assert!(!e, "{db}: {t}");
        assert_eq!(first_cell(&t), db, "a query tem de rodar NO banco pedido");
    }
    // cada banco enxerga as suas tabelas (e só as suas)
    let (e, t) = call(&agent, "query", json!({"connection":"demo-loja","database":"demo_rh","query":"select count(*) from funcionarios"}), next()).await;
    assert!(!e && first_cell(&t) == "80", "{t}");
    let (e, _) = call(&agent, "query", json!({"connection":"demo-loja","database":"demo_rh","query":"select count(*) from pedidos"}), next()).await;
    assert!(e, "pedidos é do demo_loja, não do demo_rh");
    let (e, t) = call(&agent, "describe", json!({"connection":"demo-loja","database":"demo_financeiro"}), next()).await;
    assert!(!e && t.contains("plano_contas") && t.contains("movimentos"), "{t}");

    // fora da lista: recusa clara, nada executa, entra na auditoria
    let (e, t) = call(&agent, "query", json!({"connection":"demo-loja","database":"loja","query":cur}), next()).await;
    assert!(e && t.contains("not allowed") && t.contains("«demo_rh»"), "{t}");
    // o argumento desconhecido não é mais ignorado
    let (e, t) = call(&agent, "query", json!({"connection":"demo-loja","banco":"demo_rh","query":cur}), next()).await;
    assert!(e && t.starts_with("unknown argument"), "{t}");
    // a política do Gate vale em qualquer banco: só leitura
    let (e, t) = call(&agent, "query", json!({"connection":"demo-loja","database":"demo_rh","query":"delete from funcionarios"}), next()).await;
    assert!(e && t.contains("write blocked"), "{t}");

    // a auditoria registra o banco usado e a tentativa recusada
    let log = std::fs::read_to_string(dir.join("agent-audit.jsonl")).unwrap();
    assert!(log.contains(r#""database":"demo_rh""#) && log.contains(r#""database":"demo_financeiro""#), "banco no log");
    assert!(log.lines().any(|l| l.contains("not allowed") && l.contains(r#""status":"blocked""#)), "recusa auditada");

    // desligar o Gate fecha as sessões de TODOS os bancos
    std::fs::write(dir.join("gates.json"), gate(r#","enabled":false,"databases":["demo_rh"]"#)).unwrap();
    agent.prune_sessions().await;
    let (e, t) = call(&agent, "query", json!({"connection":"demo-loja","database":"demo_rh","query":cur}), next()).await;
    assert!(e && t.contains("turned off"), "{t}");

    std::env::remove_var(CONFIG_DIR_ENV);
    let _ = std::fs::remove_dir_all(&dir);
}
