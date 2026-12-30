// Integração do driver MongoDB contra o container `beltran-mongo`
// (27017, root/beltran). Requer:
//   docker run -d --name beltran-mongo -p 27017:27017 \
//     -e MONGO_INITDB_ROOT_USERNAME=root -e MONGO_INITDB_ROOT_PASSWORD=beltran mongo:7

use beltran_lib::engine::session::SessionManager;
use beltran_lib::engine::types::{ConnectionProfile, DriverKind, TlsMode};

fn mongo_profile() -> ConnectionProfile {
    ConnectionProfile {
        driver: DriverKind::Mongodb,
        host: "127.0.0.1".into(),
        port: 27017,
        user: "root".into(),
        password: "beltran".into(),
        database: Some("beltran_test".into()),
        tls: TlsMode::Disable,
        ssh: None,
        options: Default::default(),
        read_only: false,
    }
}

#[tokio::test]
async fn mongo_find_projects_documents_to_table() {
    seed_via_shell("people_a");
    let mgr = SessionManager::default();
    let id = mgr.create_session(mongo_profile()).await.expect("connect");

    let out = mgr
        .execute(&id, "db.people_a.find({ age: { $gte: 30 } })".into(), 100)
        .await
        .expect("find");
    let rs = &out.result_sets[0];
    // _id vem primeiro; colunas são a união dos campos de topo.
    assert_eq!(rs.columns[0].name, "_id");
    let colnames: Vec<&str> = rs.columns.iter().map(|c| c.name.as_str()).collect();
    assert!(colnames.contains(&"name"), "colunas: {colnames:?}");
    assert!(colnames.contains(&"age"), "colunas: {colnames:?}");
    // 2 dos 3 docs têm age >= 30.
    assert_eq!(rs.rows.len(), 2, "esperava 2 linhas");
    // _id renderizado como hex (24 chars).
    let id_cell = rs.rows[0][0].as_str().unwrap_or("");
    assert_eq!(id_cell.len(), 24, "esperava ObjectId hex, veio {id_cell:?}");
}

#[tokio::test]
async fn mongo_nested_becomes_json_and_show_helpers() {
    seed_via_shell("people_b");
    let mgr = SessionManager::default();
    let id = mgr.create_session(mongo_profile()).await.expect("connect");

    // Documento com campo aninhado → JSON na célula (sintaxe mongosh: aspas simples).
    let out = mgr
        .execute(&id, "db.people_b.find({ name: 'Ana' })".into(), 10)
        .await
        .expect("find");
    let rs = &out.result_sets[0];
    let addr_idx = rs.columns.iter().position(|c| c.name == "address").expect("address col");
    let cell = rs.rows[0][addr_idx].as_str().unwrap_or("");
    assert!(cell.contains("\"city\""), "esperava JSON aninhado, veio {cell:?}");

    // show collections lista people_b.
    let cols = mgr
        .execute(&id, "show collections".into(), 100)
        .await
        .expect("show collections");
    let names: Vec<String> = cols.result_sets[0]
        .rows
        .iter()
        .map(|r| r[0].as_str().unwrap_or("").to_string())
        .collect();
    assert!(names.contains(&"people_b".to_string()), "coleções: {names:?}");

    // aggregate: agrupa por cidade.
    let agg = mgr
        .execute(
            &id,
            "db.people_b.aggregate([{ $group: { _id: '$address.city', n: { $sum: 1 } } }])".into(),
            100,
        )
        .await
        .expect("aggregate");
    assert!(!agg.result_sets[0].rows.is_empty(), "aggregate sem linhas");
}

// Comandos que o catálogo usa: `use <db>;` na frente + show collections, e
// getIndexes() para a lista de índices.
#[tokio::test]
async fn mongo_use_prefix_and_getindexes() {
    seed_via_shell("people_c");
    let mgr = SessionManager::default();
    // Conecta sem base padrão — o `use` no comando deve mandar na base.
    let id = mgr
        .create_session(ConnectionProfile { database: None, ..mongo_profile() })
        .await
        .expect("connect");

    let cols = mgr
        .execute(&id, "use beltran_test;\nshow collections".into(), 100)
        .await
        .expect("show collections");
    let names: Vec<String> = cols.result_sets[0]
        .rows
        .iter()
        .map(|r| r[0].as_str().unwrap_or("").to_string())
        .collect();
    assert!(names.contains(&"people_c".to_string()), "coleções: {names:?}");

    let idx = mgr
        .execute(&id, "use beltran_test;\ndb.people_c.getIndexes()".into(), 100)
        .await
        .expect("getIndexes");
    let rs = &idx.result_sets[0];
    assert_eq!(rs.columns[0].name, "name");
    // Toda coleção tem ao menos o índice _id_.
    let idx_names: Vec<&str> = rs.rows.iter().filter_map(|r| r[0].as_str()).collect();
    assert!(idx_names.contains(&"_id_"), "índices: {idx_names:?}");
}

// Escrita (fatia 3): insertMany / updateMany / deleteMany devolvem as contagens.
#[tokio::test]
async fn mongo_write_ops() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(mongo_profile()).await.expect("connect");
    let coll = "people_w";
    mgr.execute(&id, format!("db.{coll}.deleteMany({{}})"), 1).await.ok(); // limpa

    let ins = mgr
        .execute(
            &id,
            format!("db.{coll}.insertMany([{{name:'Ana',age:34}},{{name:'Bruno',age:30}},{{name:'Caio',age:22}}])"),
            1,
        )
        .await
        .expect("insertMany");
    assert_eq!(ins.result_sets[0].columns[0].name, "insertedCount");
    assert_eq!(ins.result_sets[0].rows[0][0].as_str(), Some("3"));
    assert_eq!(ins.result_sets[0].affected_rows, Some(3));

    let upd = mgr
        .execute(&id, format!("db.{coll}.updateMany({{}}, {{ $set: {{ active: true }} }})"), 1)
        .await
        .expect("updateMany");
    // colunas: matchedCount, modifiedCount, upsertedId
    assert_eq!(upd.result_sets[0].rows[0][1].as_str(), Some("3"));

    let del = mgr
        .execute(&id, format!("db.{coll}.deleteMany({{ age: {{ $lt: 30 }} }})"), 1)
        .await
        .expect("deleteMany");
    assert_eq!(del.result_sets[0].rows[0][0].as_str(), Some("1")); // só Caio (22)
    assert_eq!(del.result_sets[0].affected_rows, Some(1));

    // insertOne devolve o _id.
    let one = mgr
        .execute(&id, format!("db.{coll}.insertOne({{ name: 'Dora', age: 40 }})"), 1)
        .await
        .expect("insertOne");
    assert_eq!(one.result_sets[0].columns[0].name, "insertedId");
    assert_eq!(one.result_sets[0].rows[0][0].as_str().map(|s| s.len()), Some(24)); // ObjectId hex
}

// Edição no grid (fatia 4): update/delete por _id via EJSON { $oid: "…" }.
#[tokio::test]
async fn mongo_update_by_oid() {
    let mgr = SessionManager::default();
    let id = mgr.create_session(mongo_profile()).await.expect("connect");
    let coll = "people_e";
    mgr.execute(&id, format!("db.{coll}.deleteMany({{}})"), 1).await.ok();
    let ins = mgr
        .execute(&id, format!("db.{coll}.insertOne({{ name: 'Ana', age: 30 }})"), 1)
        .await
        .expect("insertOne");
    let oid = ins.result_sets[0].rows[0][0].as_str().unwrap().to_string();

    // updateOne com filtro por ObjectId (EJSON) — o que o grid gera.
    let upd = mgr
        .execute(
            &id,
            format!("db.{coll}.updateOne({{ \"_id\": {{ \"$oid\": \"{oid}\" }} }}, {{ \"$set\": {{ \"age\": 31 }} }})"),
            1,
        )
        .await
        .expect("updateOne");
    assert_eq!(upd.result_sets[0].rows[0][1].as_str(), Some("1"), "modifiedCount deveria ser 1");

    // Confirma o novo valor.
    let found = mgr
        .execute(&id, format!("db.{coll}.find({{ \"_id\": {{ \"$oid\": \"{oid}\" }} }})"), 1)
        .await
        .expect("find");
    let age_idx = found.result_sets[0].columns.iter().position(|c| c.name == "age").unwrap();
    assert_eq!(found.result_sets[0].rows[0][age_idx].as_str(), Some("31"));
}

// Monitor: serverStatus (overview), currentOp (sessões), collStats (tabelas).
#[tokio::test]
async fn mongo_monitor_commands() {
    seed_via_shell("people_m");
    let mgr = SessionManager::default();
    let id = mgr.create_session(mongo_profile()).await.expect("connect");

    let ss = mgr.execute(&id, "db.serverStatus()".into(), 100).await.expect("serverStatus");
    let rs = &ss.result_sets[0];
    assert_eq!(rs.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), vec!["metric", "value"]);
    let metrics: Vec<&str> = rs.rows.iter().filter_map(|r| r[0].as_str()).collect();
    assert!(metrics.contains(&"Version"), "métricas: {metrics:?}");
    assert!(metrics.iter().any(|m| *m == "Connections"));

    let co = mgr.execute(&id, "db.currentOp()".into(), 100).await.expect("currentOp");
    assert_eq!(co.result_sets[0].columns[0].name, "opid"); // 1ª coluna = id p/ killOp

    let cs = mgr.execute(&id, "db.collStats()".into(), 100).await.expect("collStats");
    let colls: Vec<&str> = cs.result_sets[0].rows.iter().filter_map(|r| r[0].as_str()).collect();
    assert!(colls.contains(&"people_m"), "coleções: {colls:?}");
}

// Streaming: find pagina em várias páginas com colunas estáveis.
#[tokio::test]
async fn mongo_streaming_pages() {
    use beltran_lib::engine::stream::StreamManager;
    seed_many("nums_stream", 250);
    let streams = StreamManager::default();
    let started = streams
        .start(mongo_profile(), "use beltran_test;\ndb.nums_stream.find({})".into(), 100)
        .await
        .expect("start");
    let mut total = 0usize;
    let mut pages = 0usize;
    let mut cols = 0usize;
    loop {
        let page = streams.next(&started.stream_id).await.expect("next");
        if !page.columns.is_empty() {
            cols = page.columns.len();
        }
        total += page.rows.len();
        pages += 1;
        if page.done {
            break;
        }
    }
    assert_eq!(total, 250, "esperava 250 docs, veio {total}");
    assert!(pages >= 3, "esperava paginar (>=3), veio {pages}");
    assert!(cols >= 2, "esperava colunas (_id, n), veio {cols}");
}

/// Popula uma coleção com `count` docs simples {_id auto, n}.
fn seed_many(coll: &str, count: usize) {
    let script = format!(
        "db = db.getSiblingDB('beltran_test'); db.{coll}.drop(); \
         const a=[]; for (let i=0;i<{count};i++) a.push({{ n: i }}); db.{coll}.insertMany(a);"
    );
    let status = std::process::Command::new("docker")
        .args(["exec", "beltran-mongo", "mongosh", "-u", "root", "-p", "beltran", "--quiet", "--eval", &script])
        .status()
        .expect("rodar mongosh");
    assert!(status.success(), "seed_many falhou");
}

/// Popula uma coleção via mongosh (o driver é só-leitura na v1). Cada teste usa
/// a sua coleção — os testes rodam em paralelo e não podem compartilhar dados.
fn seed_via_shell(coll: &str) {
    let script = format!(
        r#"
        db = db.getSiblingDB('beltran_test');
        db.{coll}.drop();
        db.{coll}.insertMany([
          {{ name: 'Ana', age: 34, address: {{ city: 'Recife', uf: 'PE' }} }},
          {{ name: 'Bruno', age: 30, address: {{ city: 'Recife', uf: 'PE' }} }},
          {{ name: 'Caio', age: 22, address: {{ city: 'Olinda', uf: 'PE' }} }}
        ]);
    "#
    );
    let status = std::process::Command::new("docker")
        .args([
            "exec", "beltran-mongo", "mongosh", "-u", "root", "-p", "beltran",
            "--quiet", "--eval", &script,
        ])
        .status()
        .expect("rodar mongosh");
    assert!(status.success(), "seed via mongosh falhou");
}
