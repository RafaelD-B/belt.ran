import { describe, expect, it } from "vitest";
import { buildMongoWrites, mongoLit } from "./mongodml";

describe("mongoLit", () => {
  it("renderiza por tipo BSON", () => {
    expect(mongoLit("507f1f77bcf86cd799439011", "objectId")).toBe('{ "$oid": "507f1f77bcf86cd799439011" }');
    expect(mongoLit("31", "int")).toBe("31");
    expect(mongoLit("3.5", "double")).toBe("3.5");
    expect(mongoLit("true", "bool")).toBe("true");
    expect(mongoLit("Ana", "string")).toBe('"Ana"');
    expect(mongoLit(null, "string")).toBe("null");
    expect(mongoLit('{"city":"Recife"}', "object")).toBe('{"city":"Recife"}');
  });

  it("faz fallback para string quando o valor não bate com o tipo", () => {
    expect(mongoLit("abc", "int")).toBe('"abc"'); // não é número → string
    expect(mongoLit("xyz", "objectId")).toBe('"xyz"'); // não é hex de 24 → string
  });

  it("escapa aspas na string", () => {
    expect(mongoLit('a "b"', "string")).toBe('"a \\"b\\""');
  });
});

describe("buildMongoWrites", () => {
  const types = { _id: "objectId", name: "string", age: "int" };

  it("update de célula vira updateOne com $set e filtro por _id (ObjectId)", () => {
    const cmds = buildMongoWrites({
      db: "app",
      collection: "users",
      columnTypes: types,
      updates: [{ pk: [{ col: "_id", value: "507f1f77bcf86cd799439011" }], set: [{ col: "age", value: "31" }] }],
      deletes: [],
      inserts: [],
    });
    expect(cmds).toEqual([
      'use app;\ndb.users.updateOne({ "_id": { "$oid": "507f1f77bcf86cd799439011" } }, { "$set": { "age": 31 } })',
    ]);
  });

  it("delete de linha vira deleteOne por _id", () => {
    const cmds = buildMongoWrites({
      db: "app",
      collection: "users",
      columnTypes: types,
      updates: [],
      deletes: [[{ col: "_id", value: "507f1f77bcf86cd799439011" }]],
      inserts: [],
    });
    expect(cmds[0]).toBe('use app;\ndb.users.deleteOne({ "_id": { "$oid": "507f1f77bcf86cd799439011" } })');
  });

  it("linha nova vira insertOne (sem _id)", () => {
    const cmds = buildMongoWrites({
      db: "app",
      collection: "users",
      columnTypes: types,
      updates: [],
      deletes: [],
      inserts: [[{ col: "name", value: "Dora" }, { col: "age", value: "40" }]],
    });
    expect(cmds[0]).toBe('use app;\ndb.users.insertOne({ "name": "Dora", "age": 40 })');
  });

  it("_id string (não ObjectId) é filtrado como string", () => {
    const cmds = buildMongoWrites({
      db: "app",
      collection: "kv",
      columnTypes: { _id: "string", v: "int" },
      updates: [{ pk: [{ col: "_id", value: "config" }], set: [{ col: "v", value: "9" }] }],
      deletes: [],
      inserts: [],
    });
    expect(cmds[0]).toBe('use app;\ndb.kv.updateOne({ "_id": "config" }, { "$set": { "v": 9 } })');
  });
});
