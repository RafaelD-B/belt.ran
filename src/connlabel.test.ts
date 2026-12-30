import { describe, it, expect } from "vitest";
import { connLabel } from "./connlabel";

describe("connLabel", () => {
  it("rótulo conexão e banco quando conectado", () => {
    expect(connLabel("postgres@localhost", "loja", true)).toBe("postgres@localhost ▸ loja");
    expect(connLabel("postgres@localhost", undefined, true)).toBe("postgres@localhost");
    expect(connLabel("postgres@localhost", "", true)).toBe("postgres@localhost");
  });

  it("desconectada quando não há sessão", () => {
    expect(connLabel("postgres@localhost", "loja", false)).toBe("desconectada");
  });
});

import { connEndpoint } from "./connlabel";

describe("connEndpoint", () => {
  it("host:porta, arquivo do SQLite, lista de brokers e vazio sem host", () => {
    expect(connEndpoint({ driver: "postgres", host: "localhost", port: 5432 })).toBe("localhost:5432");
    expect(connEndpoint({ driver: "sqlite", database: "/Users/a/dados/loja.db" })).toBe("loja.db");
    expect(connEndpoint({ driver: "kafka", host: "b1:9092,b2:9092", port: 9092 })).toBe("b1:9092,b2:9092");
    expect(connEndpoint({ driver: "mcp", host: "" })).toBe("");
  });
});
