import { describe, expect, it } from "vitest";
import { aclDetail, aclLabel, parseAclRows, resourceLabel, revokeCommand } from "./kafkaacl";

describe("kafkaacl — mapeamento e comandos", () => {
  const rows: (string | null)[][] = [
    ["User:app", "*", "TOPIC", "pedidos", "LITERAL", "READ", "ALLOW"],
    ["User:ana", "10.0.0.1", "GROUP", "consumers", "PREFIXED", "WRITE", "DENY"],
    ["User:admin", "*", "CLUSTER", "kafka-cluster", "LITERAL", "ALL", "ALLOW"],
  ];

  it("parseAclRows mapeia as 7 colunas", () => {
    const acls = parseAclRows(rows);
    expect(acls).toHaveLength(3);
    expect(acls[0]).toEqual({
      principal: "User:app",
      host: "*",
      resourceType: "TOPIC",
      resourceName: "pedidos",
      pattern: "LITERAL",
      operation: "READ",
      permission: "ALLOW",
    });
  });

  it("resourceLabel: topic:nome, prefixed com *, cluster sem nome", () => {
    const [t, g, c] = parseAclRows(rows);
    expect(resourceLabel(t)).toBe("topic:pedidos");
    expect(resourceLabel(g)).toBe("group:consumers*"); // PREFIXED
    expect(resourceLabel(c)).toBe("cluster");
  });

  it("aclLabel e aclDetail", () => {
    const [t, g] = parseAclRows(rows);
    expect(aclLabel(t)).toBe("User:app · READ · topic:pedidos");
    expect(aclDetail(t)).toBe("ALLOW"); // host padrão some
    expect(aclDetail(g)).toBe("DENY @10.0.0.1"); // host explícito aparece
  });

  it("revokeCommand reconstrói o filtro exato (round-trip com a DSL)", () => {
    const [t, g] = parseAclRows(rows);
    expect(revokeCommand(t)).toBe(
      "revoke User:app READ on TOPIC pedidos ALLOW host * pattern LITERAL",
    );
    expect(revokeCommand(g)).toBe(
      "revoke User:ana WRITE on GROUP consumers DENY host 10.0.0.1 pattern PREFIXED",
    );
  });
});
