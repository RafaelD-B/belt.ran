/**
 * Gera comandos de escrita do MongoDB a partir das edições do grid (fatia 4):
 * editar uma célula → `updateOne({ _id }, { $set })`; apagar linha →
 * `deleteOne({ _id })`; linha nova → `insertOne({…})`.
 *
 * O tipo BSON de cada coluna (inferido na projeção) é usado para renderizar o
 * valor com fidelidade: número fica número, ObjectId vira `{ $oid }`, etc.
 * Módulo puro (testável).
 */

import type { CellChange, RowUpdate } from "./components/ResultsGrid";

/** Renderiza um valor de célula como literal JSON do Mongo, conforme o tipo. */
export function mongoLit(value: string | null, type: string): string {
  if (value === null) return "null";
  const t = type.toLowerCase();
  const v = value.trim();
  if (t === "objectid" && /^[0-9a-fA-F]{24}$/.test(v)) return `{ "$oid": "${v}" }`;
  if (t === "date") return `{ "$date": "${v}" }`;
  if ((t === "int" || t === "long" || t === "double" || t === "decimal") && /^-?\d+(\.\d+)?$/.test(v)) {
    return v;
  }
  if (t === "bool" && (v === "true" || v === "false")) return v;
  // Objeto/array: a célula guarda o JSON — emite como está (o servidor valida).
  if ((t === "object" || t === "array") && (v.startsWith("{") || v.startsWith("["))) return v;
  // Padrão: string escapada.
  return JSON.stringify(value);
}

function pair(c: CellChange, types: Record<string, string>): string {
  return `"${c.col}": ${mongoLit(c.value, types[c.col] ?? "")}`;
}

function idFilter(pk: CellChange[], types: Record<string, string>): string {
  return `{ ${pk.map((c) => pair(c, types)).join(", ")} }`;
}

export function buildMongoWrites(args: {
  db: string;
  collection: string;
  columnTypes: Record<string, string>;
  updates: RowUpdate[];
  deletes: CellChange[][];
  inserts: CellChange[][];
}): string[] {
  const { db, collection, columnTypes: t, updates, deletes, inserts } = args;
  const prefix = db ? `use ${db};\n` : "";
  const coll = `db.${collection}`;
  const out: string[] = [];

  for (const row of inserts) {
    if (row.length === 0) continue;
    const doc = row.map((c) => pair(c, t)).join(", ");
    out.push(`${prefix}${coll}.insertOne({ ${doc} })`);
  }
  for (const u of updates) {
    const set = u.set.map((c) => pair(c, t)).join(", ");
    out.push(`${prefix}${coll}.updateOne(${idFilter(u.pk, t)}, { "$set": { ${set} } })`);
  }
  for (const pk of deletes) {
    out.push(`${prefix}${coll}.deleteOne(${idFilter(pk, t)})`);
  }
  return out;
}
