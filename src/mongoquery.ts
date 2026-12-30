import { t } from "./i18n";

/**
 * Monta o comando MongoDB a enviar ao backend a partir do que o usuário
 * escreveu no editor. Aceita "os dois" estilos:
 *  - comando de shell:  db.colecao.find({...})  ·  aggregate([...])  ·  show …
 *  - filtro/pipeline JSON puro: `{...}` (find) ou `[...]` (aggregate), assumindo
 *    a coleção ativa da aba.
 *
 * Prefixa `use <db>;` quando a base é conhecida (a aba veio de "abrir coleção"),
 * para o backend consultar a base certa. Módulo puro (testável).
 */

export type MongoBuild = { command: string } | { error: string };

export function buildMongoCommand(
  input: string,
  db: string | null,
  collection: string | null,
): MongoBuild {
  const body = input.trim();
  if (!body) return { error: t("mongoq.empty") };

  // `use <db>` explícito do usuário: respeita como está.
  if (/^use\s+/i.test(body)) return { command: body };

  // Na MESMA linha: o backend numera os comandos do script pela linha, e o prefixo não pode deslocá-las.
  const prefix = db ? `use ${db}; ` : "";

  // Comando de shell ou helper (show dbs/collections): passa direto.
  if (/^db\s*\./.test(body) || /^show\s+/i.test(body)) {
    return { command: prefix + body };
  }

  // Filtro JSON puro → find na coleção ativa.
  if (body.startsWith("{")) {
    if (!collection) {
      return { error: t("mongoq.needCollFilter") };
    }
    return { command: `${prefix}db.${collection}.find(${body})` };
  }

  // Pipeline JSON puro → aggregate na coleção ativa.
  if (body.startsWith("[")) {
    if (!collection) {
      return { error: t("mongoq.needCollPipeline") };
    }
    return { command: `${prefix}db.${collection}.aggregate(${body})` };
  }

  return {
    error:
      t("mongoq.invalid"),
  };
}

/* --------------------------- Detecção de escrita --------------------------- */

export interface MongoWrite {
  op: string; // insertOne, updateMany, deleteMany, …
  collection: string;
  kind: "insert" | "update" | "delete" | "replace";
  /** Operação de lote (…Many): pode afetar vários documentos. */
  many: boolean;
  /** Filtro (1º arg) para update/delete/replace; null para insert. */
  filter: string | null;
  /** Filtro vazio (`{}`) num …Many → afeta a COLEÇÃO INTEIRA. */
  unscoped: boolean;
}

const WRITE_OPS = "insertOne|insertMany|updateOne|updateMany|replaceOne|deleteOne|deleteMany";

/** `aggregate` com `$out`/`$merge` grava o resultado numa coleção — é escrita,
 *  mesmo sem nenhum insert/update/delete. Espelho: agent/guard.rs. */
export function mongoAggregateWrites(command: string): boolean {
  return /\.aggregate\s*\([\s\S]*["']?\$(out|merge)["']?\s*:/i.test(command);
}

/** Detecta uma operação de escrita no comando (para guardas/raio de impacto). */
export function mongoWrite(command: string): MongoWrite | null {
  const re = new RegExp(`\\bdb\\.([A-Za-z0-9_$-]+)\\.(${WRITE_OPS})\\s*\\(`, "i");
  const m = re.exec(command);
  if (!m) return null;
  const collection = m[1];
  const op = m[2];
  const lower = op.toLowerCase();
  const kind: MongoWrite["kind"] = lower.startsWith("insert")
    ? "insert"
    : lower.startsWith("update")
      ? "update"
      : lower.startsWith("replace")
        ? "replace"
        : "delete";
  const many = /many$/i.test(op);

  let filter: string | null = null;
  if (kind !== "insert") {
    const openParen = m.index + m[0].length - 1;
    filter = firstTopLevelArg(extractCallArgs(command, openParen));
  }
  const unscoped = filter !== null && (filter.trim() === "" || filter.replace(/\s/g, "") === "{}");
  return { op, collection, kind, many, filter, unscoped };
}

/** Conteúdo entre o `(` em `openParen` e o `)` que o fecha (respeita aspas). */
function extractCallArgs(s: string, openParen: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openParen; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote && s[i - 1] !== "\\") quote = null;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "(" || ch === "{" || ch === "[") {
      depth++;
    } else if (ch === ")" || ch === "}" || ch === "]") {
      depth--;
      if (depth === 0 && ch === ")") return s.slice(openParen + 1, i);
    }
  }
  return s.slice(openParen + 1);
}

/** 1º argumento de nível superior (divide por vírgula fora de chaves/aspas). */
function firstTopLevelArg(args: string): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const ch = args[i];
    if (quote) {
      if (ch === quote && args[i - 1] !== "\\") quote = null;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "{" || ch === "[" || ch === "(") {
      depth++;
    } else if (ch === "}" || ch === "]" || ch === ")") {
      depth--;
    } else if (ch === "," && depth === 0) {
      return args.slice(0, i).trim();
    }
  }
  return args.trim();
}
