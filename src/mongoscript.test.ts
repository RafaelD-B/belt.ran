import { describe, expect, it } from "vitest";
import { mongoStatementAt, mongoStatements, useTarget } from "./mongoscript";

const SCRIPT = `use teste;
db.clientes.insertOne({ nome: "Ana", cidade: "Recife" })
db.clientes.insertMany([{ nome: "Bia" }, { nome: "Caio" }])
db.clientes.find({ cidade: "SP" })
db.clientes.deleteOne({ nome: "Caio" })`;

describe("mongoStatements", () => {
  it("uma linha por comando, sem precisar de ;", () => {
    const s = mongoStatements(SCRIPT);
    expect(s.map((x) => x.text)).toEqual([
      "use teste",
      'db.clientes.insertOne({ nome: "Ana", cidade: "Recife" })',
      'db.clientes.insertMany([{ nome: "Bia" }, { nome: "Caio" }])',
      'db.clientes.find({ cidade: "SP" })',
      'db.clientes.deleteOne({ nome: "Caio" })',
    ]);
    expect(s.map((x) => x.line)).toEqual([1, 2, 3, 4, 5]);
  });

  it("comando quebrado em várias linhas dentro de ( { [ é um só", () => {
    const s = mongoStatements(`db.movies.aggregate([\n  { $match: { year: 2015 } },\n  { $limit: 10 }\n])\ndb.movies.countDocuments({})`);
    expect(s).toHaveLength(2);
    expect(s[0].text).toMatch(/^db\.movies\.aggregate\(\[[\s\S]*\]\)$/);
    expect(s[1].line).toBe(5);
  });

  it("; separa na mesma linha; encadeamento com . continua", () => {
    expect(mongoStatements("show dbs; show collections").map((x) => x.text)).toEqual(["show dbs", "show collections"]);
    expect(mongoStatements("db.a.find({})\n  .limit(5)")).toHaveLength(1);
  });

  it("ignora ; e quebras dentro de strings e comentários", () => {
    const s = mongoStatements(`// comentário; com ponto e vírgula\ndb.a.find({ t: "x;\\"y" })\n/* bloco\n */`);
    expect(s.map((x) => x.text)).toEqual([`db.a.find({ t: "x;\\"y" })`]);
    expect(s[0].line).toBe(2);
  });
});

describe("mongoStatementAt", () => {
  const at = (line: number) => {
    const lines = SCRIPT.split("\n");
    return mongoStatementAt(SCRIPT, lines.slice(0, line - 1).join("\n").length + 3);
  };

  it("roda só a linha do cursor, no banco do `use` anterior", () => {
    expect(at(5)).toBe('use teste; db.clientes.deleteOne({ nome: "Caio" })');
    expect(at(4)).toBe('use teste; db.clientes.find({ cidade: "SP" })');
  });

  it("no próprio `use` roda só ele; sem `use` antes, vai puro", () => {
    expect(at(1)).toBe("use teste");
    expect(mongoStatementAt("db.a.find({})\ndb.b.find({})", 16)).toBe("db.b.find({})");
  });

  it("texto vazio → null", () => {
    expect(mongoStatementAt("  \n", 0)).toBeNull();
  });
});

describe("useTarget", () => {
  it("reconhece use com e sem ;", () => {
    expect(useTarget("use loja")).toBe("loja");
    expect(useTarget("use loja;")).toBe("loja");
    expect(useTarget("db.use.find({})")).toBeNull();
  });
});
