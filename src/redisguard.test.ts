import { describe, expect, it } from "vitest";
import { redisFirstWrite, redisIsWrite } from "./redisguard";

describe("redisIsWrite", () => {
  it.each(["GET k", "get k", "MGET a b", "HGETALL h", "LRANGE l 0 -1", "SCAN 0", "KEYS *", "INFO", "PING", "ZRANGE z 0 -1", "XLEN s", "DBSIZE", "TTL k"])(
    "leitura: %s",
    (c) => expect(redisIsWrite(c)).toBe(false),
  );
  it.each(["SET k v", "set k v", "DEL k", "FLUSHALL", "FLUSHDB", "HSET h f v", "LPUSH l a", "EXPIRE k 10", "INCR n", "RENAME a b", "EVAL 'x' 0", "PUBLISH c m"])(
    "escrita: %s",
    (c) => expect(redisIsWrite(c)).toBe(true),
  );
  it("comando desconhecido conta como escrita", () => expect(redisIsWrite("FOOBAR x")).toBe(true));
  it("CONFIG GET é leitura; CONFIG SET é escrita", () => {
    expect(redisIsWrite("CONFIG GET maxmemory")).toBe(false);
    expect(redisIsWrite("CONFIG SET maxmemory 1")).toBe(true);
  });
  it("CLIENT LIST é leitura; CLIENT KILL é escrita", () => {
    expect(redisIsWrite("CLIENT LIST")).toBe(false);
    expect(redisIsWrite("CLIENT KILL 1.2.3.4:5")).toBe(true);
  });
  it("SLOWLOG GET é leitura; SLOWLOG RESET é escrita", () => {
    expect(redisIsWrite("SLOWLOG GET")).toBe(false);
    expect(redisIsWrite("SLOWLOG RESET")).toBe(true);
  });
  it("uma escrita no meio de leituras", () => expect(redisIsWrite("GET a\nSET b 1\nGET c")).toBe(true));
  it("linhas em branco e CRLF", () => expect(redisIsWrite("GET a\r\n\r\nGET b")).toBe(false));
  it("verbo entre aspas ainda é reconhecido", () => expect(redisIsWrite('"SET" k v')).toBe(true));
  it("texto vazio não é escrita", () => expect(redisIsWrite("")).toBe(false));
});

describe("redisFirstWrite", () => {
  it("devolve a primeira linha de escrita sem espaços nas pontas", () => {
    expect(redisFirstWrite("GET a\n  DEL b  \nSET c 1")).toBe("DEL b");
  });
  it("null quando só há leitura", () => expect(redisFirstWrite("GET a\nPING")).toBeNull());
});
