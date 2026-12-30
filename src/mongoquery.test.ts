import { describe, expect, it } from "vitest";
import { buildMongoCommand, mongoWrite } from "./mongoquery";

const ok = (b: ReturnType<typeof buildMongoCommand>) => {
  if ("error" in b) throw new Error(`esperava comando, veio erro: ${b.error}`);
  return b.command;
};

describe("buildMongoCommand", () => {
  it("passa comando de shell direto, prefixando o use", () => {
    expect(ok(buildMongoCommand("db.users.find({})", "app", "users"))).toBe(
      "use app; db.users.find({})",
    );
  });

  it("show collections/dbs passam direto", () => {
    expect(ok(buildMongoCommand("show collections", "app", null))).toBe("use app; show collections");
    expect(ok(buildMongoCommand("show dbs", null, null))).toBe("show dbs");
  });

  it("respeita um `use` explícito do usuário", () => {
    expect(ok(buildMongoCommand("use outra; db.x.find({})", "app", "x"))).toBe(
      "use outra; db.x.find({})",
    );
  });

  it("filtro JSON puro vira find na coleção ativa", () => {
    expect(ok(buildMongoCommand('{ age: { $gt: 21 } }', "app", "users"))).toBe(
      "use app; db.users.find({ age: { $gt: 21 } })",
    );
  });

  it("pipeline JSON puro vira aggregate na coleção ativa", () => {
    expect(ok(buildMongoCommand("[{ $count: 'n' }]", "app", "users"))).toBe(
      "use app; db.users.aggregate([{ $count: 'n' }])",
    );
  });

  it("sem base conhecida, não prefixa use", () => {
    expect(ok(buildMongoCommand("db.users.find({})", null, null))).toBe("db.users.find({})");
  });

  it("filtro/pipeline puro sem coleção ativa → erro claro", () => {
    expect(buildMongoCommand("{}", "app", null)).toHaveProperty("error");
    expect(buildMongoCommand("[]", "app", null)).toHaveProperty("error");
  });

  it("vazio e lixo → erro", () => {
    expect(buildMongoCommand("   ", "app", "c")).toHaveProperty("error");
    expect(buildMongoCommand("SELECT 1", "app", "c")).toHaveProperty("error");
  });
});

describe("mongoWrite", () => {
  it("leitura não é escrita", () => {
    expect(mongoWrite("db.users.find({})")).toBeNull();
    expect(mongoWrite("db.users.aggregate([])")).toBeNull();
    expect(mongoWrite("show collections")).toBeNull();
  });

  it("insertOne/Many detectados (sem filtro)", () => {
    expect(mongoWrite("db.users.insertOne({ n: 1 })")).toMatchObject({
      kind: "insert",
      many: false,
      collection: "users",
      filter: null,
    });
    expect(mongoWrite("db.users.insertMany([{},{}])")?.many).toBe(true);
  });

  it("updateMany com filtro vazio é unscoped (coleção inteira)", () => {
    const w = mongoWrite("use app; db.users.updateMany({}, { $set: { a: 1 } })");
    expect(w).toMatchObject({ kind: "update", many: true, unscoped: true, collection: "users" });
    expect(w?.filter).toBe("{}");
  });

  it("updateOne com filtro extrai só o 1º arg", () => {
    const w = mongoWrite("db.users.updateOne({ _id: 5 }, { $set: { a: 1 } })");
    expect(w).toMatchObject({ kind: "update", many: false, unscoped: false });
    expect(w?.filter).toBe("{ _id: 5 }");
  });

  it("deleteMany com filtro não é unscoped", () => {
    const w = mongoWrite("db.logs.deleteMany({ age: { $lt: 30 } })");
    expect(w).toMatchObject({ kind: "delete", many: true, unscoped: false });
    expect(w?.filter).toBe("{ age: { $lt: 30 } }");
  });

  it("deleteMany({}) é unscoped", () => {
    expect(mongoWrite("db.logs.deleteMany({})")?.unscoped).toBe(true);
  });

  it("replaceOne detectado como replace", () => {
    expect(mongoWrite("db.users.replaceOne({ _id: 1 }, { n: 2 })")?.kind).toBe("replace");
  });
});
