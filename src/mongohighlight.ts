// Realce de sintaxe do MongoDB (estilo mongosh). Não é SQL nem JavaScript genérico: o que importa
// destacar é o comando do shell (`use`/`show`/`db`), o MÉTODO da coleção (find/insertOne/…), os
// OPERADORES `$…` ($set, $gt, $match…) e o JSON dos argumentos. Emite os mesmos tokens dos temas
// (keyword/predefined/string/…) mais `type.collection` (a coleção) e `attribute.operator` (os `$…`),
// com cor própria em theme.ts.

import type * as monacoNs from "monaco-editor";

export const MONGO_LANGUAGE_ID = "mongo-shell";

/** Métodos de coleção e helpers do shell que o belt.ran executa (ver `parse_command` no Rust). */
export const MONGO_METHODS = [
  "find", "aggregate", "countDocuments", "count", "getIndexes",
  "insertOne", "insertMany", "updateOne", "updateMany", "replaceOne", "deleteOne", "deleteMany",
  "serverStatus", "currentOp", "collStats", "killOp",
];

export function registerMongoLanguage(monaco: typeof monacoNs): void {
  if (monaco.languages.getLanguages().some((l) => l.id === MONGO_LANGUAGE_ID)) return;
  monaco.languages.register({ id: MONGO_LANGUAGE_ID });

  monaco.languages.setMonarchTokensProvider(MONGO_LANGUAGE_ID, {
    ignoreCase: false,
    methods: MONGO_METHODS,
    tokenizer: {
      root: [
        [/\/\/.*$/, "comment"],
        [/\/\*/, "comment", "@comment"],
        // `use <banco>` e `show dbs|collections`: comando + alvo.
        [/\b(use)(\s+)([^\s;]+)/, ["keyword", "white", "type.collection"]],
        [/\b(show)(\s+)(dbs|databases|collections|tables)\b/, ["keyword", "white", "type.collection"]],
        // db.<coleção>.<método>(
        [/\b(db)(\s*\.\s*)([A-Za-z_$][\w$-]*)(\s*\.\s*)([A-Za-z_]\w*)(?=\s*\()/, [
          "keyword", "delimiter", "type.collection", "delimiter",
          { cases: { "@methods": "predefined", "@default": "identifier" } },
        ]],
        // db.<helper>(  (serverStatus, currentOp…)
        [/\b(db)(\s*\.\s*)([A-Za-z_]\w*)(?=\s*\()/, ["keyword", "delimiter", "predefined"]],
        [/\bdb\b/, "keyword"],
        // Operadores do Mongo: $set, $gt, $match… (com ou sem aspas) e referência de campo "$campo".
        [/"\$[A-Za-z_][\w.]*"|'\$[A-Za-z_][\w.]*'|\$[A-Za-z_]\w*/, "attribute.operator"],
        [/"([^"\\]|\\.)*"/, "string"],
        [/'([^'\\]|\\.)*'/, "string"],
        [/\b(true|false|null|undefined)\b/, "number"],
        [/-?\d+(\.\d+)?([eE][+-]?\d+)?/, "number"],
        // Chave do JSON (sem aspas) antes de `:`.
        [/[A-Za-z_][\w.]*(?=\s*:)/, "identifier"],
        [/[{}[\]()]/, "delimiter.bracket"],
        [/[,:;.]/, "delimiter"],
        [/[A-Za-z_$][\w$]*/, "identifier"],
        [/\s+/, "white"],
      ],
      comment: [
        [/\*\//, "comment", "@pop"],
        [/[^*]+/, "comment"],
        [/\*/, "comment"],
      ],
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);

  monaco.languages.setLanguageConfiguration(MONGO_LANGUAGE_ID, {
    comments: { lineComment: "//", blockComment: ["/*", "*/"] },
    brackets: [
      ["{", "}"],
      ["[", "]"],
      ["(", ")"],
    ],
    autoClosingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: '"', close: '"', notIn: ["string"] },
      { open: "'", close: "'", notIn: ["string"] },
    ],
    surroundingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: '"', close: '"' },
    ],
    // `$` faz parte da palavra: o autocomplete de operadores substitui `$se` inteiro.
    wordPattern: /(-?\d*\.\d\w*)|(\$?[A-Za-z_][\w$]*)/g,
  });
}
