// Rótulo do indicador de conexão da aba ativa ("você está aqui"). Puro/testável.

/** `conexão ▸ banco` quando conectado (só `conexão` sem banco); `desconectada` fora. */
export function connLabel(conn: string, database: string | undefined, connected: boolean): string {
  if (!connected) return "desconectada";
  const db = (database ?? "").trim();
  return db ? `${conn} ▸ ${db}` : conn;
}

/**
 * Onde a conexão aponta, em cinza ao lado do nome na árvore (`localhost:5432`):
 * desfaz a ambiguidade de nomes parecidos («Postgres@localhost» ×2). SQLite mostra o arquivo;
 * engines sem host (MCP, DynamoDB sem endpoint) não mostram nada.
 */
export function connEndpoint(p: { driver: string; host?: string; port?: number; database?: string }): string {
  if (p.driver === "sqlite") return (p.database ?? "").split(/[\\/]/).pop() ?? "";
  const host = (p.host ?? "").trim();
  if (!host) return "";
  // Lista de brokers/hosts ("b1:9092,b2:9092") ou host que já traz a porta: mostra como está.
  if (host.includes(",") || host.includes(":")) return host;
  return p.port ? `${host}:${p.port}` : host;
}
