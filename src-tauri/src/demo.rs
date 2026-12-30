//! Banco de demonstração em arquivo (SQLite) na pasta de config do app — a MESMA que o
//! `beltran mcp` lê (`agent::profiles::config_dir`). Com isso o 1º uso do belt.ran, e o do
//! agente de IA, já começam com dados reais para consultar: um `:memory:` não serviria, porque
//! o servidor MCP roda em outro processo e abriria um banco vazio.
//!
//! Idempotente: criar de novo não duplica nem apaga o que o usuário (ou o agente) alterou.

use std::path::{Path, PathBuf};

use rusqlite::Connection;

/// Nome do arquivo dentro da pasta de config.
pub const DEMO_FILE: &str = "demo.sqlite";

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  country TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  price REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL,
  total REAL NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT
);
";

/// Dados de exemplo (fictícios). A coluna `email` é mascarada para o agente por padrão.
const SEED: &str = "
INSERT INTO customers (id, name, email, country, created_at) VALUES (1, 'Ana Lima', 'ana.lima@example.com', 'BR', '2025-02-04');
INSERT INTO customers (id, name, email, country, created_at) VALUES (2, 'Bruno Costa', 'bruno.costa@example.com', 'BR', '2025-03-07');
INSERT INTO customers (id, name, email, country, created_at) VALUES (3, 'Carla Rocha', 'carla.rocha@example.com', 'PT', '2025-04-10');
INSERT INTO customers (id, name, email, country, created_at) VALUES (4, 'Diego Kim', 'diego.kim@example.com', 'US', '2025-05-13');
INSERT INTO customers (id, name, email, country, created_at) VALUES (5, 'Elena Nunes', 'elena.nunes@example.com', 'ES', '2025-06-16');
INSERT INTO customers (id, name, email, country, created_at) VALUES (6, 'Felipe Alves', 'felipe.alves@example.com', 'BR', '2025-07-19');
INSERT INTO customers (id, name, email, country, created_at) VALUES (7, 'Gabriela Souza', 'gabriela.souza@example.com', 'AR', '2025-08-22');
INSERT INTO customers (id, name, email, country, created_at) VALUES (8, 'Henrique Dias', 'henrique.dias@example.com', 'PT', '2025-09-25');
INSERT INTO products (id, title, price) VALUES (1, 'Laptop', 4200.0);
INSERT INTO products (id, title, price) VALUES (2, 'Mouse', 89.9);
INSERT INTO products (id, title, price) VALUES (3, 'Keyboard', 249.9);
INSERT INTO products (id, title, price) VALUES (4, 'Monitor', 1290.0);
INSERT INTO products (id, title, price) VALUES (5, 'Headset', 349.9);
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (1, 6, 2, 2, 179.8, 'cancelled', '2026-07-03');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (2, 2, 3, 3, 749.7, 'paid', '2026-09-07');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (3, 1, 1, 2, 8400.0, 'shipped', '2026-07-08');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (4, 2, 5, 2, 699.8, 'paid', '2026-09-04');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (5, 4, 5, 1, 349.9, 'pending', '2026-09-13');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (6, 1, 2, 1, 89.9, 'pending', '2026-07-10');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (7, 7, 2, 3, 269.7, 'paid', '2026-09-10');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (8, 3, 1, 3, 12600.0, 'pending', '2026-09-07');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (9, 6, 1, 3, 12600.0, 'cancelled', '2026-07-19');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (10, 1, 5, 1, 349.9, 'shipped', '2026-09-18');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (11, 7, 3, 2, 499.8, 'pending', '2026-08-12');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (12, 5, 2, 1, 89.9, 'cancelled', '2026-07-03');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (13, 5, 5, 2, 699.8, 'paid', '2026-09-15');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (14, 5, 5, 1, 349.9, 'paid', '2026-09-14');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (15, 3, 3, 1, 249.9, 'shipped', '2026-08-02');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (16, 2, 5, 3, 1049.7, 'paid', '2026-08-23');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (17, 6, 5, 2, 699.8, 'pending', '2026-08-03');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (18, 2, 3, 2, 499.8, 'cancelled', '2026-09-03');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (19, 1, 3, 3, 749.7, 'pending', '2026-09-27');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (20, 8, 3, 3, 749.7, 'shipped', '2026-09-12');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (21, 1, 4, 2, 2580.0, 'paid', '2026-09-04');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (22, 8, 1, 1, 4200.0, 'paid', '2026-07-24');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (23, 4, 4, 2, 2580.0, 'shipped', '2026-07-06');
INSERT INTO orders (id, customer_id, product_id, quantity, total, status, created_at) VALUES (24, 8, 4, 3, 3870.0, 'paid', '2026-07-27');
";

/// Cria (se preciso) e popula o banco demo em `dir`. Só semeia quando `customers` está vazia.
pub fn ensure_in(dir: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("não consegui criar {}: {e}", dir.display()))?;
    let path = dir.join(DEMO_FILE);
    let mut conn = Connection::open(&path).map_err(|e| e.to_string())?;
    conn.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
    let n: i64 = conn
        .query_row("SELECT count(*) FROM customers", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if n == 0 {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(SEED).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    Ok(path)
}

/// Banco demo na pasta de config do app (a que o servidor MCP também usa).
pub fn ensure() -> Result<PathBuf, String> {
    let dir = crate::agent::profiles::config_dir().ok_or("pasta de configuração indisponível")?;
    ensure_in(&dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        std::env::temp_dir().join(format!("beltran-demo-{}", uuid::Uuid::new_v4()))
    }

    fn count(path: &Path, table: &str) -> i64 {
        Connection::open(path)
            .unwrap()
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn cria_o_arquivo_com_as_tres_tabelas_populadas() {
        let dir = tmp();
        let path = ensure_in(&dir).unwrap();
        assert_eq!(path, dir.join("demo.sqlite"));
        assert_eq!(count(&path, "customers"), 8);
        assert_eq!(count(&path, "products"), 5);
        assert_eq!(count(&path, "orders"), 24);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn chamar_de_novo_nao_duplica_nem_apaga_o_que_o_usuario_mudou() {
        let dir = tmp();
        let path = ensure_in(&dir).unwrap();
        Connection::open(&path)
            .unwrap()
            .execute_batch("INSERT INTO customers (name, email) VALUES ('Ada', 'ada@example.com'); DELETE FROM orders WHERE id = 1;")
            .unwrap();
        ensure_in(&dir).unwrap();
        assert_eq!(count(&path, "customers"), 9); // a alteração permanece; nada foi re-semeado
        assert_eq!(count(&path, "orders"), 23);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn os_pedidos_referenciam_clientes_e_produtos_existentes() {
        let dir = tmp();
        let path = ensure_in(&dir).unwrap();
        let orfaos: i64 = Connection::open(&path)
            .unwrap()
            .query_row(
                "SELECT count(*) FROM orders o
                 WHERE NOT EXISTS (SELECT 1 FROM customers c WHERE c.id = o.customer_id)
                    OR NOT EXISTS (SELECT 1 FROM products p WHERE p.id = o.product_id)",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(orfaos, 0);
        std::fs::remove_dir_all(dir).ok();
    }
}
