// Realce de sintaxe para a DSL do MCP (a "consulta" de um servidor MCP).
// Não é SQL — os verbos são info/tools/call/read/prompt/… então registramos
// uma linguagem Monaco própria que emite os MESMOS tokens dos temas
// (keyword/string/number/identifier/predefined/delimiter), reaproveitando as
// cores já definidas em theme.ts. Sem estados persistentes: as regras cobrem
// comando + alvo (tool/uri) + JSON dos argumentos.

import type * as monacoNs from "monaco-editor";

export const MCP_LANGUAGE_ID = "mcp-dsl";

export function registerMcpLanguage(monaco: typeof monacoNs): void {
  // Idempotente: não registra duas vezes (StrictMount / re-mount).
  if (monaco.languages.getLanguages().some((l) => l.id === MCP_LANGUAGE_ID)) return;

  monaco.languages.register({ id: MCP_LANGUAGE_ID });

  monaco.languages.setMonarchTokensProvider(MCP_LANGUAGE_ID, {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    tokenizer: {
      root: [
        [/#.*$/, "comment"],
        // "call <tool>", "read <uri>", "prompt <nome>": o ALVO ganha destaque.
        [/\b(call|tool|prompt|read|resource)\b(\s+)([^\s{}"']+)/, ["keyword", "white", "predefined"]],
        // Tool direta (estilo shell, sem `call`): nome logo antes de `{`.
        [/[A-Za-z_][\w-]*(?=\s*\{)/, "predefined"],
        // Verbos sem alvo.
        [/\b(info|server|tools|resources|templates|resource-templates|prompts|ping)\b/, "keyword"],
        // URIs soltas (demo://…, file://…).
        [/[a-zA-Z][\w+.-]*:\/\/[^\s{}"']+/, "string"],
        [/"([^"\\]|\\.)*"/, "string"],
        [/'([^'\\]|\\.)*'/, "string"],
        [/\b(true|false|null)\b/, "keyword"],
        [/-?\d+(\.\d+)?/, "number"],
        // Chave de JSON dos argumentos (identificador seguido de `:`).
        [/[A-Za-z_]\w*(?=\s*:)/, "identifier"],
        [/[{}[\],:]/, "delimiter"],
        [/[A-Za-z_][\w-]*/, "identifier"],
        [/\s+/, "white"],
      ],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
  });

  // Fecha aspas/chaves automaticamente, igual às outras linguagens.
  monaco.languages.setLanguageConfiguration(MCP_LANGUAGE_ID, {
    brackets: [
      ["{", "}"],
      ["[", "]"],
    ],
    autoClosingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: '"', close: '"' },
      { open: "'", close: "'" },
    ],
    surroundingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: '"', close: '"' },
    ],
  });
}
