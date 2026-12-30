import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setLang } from "./i18n";
import { didYouMean, explainQueryError, locateError } from "./queryError";

// Frases conferidas em pt-BR (o catálogo en é coberto no fim do arquivo).
beforeAll(() => setLang("pt"));
afterAll(() => setLang("en"));

describe("explainQueryError — cross-engine", () => {
  it("coluna inexistente (PG/MySQL/SQLite/SQL Server)", () => {
    expect(explainQueryError('column "statuss" does not exist').title).toBe("Coluna «statuss» não existe.");
    expect(explainQueryError("Unknown column 'statuss' in 'field list'").title).toBe("Coluna «statuss» não existe.");
    expect(explainQueryError("no such column: statuss").title).toBe("Coluna «statuss» não existe.");
    expect(explainQueryError("Invalid column name 'statuss'.").title).toBe("Coluna «statuss» não existe.");
  });

  it("tabela inexistente", () => {
    expect(explainQueryError('relation "pedido" does not exist').title).toBe("Tabela/relação «pedido» não existe.");
    expect(explainQueryError("Table 'loja.pedido' doesn't exist").title).toBe("Tabela/relação «loja.pedido» não existe.");
    expect(explainQueryError("Invalid object name 'dbo.pedido'.").title).toBe("Tabela/relação «dbo.pedido» não existe.");
  });

  it("valor duplicado (unique)", () => {
    const r = explainQueryError('duplicate key value violates unique constraint "pedidos_pkey"');
    expect(r.title).toContain("Valor duplicado");
    expect(r.title).toContain("pedidos_pkey");
    expect(explainQueryError("Duplicate entry 'a@b.com' for key 'users.email'").title).toContain("Valor duplicado");
    expect(explainQueryError("UNIQUE constraint failed: users.email").title).toContain("Valor duplicado");
  });

  it("NOT NULL", () => {
    expect(explainQueryError('null value in column "nome" violates not-null constraint').title).toBe(
      "Coluna obrigatória «nome» ficou nula.",
    );
    expect(explainQueryError("Column 'nome' cannot be null").title).toBe("Coluna obrigatória «nome» ficou nula.");
    expect(explainQueryError("NOT NULL constraint failed: users.nome").title).toBe(
      "Coluna obrigatória «users.nome» ficou nula.",
    );
  });

  it("chave estrangeira", () => {
    expect(explainQueryError("insert or update on table x violates foreign key constraint fk").title).toContain(
      "chave estrangeira",
    );
    expect(explainQueryError("Cannot add or update a child row: a foreign key constraint fails").title).toContain(
      "chave estrangeira",
    );
  });

  it("sintaxe, com e sem localização", () => {
    expect(explainQueryError('syntax error at or near "FROM"').title).toBe("Erro de sintaxe perto de «FROM».");
    expect(explainQueryError("Incorrect syntax near 'GROUP'.").title).toBe("Erro de sintaxe perto de «GROUP».");
    expect(explainQueryError("You have an error in your SQL syntax; check the manual").title).toBe(
      "Erro de sintaxe no SQL.",
    );
  });

  it("tipo/conversão, divisão por zero, permissão, ambígua", () => {
    expect(explainQueryError("invalid input syntax for type integer: \"abc\"").title).toBe(
      "Valor incompatível com o tipo «integer».",
    );
    expect(explainQueryError("division by zero").title).toBe("Divisão por zero.");
    expect(explainQueryError("permission denied for table segredos").title).toBe("Sem permissão para esta operação.");
    expect(explainQueryError('column reference "id" is ambiguous').title).toBe("Coluna «id» é ambígua.");
  });

  it("preserva o texto cru e dá hint", () => {
    const r = explainQueryError('column "x" does not exist');
    expect(r.raw).toBe('column "x" does not exist');
    expect(r.hint).toBeTruthy();
  });

  it("desconhecido: título = 1ª linha, sem hint", () => {
    const r = explainQueryError("algo muito específico do servidor\ndetalhe na 2ª linha");
    expect(r.title).toBe("algo muito específico do servidor");
    expect(r.hint).toBeUndefined();
    expect(r.raw).toContain("2ª linha");
  });

  it("expõe category e subject (último segmento) para o did-you-mean", () => {
    const r = explainQueryError('column "loja.pedidos.statuss" does not exist');
    expect(r.category).toBe("undefined-column");
    expect(r.subject).toBe("statuss"); // desqualificado
  });
});

describe("didYouMean — typo → candidato mais próximo", () => {
  const cols = ["status", "criado_em", "cliente_id", "total"];
  it("sugere o mais próximo dentro do limiar", () => {
    expect(didYouMean("statuss", cols)).toBe("status");
    expect(didYouMean("clientid", cols)).toBe("cliente_id");
    expect(didYouMean("creado_em", cols)).toBe("criado_em");
  });
  it("não sugere quando está longe demais", () => {
    expect(didYouMean("xyz", cols)).toBeNull();
    expect(didYouMean("preco_final", cols)).toBeNull();
  });
  it("não sugere quando é idêntico (não é typo)", () => {
    expect(didYouMean("status", cols)).toBeNull();
  });
});

describe("locateError — acha o token no SQL para sublinhar", () => {
  it("sintaxe: expõe subject e localiza o token", () => {
    const info = explainQueryError('syntax error at or near "FRON"');
    expect(info.category).toBe("syntax");
    expect(info.subject).toBe("FRON");
    const sql = "SELECT * FRON pedidos";
    expect(locateError(sql, info.subject)).toEqual({ start: 9, end: 13 });
  });
  it("coluna: localiza como palavra inteira (não pega substring maior)", () => {
    const sql = "SELECT id, statuss FROM pedidos";
    expect(locateError(sql, "statuss")).toEqual({ start: 11, end: 18 });
  });
  it("desqualifica schema.tab.col → col", () => {
    const sql = "SELECT pedidos.statuss FROM pedidos";
    // acha 'statuss' (último segmento)
    const r = locateError(sql, "pedidos.statuss")!;
    expect(sql.slice(r.start, r.end)).toBe("statuss");
  });
  it("null quando o token não aparece ou é vazio", () => {
    expect(locateError("SELECT 1", "xyz")).toBeNull();
    expect(locateError("SELECT 1", undefined)).toBeNull();
  });
});

describe("explainQueryError — em inglês", () => {
  it("título e dica seguem o idioma da UI", () => {
    setLang("en");
    try {
      const e = explainQueryError('column "statuss" does not exist');
      expect(e.title).toBe("Column «statuss» does not exist.");
      expect(e.hint).toMatch(/^Check the spelling/);
      expect(explainQueryError("syntax error at or near \"FORM\"").title).toBe("Syntax error near «FORM».");
    } finally {
      setLang("pt");
    }
  });
});

describe("MongoDB", () => {
  it("comando não reconhecido: título próprio, linha e texto sem o prefixo genérico", () => {
    const i = explainQueryError("query error: line 3: invalid Mongo command. Use: db.collection.find({...})", "mongodb");
    expect(i.category).toBe("mongo-command");
    expect(i.line).toBe(3);
    expect(i.raw.startsWith("invalid Mongo command")).toBe(true);
  });

  it("método inexistente vira subject (para marcar no editor)", () => {
    const i = explainQueryError("query error: unsupported Mongo operation: 'sort'. Use find…", "mongodb");
    expect(i.category).toBe("mongo-method");
    expect(i.subject).toBe("sort");
    expect(i.line).toBeUndefined();
  });

  it("as regras do Mongo não valem para outros bancos", () => {
    expect(explainQueryError("query error: line 3: invalid Mongo command", "postgres").category).toBeUndefined();
  });

  it("E11000 é valor duplicado", () => {
    expect(explainQueryError("E11000 duplicate key error collection: t.c index: _id_ dup key", "mongodb").category).toBe("duplicate");
  });

  it("locateError com linha: o token na linha, ou a linha toda", () => {
    const sql = "use t;\ndb.a.find({})\n  db.a.sort({})";
    const tok = locateError(sql, "sort", 3)!;
    expect(sql.slice(tok.start, tok.end)).toBe("sort");
    const whole = locateError(sql, undefined, 2)!;
    expect(sql.slice(whole.start, whole.end)).toBe("db.a.find({})");
  });
});
