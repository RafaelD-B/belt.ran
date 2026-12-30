import { describe, expect, it } from "vitest";
import fixture from "../src-tauri/tests/fixtures/write_guard.json";
import { isWriteSql } from "./dmlguard";
import { mcpIsSideEffect } from "./mcpguard";
import { mongoAggregateWrites, mongoWrite } from "./mongoquery";
import { redisIsWrite } from "./redisguard";

// Mesmos vetores do `cargo test` (src-tauri/src/agent/guard.rs): a guarda do
// agente (Rust) é um porte destas — se uma mudar, este teste ou o de lá falha.
// Casos `rust_only` são estritos só no agente (o front ainda não guarda as
// ACLs do Kafka).

interface Case {
  driver: string;
  text: string;
  write: boolean;
  rust_only?: boolean;
}

/** A guarda do front equivalente a `guard::is_write` para cada driver. */
function frontIsWrite(driver: string, text: string): boolean {
  switch (driver) {
    case "mongodb":
      return mongoWrite(text) !== null || mongoAggregateWrites(text);
    case "kafka":
      return /^\s*produce\b/i.test(text);
    case "mcp":
      return mcpIsSideEffect(text);
    case "redis":
      return redisIsWrite(text);
    default:
      return isWriteSql(text);
  }
}

describe("guarda de escrita — vetores compartilhados com o agente (Rust)", () => {
  const cases = (fixture.cases as Case[]).filter((c) => !c.rust_only);

  it("tem casos de todas as famílias", () => {
    expect(new Set(cases.map((c) => c.driver))).toEqual(
      new Set(["postgres", "mysql", "sqlite", "sqlserver", "clickhouse", "doris", "dynamodb", "mongodb", "kafka", "mcp", "redis"]),
    );
  });

  it.each(cases)("$driver: «$text» → write=$write", (c) => {
    expect(frontIsWrite(c.driver, c.text)).toBe(c.write);
  });
});
