// Guarda de escrita do Redis. A guarda SQL genérica (`isWriteSql`) não conhece
// comandos Redis — `SET`, `DEL`, `FLUSHALL` passavam em conexões somente-leitura.
//
// LISTA DE PERMISSÃO de leitura: comando desconhecido é tratado como escrita.
// Espelha `is_redis_write` em src-tauri/src/agent/guard.rs (a guarda do agente
// MCP); os vetores de src-tauri/tests/fixtures/write_guard.json testam os dois.

const REDIS_READ = new Set([
  // conveniências do driver
  "VIEW", "KEYS",
  // strings / genéricos
  "GET", "MGET", "STRLEN", "GETRANGE", "SUBSTR", "EXISTS", "TYPE", "TTL", "PTTL", "EXPIRETIME",
  "PEXPIRETIME", "SCAN", "RANDOMKEY", "DUMP", "GETBIT", "BITCOUNT", "BITPOS", "LCS",
  // hashes
  "HGET", "HMGET", "HGETALL", "HKEYS", "HVALS", "HLEN", "HEXISTS", "HSCAN", "HSTRLEN",
  "HRANDFIELD",
  // listas
  "LRANGE", "LLEN", "LINDEX", "LPOS",
  // sets
  "SMEMBERS", "SCARD", "SISMEMBER", "SMISMEMBER", "SRANDMEMBER", "SSCAN", "SINTER", "SUNION",
  "SDIFF", "SINTERCARD",
  // sorted sets
  "ZRANGE", "ZRANGEBYSCORE", "ZREVRANGE", "ZREVRANGEBYSCORE", "ZRANGEBYLEX", "ZREVRANGEBYLEX",
  "ZCARD", "ZSCORE", "ZMSCORE", "ZRANK", "ZREVRANK", "ZCOUNT", "ZLEXCOUNT", "ZSCAN",
  "ZRANDMEMBER", "ZINTER", "ZUNION", "ZDIFF", "ZINTERCARD",
  // streams, hyperloglog, geo
  "XRANGE", "XREVRANGE", "XLEN", "XREAD", "XINFO", "XPENDING", "PFCOUNT", "GEOPOS", "GEODIST",
  "GEOHASH", "GEOSEARCH", "GEORADIUS_RO", "GEORADIUSBYMEMBER_RO",
  // servidor (somente consulta)
  "DBSIZE", "INFO", "PING", "ECHO", "TIME", "LASTSAVE", "ROLE", "COMMAND", "MEMORY", "OBJECT",
  "SLOWLOG", "LATENCY",
]);

const CLIENT_READ = new Set(["LIST", "INFO", "GETNAME", "ID"]);

/** Verbo e subcomando da linha, sem aspas, em maiúsculas. */
function tokens(line: string): string[] {
  return line
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((t) => t.replace(/^['"]+|['"]+$/g, "").toUpperCase());
}

function lineIsWrite(line: string): boolean {
  const [verb, sub = ""] = tokens(line);
  if (!verb) return false;
  switch (verb) {
    case "CONFIG":
      return sub !== "GET";
    case "CLIENT":
      return !CLIENT_READ.has(sub);
    // SLOWLOG RESET / LATENCY RESET mudam estado.
    case "SLOWLOG":
    case "LATENCY":
      return sub === "RESET";
    default:
      return !REDIS_READ.has(verb);
  }
}

/** True se alguma linha (um comando por linha) escreve/muda o servidor. */
export function redisIsWrite(text: string): boolean {
  return text.split(/\r?\n/).some(lineIsWrite);
}

/** A primeira linha de escrita, para mostrar na confirmação. */
export function redisFirstWrite(text: string): string | null {
  return text.split(/\r?\n/).find(lineIsWrite)?.trim() ?? null;
}
