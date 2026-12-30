import { describe, expect, it } from "vitest";
import { buildMongoCompletions } from "./mongocomplete";
import type { CompletionCatalog } from "./catalog";

function catalog(): CompletionCatalog {
  return {
    namespaces: new Set(["app"]),
    tables: new Map([["app", new Set(["users", "orders"])]]),
    columns: new Map([
      ["app.users", [{ name: "_id", type: "objectId" }, { name: "name", type: "string" }, { name: "age", type: "int" }]],
    ]),
    fks: new Map(),
  };
}

const labels = (items: ReturnType<typeof buildMongoCompletions>) => items.map((i) => i.label);

describe("buildMongoCompletions", () => {
  it("após `db.` sugere as coleções da base", () => {
    const items = buildMongoCompletions({
      catalog: catalog(),
      fullText: "use app;\ndb.",
      textBeforeCursor: "use app;\ndb.",
      lineBefore: "db.",
    });
    expect(items.every((i) => i.kind === "collection")).toBe(true);
    expect(labels(items).sort()).toEqual(["orders", "users"]);
  });

  it("após `db.users.` sugere os métodos", () => {
    const items = buildMongoCompletions({
      catalog: catalog(),
      fullText: "use app;\ndb.users.",
      textBeforeCursor: "use app;\ndb.users.",
      lineBefore: "db.users.",
    });
    expect(items.every((i) => i.kind === "method")).toBe(true);
    expect(labels(items)).toContain("find");
    expect(labels(items)).toContain("aggregate");
  });

  it("dentro do find sugere campos da coleção + operadores", () => {
    const items = buildMongoCompletions({
      catalog: catalog(),
      fullText: "use app;\ndb.users.find({  })",
      textBeforeCursor: "use app;\ndb.users.find({ ",
      lineBefore: "db.users.find({ ",
    });
    const fields = items.filter((i) => i.kind === "field").map((i) => i.label);
    expect(fields).toEqual(["_id", "name", "age"]);
    const ops = items.filter((i) => i.kind === "operator").map((i) => i.label);
    expect(ops).toContain("$gt");
    expect(ops).toContain("$match");
  });

  it("usa a coleção correta quando há mais de um db.coll no texto", () => {
    const items = buildMongoCompletions({
      catalog: catalog(),
      fullText: "db.orders.find({}); db.users.find({ ",
      textBeforeCursor: "db.orders.find({}); db.users.find({ ",
      lineBefore: "db.users.find({ ",
    });
    const fields = items.filter((i) => i.kind === "field").map((i) => i.label);
    expect(fields).toContain("age"); // campos de users, não de orders
  });

  it("db explícito por `use` sobrepõe a 1ª base do catálogo", () => {
    const c = catalog();
    c.namespaces.add("outra");
    const items = buildMongoCompletions({
      catalog: c,
      fullText: "use app;\ndb.",
      textBeforeCursor: "use app;\ndb.",
      lineBefore: "db.",
    });
    expect(labels(items).sort()).toEqual(["orders", "users"]); // coleções de app
  });
});
