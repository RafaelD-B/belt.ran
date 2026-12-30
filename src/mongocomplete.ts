/**
 * Autocomplete do MongoDB (lógica pura). Diferente do SQL: sugere coleções
 * após `db.`, métodos após `db.colecao.`, e campos da coleção + operadores
 * (`$gt`, `$match`…) dentro dos argumentos. Os campos vêm do catálogo, que os
 * infere por amostragem de documentos.
 */

import type { CompletionCatalog } from "./catalog";
// `tr`: este arquivo usa `t` como variável de laço.
import { t as tr } from "./i18n";
import type { MessageKey } from "./i18n";

export type MongoCompletionKind = "collection" | "field" | "operator" | "method";

export interface MongoCompletionItem {
  label: string;
  kind: MongoCompletionKind;
  insertText: string;
  detail?: string;
  sortText?: string;
}

const QUERY_OPERATORS = [
  "$eq", "$ne", "$gt", "$gte", "$lt", "$lte", "$in", "$nin",
  "$and", "$or", "$nor", "$not", "$exists", "$type", "$regex", "$options",
  "$all", "$elemMatch", "$size", "$mod", "$text", "$expr",
];
const AGG_STAGES = [
  "$match", "$group", "$project", "$sort", "$limit", "$skip", "$unwind",
  "$lookup", "$count", "$addFields", "$set", "$unset", "$replaceRoot",
  "$facet", "$bucket", "$sample", "$out", "$merge",
];
const AGG_OPERATORS = [
  "$sum", "$avg", "$min", "$max", "$first", "$last", "$push", "$addToSet",
  "$concat", "$toUpper", "$toLower", "$dateToString", "$cond", "$ifNull",
  "$map", "$filter", "$arrayElemAt",
];

const METHODS: Array<{ label: string; insertText: string; detail: MessageKey }> = [
  { label: "find", insertText: "find({})", detail: "mongo.m.find" },
  { label: "aggregate", insertText: "aggregate([])", detail: "mongo.m.aggregate" },
  { label: "countDocuments", insertText: "countDocuments({})", detail: "mongo.m.count" },
  { label: "getIndexes", insertText: "getIndexes()", detail: "mongo.m.indexes" },
  { label: "insertOne", insertText: "insertOne({})", detail: "mongo.m.insertOne" },
  { label: "insertMany", insertText: "insertMany([])", detail: "mongo.m.insertMany" },
  { label: "updateOne", insertText: "updateOne({}, { $set: {} })", detail: "mongo.m.updateOne" },
  { label: "updateMany", insertText: "updateMany({}, { $set: {} })", detail: "mongo.m.updateMany" },
  { label: "replaceOne", insertText: "replaceOne({}, {})", detail: "mongo.m.replaceOne" },
  { label: "deleteOne", insertText: "deleteOne({})", detail: "mongo.m.deleteOne" },
  { label: "deleteMany", insertText: "deleteMany({})", detail: "mongo.m.deleteMany" },
];

/** Base escolhida por `use <db>`, senão a 1ª do catálogo. */
function activeDb(fullText: string, catalog?: CompletionCatalog): string | undefined {
  const m = /(?:^|\n)\s*use\s+([A-Za-z0-9_$-]+)/i.exec(fullText);
  if (m) return m[1];
  return catalog ? [...catalog.namespaces][0] : undefined;
}

/** Última coleção referenciada antes do cursor: `db.<coll>`. */
function currentCollection(textBeforeCursor: string): string | null {
  const re = /\bdb\.([A-Za-z0-9_$-]+)/g;
  let coll: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(textBeforeCursor))) coll = m[1];
  return coll;
}

export function buildMongoCompletions(args: {
  catalog?: CompletionCatalog;
  fullText: string;
  textBeforeCursor: string;
  lineBefore: string;
}): MongoCompletionItem[] {
  const { catalog, fullText, textBeforeCursor, lineBefore } = args;
  const out: MongoCompletionItem[] = [];
  const db = activeDb(fullText, catalog);

  const afterDbDot = /\bdb\.[A-Za-z0-9_$-]*$/.test(lineBefore);
  const afterCollDot = /\bdb\.[A-Za-z0-9_$-]+\.[A-Za-z0-9_$-]*$/.test(lineBefore);

  // `db.coll.` → métodos (checar ANTES de `db.` porque este casa os dois).
  if (afterCollDot) {
    for (const m of METHODS) {
      out.push({ label: m.label, kind: "method", insertText: m.insertText, detail: tr(m.detail), sortText: `1${m.label}` });
    }
    return out;
  }

  // `db.` (digitando o nome da coleção) → coleções da base.
  if (afterDbDot) {
    const colls = db ? catalog?.tables.get(db) : undefined;
    if (colls) {
      for (const c of colls) {
        out.push({ label: c, kind: "collection", insertText: c, detail: tr("mongo.collection"), sortText: `1${c}` });
      }
    }
    return out;
  }

  // Dentro dos argumentos → campos da coleção ativa + operadores.
  const coll = currentCollection(textBeforeCursor);
  if (catalog && db && coll) {
    const cols = catalog.columns.get(`${db}.${coll}`);
    if (cols) {
      for (const c of cols) {
        out.push({ label: c.name, kind: "field", insertText: c.name, detail: c.type || tr("mongo.field"), sortText: `1${c.name}` });
      }
    }
  }
  for (const op of [...QUERY_OPERATORS, ...AGG_STAGES, ...AGG_OPERATORS]) {
    out.push({ label: op, kind: "operator", insertText: op, detail: tr("mongo.operator"), sortText: `2${op}` });
  }
  return out;
}
