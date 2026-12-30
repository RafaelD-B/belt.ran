import { raw, tx } from "./i18n";
import type { Text } from "./i18n";

// Autocomplete da DSL do MCP (lógica pura + cache por conexão). Diferente do
// SQL: sugere os VERBOS (info/tools/call/read/prompt…), os NOMES das tools do
// servidor conectado, as URIs dos resources, os nomes dos prompts e, dentro do
// `{ … }`, as CHAVES de argumento (do inputSchema). O cache é populado ao
// conectar (prefetchMcpCatalog, em catalog.ts) rodando os comandos de listagem.

export interface McpToolInfo {
  name: string;
  detail: string;
  /** Nomes dos argumentos (do inputSchema). */
  args: string[];
}
export interface McpResourceInfo {
  uri: string;
  name: string;
  detail: string;
}
export interface McpPromptInfo {
  name: string;
  detail: string;
  args: string[];
}
export interface McpCatalog {
  tools: McpToolInfo[];
  resources: McpResourceInfo[];
  prompts: McpPromptInfo[];
}

export type McpCompletionKind = "verb" | "tool" | "resource" | "prompt" | "arg";

export interface McpCompletionItem {
  label: string;
  kind: McpCompletionKind;
  insertText: string;
  detail?: string;
  sortText?: string;
}

const caches = new Map<string, McpCatalog>();

export function mcpCatalogFor(profileId: string): McpCatalog | undefined {
  return caches.get(profileId);
}
export function setMcpCatalog(profileId: string, catalog: McpCatalog): void {
  caches.set(profileId, catalog);
}
export function clearMcpCatalog(profileId: string): void {
  caches.delete(profileId);
}

/** Extrai nomes de argumento do spec compacto: "{ message*, foo }" (tools) ou
 *  "city*, state" (prompts). O `*` de obrigatório é descartado. */
export function parseArgNames(spec: string | undefined): string[] {
  return (spec ?? "")
    .replace(/[{}]/g, "")
    .split(",")
    .map((s) => s.trim().replace(/\*$/, ""))
    .filter(Boolean);
}

const VERBS: Array<{ name: string; detail: Text }> = [
  { name: "info", detail: "mcpc.info" },
  { name: "tools", detail: "mcpc.tools" },
  { name: "call", detail: raw("call <tool> { args }") },
  { name: "resources", detail: "mcpc.resources" },
  { name: "read", detail: raw("read <uri>") },
  { name: "templates", detail: raw("resource templates") },
  { name: "prompts", detail: "mcpc.prompts" },
  { name: "prompt", detail: raw("prompt <name> { args }") },
  { name: "ping", detail: raw("healthcheck") },
];

/** Nome da tool/prompt referenciada na linha (para completar as chaves de arg). */
function targetName(tokens: string[]): string | undefined {
  const first = tokens[0]?.toLowerCase();
  if (first === "call" || first === "tool" || first === "prompt") return tokens[1];
  return tokens[0]; // bareword estilo shell
}

/**
 * Sugestões para a posição atual, a partir do que já foi digitado na linha
 * (`lineBefore` = conteúdo da linha antes da palavra em edição).
 */
export function buildMcpCompletions(args: {
  catalog: McpCatalog | undefined;
  lineBefore: string;
}): McpCompletionItem[] {
  const { catalog, lineBefore } = args;
  const tokens = lineBefore.trimStart().split(/\s+/).filter(Boolean);
  const first = tokens[0]?.toLowerCase();

  // Dentro do `{ … }`: chaves de argumento da tool/prompt da linha.
  if (lineBefore.includes("{") && !lineBefore.includes("}")) {
    if (!catalog) return [];
    const name = targetName(tokens);
    const tool = catalog.tools.find((t) => t.name === name);
    const prompt = catalog.prompts.find((p) => p.name === name);
    const names = tool?.args ?? prompt?.args ?? [];
    return names.map((a) => ({
      label: a,
      kind: "arg" as const,
      insertText: `${a}: `,
      detail: "argumento",
      sortText: "0" + a,
    }));
  }

  // Segunda palavra: alvo conforme o verbo.
  if (tokens.length === 1 && first) {
    if ((first === "call" || first === "tool") && catalog)
      return catalog.tools.map(toolItem);
    if ((first === "read" || first === "resource") && catalog)
      return catalog.resources.map(resourceItem);
    if (first === "prompt" && catalog) return catalog.prompts.map(promptItem);
    return [];
  }

  // Início do comando: verbos + tools diretas (atalho estilo shell).
  if (tokens.length === 0) {
    const verbs: McpCompletionItem[] = VERBS.map((v) => ({
      label: v.name,
      kind: "verb",
      insertText: v.name + " ",
      detail: tx(v.detail),
      sortText: "1" + v.name,
    }));
    const tools = catalog?.tools.map(toolItem) ?? [];
    return [...verbs, ...tools];
  }

  return [];
}

function toolItem(t: McpToolInfo): McpCompletionItem {
  return { label: t.name, kind: "tool", insertText: t.name + " ", detail: t.detail || "tool", sortText: "2" + t.name };
}
function resourceItem(r: McpResourceInfo): McpCompletionItem {
  return { label: r.uri, kind: "resource", insertText: r.uri, detail: r.name || "resource", sortText: "2" + r.uri };
}
function promptItem(p: McpPromptInfo): McpCompletionItem {
  return { label: p.name, kind: "prompt", insertText: p.name + " ", detail: p.detail || "prompt", sortText: "2" + p.name };
}
