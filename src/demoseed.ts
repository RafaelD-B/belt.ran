// First-run: semeia uma conexão de demonstração e um script pronto, para a primeira
// query rodar em segundos, sem configurar nada. A demo é um SQLite em ARQUIVO (criado pelo
// backend na pasta de config do app, `ensure_demo_database`) e um Gate de demonstração
// (escritas sob aprovação): o servidor MCP roda em outro processo, então um `:memory:`
// ficaria vazio para o agente. Se o arquivo não puder ser criado, cai no `:memory:` antigo
// (sem Gate). Puro/testável — o hook `useFirstRunSeed` consome estas funções.

import type { Gate } from "./gates";
import type { ConnectionProfile } from "./types";
import { getLang, t } from "./i18n";

export const DEMO_PROFILE_ID = "demo-local-sqlite";
export const DEMO_SEEDED_KEY = "beltran.demoSeeded";

/** Nome da conexão demo (os prompts do guia de agentes a citam). */
export const DEMO_NAME = "Demo (local)";

/** Conexão de demonstração (do dev): SQLite em arquivo (`dbPath`) ou, sem ele, em memória. */
export function demoProfile(dbPath?: string): ConnectionProfile {
  return {
    id: DEMO_PROFILE_ID,
    name: DEMO_NAME,
    driver: "sqlite",
    host: "",
    port: 0,
    user: "",
    password: "",
    database: dbPath ?? ":memory:",
    tls: "disable",
    color: "#8be9fd",
  };
}

/**
 * Gate de demonstração: o que o agente enxerga na primeira execução. Aponta para o mesmo
 * arquivo da demo, com escritas sob aprovação humana. Só existe com arquivo (o `:memory:`
 * seria um banco vazio no outro processo, o `beltran mcp`).
 */
export function demoGate(dbPath: string): Gate {
  return {
    id: DEMO_PROFILE_ID,
    name: DEMO_NAME,
    description: "Demo database: customers, orders and products. Safe to experiment.",
    driver: "sqlite",
    host: "",
    port: 0,
    user: "",
    database: dbPath,
    tls: "disable",
    writes: "approve",
  };
}

/** Script demo autossuficiente: cria, popula e consulta numa só execução — a
 *  primeira F5 já mostra uma grade preenchida. Uma versão por idioma da UI
 *  (é código de exemplo, não passa pelo catálogo). */
const DEMO_SQL_EN = `-- Welcome to belt.ran. Press F5 (or Ctrl/Cmd+Enter) to run.
CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY, customer TEXT, channel TEXT, amount REAL);
DELETE FROM orders;
INSERT INTO orders (customer, channel, amount) VALUES
  ('Ana',   'web',   120.50),
  ('Bruno', 'app',    89.90),
  ('Carla', 'web',   240.00),
  ('Diego', 'store',  35.75);
SELECT channel, COUNT(*) AS orders, ROUND(SUM(amount), 2) AS revenue
FROM orders
GROUP BY channel
ORDER BY revenue DESC;
`;

const DEMO_SQL_PT = `-- Bem-vindo ao belt.ran. Aperte F5 (ou Ctrl/Cmd+Enter) para rodar.
CREATE TABLE IF NOT EXISTS pedidos (id INTEGER PRIMARY KEY, cliente TEXT, canal TEXT, valor REAL);
DELETE FROM pedidos;
INSERT INTO pedidos (cliente, canal, valor) VALUES
  ('Ana',   'site', 120.50),
  ('Bruno', 'app',   89.90),
  ('Carla', 'site', 240.00),
  ('Diego', 'loja',  35.75);
SELECT canal, COUNT(*) AS pedidos, ROUND(SUM(valor), 2) AS receita
FROM pedidos
GROUP BY canal
ORDER BY receita DESC;
`;

const DEMO_SQL_ES = `-- Bienvenido a belt.ran. Pulsa F5 (o Ctrl/Cmd+Enter) para ejecutar.
CREATE TABLE IF NOT EXISTS pedidos (id INTEGER PRIMARY KEY, cliente TEXT, canal TEXT, importe REAL);
DELETE FROM pedidos;
INSERT INTO pedidos (cliente, canal, importe) VALUES
  ('Ana',   'web',    120.50),
  ('Bruno', 'app',     89.90),
  ('Carla', 'web',    240.00),
  ('Diego', 'tienda',  35.75);
SELECT canal, COUNT(*) AS pedidos, ROUND(SUM(importe), 2) AS ingresos
FROM pedidos
GROUP BY canal
ORDER BY ingresos DESC;
`;

/** Script do banco demo em ARQUIVO (já semeado): só lê, então a 1ª execução mostra a grade na hora.
 *  Os comentários vêm do catálogo de idiomas; o SQL é o mesmo em todos. */
function demoFileSql(): string {
  return `${t("demo.sql.welcome")}
${t("demo.sql.shared")}
SELECT c.name, COUNT(o.id) AS orders, ROUND(SUM(o.total), 2) AS spent
FROM customers c
JOIN orders o ON o.customer_id = c.id
WHERE o.status <> 'cancelled'
GROUP BY c.id
ORDER BY spent DESC;
`;
}

/** Script demo no idioma atual da UI. `fileBacked`: banco demo em arquivo (já populado, só consulta);
 *  senão o script autossuficiente do `:memory:` (cria, popula e consulta). */
export function demoSql(fileBacked = false): string {
  const lang = getLang();
  return fileBacked ? demoFileSql() : { pt: DEMO_SQL_PT, en: DEMO_SQL_EN, es: DEMO_SQL_ES }[lang];
}

type MiniStorage = Pick<Storage, "getItem" | "setItem">;

/** Primeiro run = nenhuma conexão salva E ainda não semeado. Idempotente: se o
 *  usuário apagar a conexão demo, a flag impede que ela volte no próximo boot. */
export function shouldSeedDemo(profiles: readonly unknown[], storage: MiniStorage): boolean {
  if (profiles.length > 0) return false;
  try {
    if (storage.getItem(DEMO_SEEDED_KEY)) return false;
  } catch {
    return false; // sem storage confiável: não semeia (evita re-semear sempre)
  }
  return true;
}

/** Marca que a demo já foi semeada (uma vez só). */
export function markDemoSeeded(storage: MiniStorage): void {
  try {
    storage.setItem(DEMO_SEEDED_KEY, "1");
  } catch {
    /* silencioso */
  }
}
