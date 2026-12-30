import type * as monacoNs from "monaco-editor";
import { completionCatalogFor } from "./catalog";
import { loadUserSnippets } from "./usersnippets";
import {
  buildCompletions,
  collectAliases,
  collectCtes,
  RESERVED,
  type CompletionKind,
} from "./sqlcomplete";
import { functionsForDriver } from "./sqlfunctions";
import { buildMongoCompletions } from "./mongocomplete";
import { buildMcpCompletions, mcpCatalogFor, type McpCompletionKind } from "./mcpcomplete";
import { MCP_LANGUAGE_ID } from "./mcphighlight";
import { MONGO_LANGUAGE_ID } from "./mongohighlight";
import { suggestCompletion } from "./autosuggest";
import type { DriverKind } from "./types";
import { t } from "./i18n";

const SNIPPETS: Array<{ label: string; insertText: string; detail: string }> = [
  { label: "sel", detail: "SELECT … FROM … WHERE", insertText: "SELECT ${1:*}\nFROM ${2:table}\nWHERE ${3:1 = 1};" },
  { label: "selc", detail: "SELECT COUNT(*)", insertText: "SELECT COUNT(*) AS total\nFROM ${1:table};" },
  { label: "ins", detail: "INSERT INTO … VALUES", insertText: "INSERT INTO ${1:table} (${2:columns})\nVALUES (${3:values});" },
  { label: "upd", detail: "UPDATE … SET … WHERE", insertText: "UPDATE ${1:table}\nSET ${2:column} = ${3:value}\nWHERE ${4:condition};" },
  { label: "del", detail: "DELETE FROM … WHERE", insertText: "DELETE FROM ${1:table}\nWHERE ${2:condition};" },
  { label: "cte", detail: "WITH … AS (…)", insertText: "WITH ${1:cte} AS (\n    SELECT ${2:*}\n    FROM ${3:table}\n)\nSELECT *\nFROM ${1:cte};" },
];

// O provider é global do Monaco; a aba ativa define de qual conexão vêm
// tabelas e colunas.
let activeProfileId: string | null = null;
let activeDriver: DriverKind | null = null;
let registered = false;

export function setCompletionProfile(profileId: string | null, driver: DriverKind | null = null): void {
  activeProfileId = profileId;
  activeDriver = driver;
}

// Histórico (SQL das execuções, mais recente primeiro) para o autosuggest
// estilo shell. Atualizado pelo App quando o histórico muda.
let autosuggestHistory: string[] = [];
export function setAutosuggestHistory(sqls: string[]): void {
  autosuggestHistory = sqls;
}

/** Conjunto de tabelas conhecidas (bare + schema.tabela), minúsculas. */
function knownTables(): Set<string> {
  const set = new Set<string>();
  const catalog = activeProfileId ? completionCatalogFor(activeProfileId) : undefined;
  if (!catalog) return set;
  for (const [ns, tables] of catalog.tables) {
    for (const t of tables) {
      set.add(t.toLowerCase());
      set.add(`${ns}.${t}`.toLowerCase());
    }
  }
  return set;
}

/** Inspeção inline: sublinha tabelas referenciadas que não existem no schema.
 *  Conservador — só marca quando o catálogo está carregado e a referência é
 *  um identificador simples (não subquery, não CTE, não alias). */
function validateModel(monaco: typeof monacoNs, model: monacoNs.editor.ITextModel): void {
  if (model.getLanguageId() !== "sql") return;
  const known = knownTables();
  if (known.size === 0) {
    monaco.editor.setModelMarkers(model, "beltran", []);
    return;
  }
  const text = model.getValue();
  const ctes = collectCtes(text);
  const markers: monacoNs.editor.IMarkerData[] = [];

  // captura o identificador logo após FROM/JOIN (referências de leitura)
  const re = /\b(from|join)\s+([a-zA-Z_][\w$]*(?:\.[a-zA-Z_][\w$]*)?)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const ident = m[2];
    const lower = ident.toLowerCase();
    if (RESERVED.has(lower) || ctes.has(lower)) continue;
    if (known.has(lower)) continue;
    // desconhecida → aviso
    const start = m.index + m[0].length - ident.length;
    const s = model.getPositionAt(start);
    const e = model.getPositionAt(start + ident.length);
    markers.push({
      severity: monaco.MarkerSeverity.Warning,
      message: t("editor.unknownTable", { name: ident }),
      startLineNumber: s.lineNumber,
      startColumn: s.column,
      endLineNumber: e.lineNumber,
      endColumn: e.column,
    });
  }
  monaco.editor.setModelMarkers(model, "beltran", markers);
}

export function registerSqlCompletion(monaco: typeof monacoNs): void {
  if (registered) return;
  registered = true;

  // ---- Autocomplete (keywords, snippets, schemas, tabelas, colunas) ----
  // A montagem das sugestões vive em ./sqlcomplete (puro, testável); aqui só
  // mapeamos para o formato do Monaco (range, ícones, snippets).
  const kindMap: Record<CompletionKind, monacoNs.languages.CompletionItemKind> = {
    column: monaco.languages.CompletionItemKind.Field,
    table: monaco.languages.CompletionItemKind.Class,
    schema: monaco.languages.CompletionItemKind.Module,
    join: monaco.languages.CompletionItemKind.Snippet,
    keyword: monaco.languages.CompletionItemKind.Keyword,
    function: monaco.languages.CompletionItemKind.Function,
  };

  const queryCompletions: monacoNs.languages.CompletionItemProvider = {
    triggerCharacters: ["."],
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range: monacoNs.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const suggestions: monacoNs.languages.CompletionItem[] = [];
      const catalog = activeProfileId ? completionCatalogFor(activeProfileId) : undefined;
      const lineBefore = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1);

      // MongoDB: autocomplete próprio (coleções/métodos/campos/operadores),
      // sem a lógica e os snippets de SQL.
      if (activeDriver === "mongodb") {
        const mongoKind: Record<string, monacoNs.languages.CompletionItemKind> = {
          collection: monaco.languages.CompletionItemKind.Class,
          field: monaco.languages.CompletionItemKind.Field,
          operator: monaco.languages.CompletionItemKind.Keyword,
          method: monaco.languages.CompletionItemKind.Method,
        };
        const textBeforeCursor = model.getValueInRange({
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: position.lineNumber,
          endColumn: position.column,
        });
        for (const item of buildMongoCompletions({
          catalog,
          fullText: model.getValue(),
          textBeforeCursor,
          lineBefore,
        })) {
          suggestions.push({
            label: item.label,
            kind: mongoKind[item.kind],
            insertText: item.insertText,
            range,
            detail: item.detail,
            sortText: item.sortText,
          });
        }
        return { suggestions };
      }

      for (const item of buildCompletions({
        catalog,
        fullText: model.getValue(),
        lineBefore,
        functions: functionsForDriver(activeDriver),
      })) {
        suggestions.push({
          label: item.label,
          kind: kindMap[item.kind],
          insertText: item.insertText,
          // funções entram como snippet: `nome($0)` posiciona o cursor.
          insertTextRules:
            item.kind === "function"
              ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
              : undefined,
          range,
          detail: item.detail,
          sortText: item.sortText,
        });
      }

      // Snippets estáticos e do usuário (inserção com placeholders) ficam no
      // provider — dependem do runtime do editor, não da lógica pura.
      for (const s of SNIPPETS) {
        suggestions.push({
          label: s.label,
          kind: monaco.languages.CompletionItemKind.Snippet,
          insertText: s.insertText,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range,
          detail: s.detail,
          sortText: "0" + s.label,
        });
      }
      for (const s of loadUserSnippets()) {
        if (!s.prefix) continue;
        suggestions.push({
          label: s.prefix,
          kind: monaco.languages.CompletionItemKind.Snippet,
          insertText: s.body,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range,
          detail: t("editor.userSnippet"),
          sortText: "0" + s.prefix,
        });
      }
      return { suggestions };
    },
  };
  monaco.languages.registerCompletionItemProvider("sql", queryCompletions);
  // O MongoDB tem realce próprio (mongohighlight.ts), mas o mesmo provedor (ramo `mongodb` acima).
  monaco.languages.registerCompletionItemProvider(MONGO_LANGUAGE_ID, queryCompletions);

  // ---- Autocomplete do MCP (verbos, tools, resources, prompts, argumentos) ----
  const mcpKind: Record<McpCompletionKind, monacoNs.languages.CompletionItemKind> = {
    verb: monaco.languages.CompletionItemKind.Keyword,
    tool: monaco.languages.CompletionItemKind.Method,
    resource: monaco.languages.CompletionItemKind.File,
    prompt: monaco.languages.CompletionItemKind.Interface,
    arg: monaco.languages.CompletionItemKind.Field,
  };
  monaco.languages.registerCompletionItemProvider(MCP_LANGUAGE_ID, {
    triggerCharacters: [" ", "{"],
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range: monacoNs.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const lineBefore = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1);
      const catalog = activeProfileId ? mcpCatalogFor(activeProfileId) : undefined;
      const suggestions = buildMcpCompletions({ catalog, lineBefore }).map((item) => ({
        label: item.label,
        kind: mcpKind[item.kind],
        insertText: item.insertText,
        range,
        detail: item.detail,
        sortText: item.sortText,
      }));
      return { suggestions };
    },
  });

  // ---- Autosuggest estilo shell (fish/zsh): completa o RESTO da consulta a
  //      partir do histórico como texto fantasma; Tab aceita. Só quando o cursor
  //      está no FIM do buffer (como no shell). Senhas ofuscadas. ----
  const historyGhost: monacoNs.languages.InlineCompletionsProvider = {
    provideInlineCompletions(model, position) {
      const lastLine = model.getLineCount();
      const atEnd =
        position.lineNumber === lastLine && position.column === model.getLineMaxColumn(lastLine);
      if (!atEnd) return { items: [] };
      const prefix = model.getValueInRange({
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: position.lineNumber,
        endColumn: position.column,
      });
      const ghost = suggestCompletion(prefix, autosuggestHistory);
      if (!ghost) return { items: [] };
      return {
        items: [
          {
            insertText: ghost,
            range: new monaco.Range(
              position.lineNumber,
              position.column,
              position.lineNumber,
              position.column,
            ),
          },
        ],
      };
    },
    disposeInlineCompletions() {
      // sugestões são strings efêmeras — nada a liberar
    },
  };
  monaco.languages.registerInlineCompletionsProvider("sql", historyGhost);
  monaco.languages.registerInlineCompletionsProvider(MONGO_LANGUAGE_ID, historyGhost);

  // ---- Quick-doc: hover numa tabela/alias mostra as colunas ----
  monaco.languages.registerHoverProvider("sql", {
    provideHover(model, position) {
      const catalog = activeProfileId ? completionCatalogFor(activeProfileId) : undefined;
      if (!catalog) return null;
      const w = model.getWordAtPosition(position);
      if (!w) return null;
      const name = w.word.toLowerCase();
      // resolve alias → tabela
      const aliases = collectAliases(model.getValue());
      const resolved = aliases.get(name);
      const target = (resolved ? resolved.split(".").pop()! : name).toLowerCase();
      // acha a tabela e suas colunas
      for (const [key, cols] of catalog.columns) {
        const [ns, table] = key.split(".");
        if (table.toLowerCase() === target) {
          const list = cols
            .slice(0, 40)
            .map((c) => `- \`${c.name}\`${c.type ? ` — ${c.type}` : ""}`)
            .join("\n");
          return {
            range: {
              startLineNumber: position.lineNumber,
              endLineNumber: position.lineNumber,
              startColumn: w.startColumn,
              endColumn: w.endColumn,
            },
            contents: [
              { value: `**${ns}.${table}**${resolved ? ` (alias \`${w.word}\`)` : ""}` },
              { value: list || `_${t("editor.noCachedColumns")}_` },
            ],
          };
        }
      }
      return null;
    },
  });

  // ---- Inspeção inline em cada modelo SQL ----
  const attach = (model: monacoNs.editor.ITextModel) => {
    if (model.getLanguageId() !== "sql") return;
    validateModel(monaco, model);
    let timer: ReturnType<typeof setTimeout> | undefined;
    model.onDidChangeContent(() => {
      clearTimeout(timer);
      timer = setTimeout(() => validateModel(monaco, model), 400);
    });
  };
  monaco.editor.getModels().forEach(attach);
  monaco.editor.onDidCreateModel(attach);
}

/** Revalida todos os modelos SQL — chamar quando o catálogo de uma conexão
 *  termina de carregar (senão tudo apareceria como "desconhecido"). */
export function revalidateAll(monaco: typeof monacoNs): void {
  monaco.editor.getModels().forEach((m) => validateModel(monaco, m));
}
