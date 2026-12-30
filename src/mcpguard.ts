// Guarda para chamadas de tool MCP com efeito colateral. A DSL do MCP usa
// `call <tool>`/bareword, então a guarda SQL genérica (que trata `call` como
// escrita) bloquearia até leituras (`read_file`, `list_directory`). Aqui
// discriminamos: verbos de leitura da DSL (read/resources/prompts/info/…) e
// tools cujo nome indica leitura passam livres; só as que MUTAM (write/create/
// delete/move…) pedem confirmação em produção e são bloqueadas em só-leitura.
//
// Heurística por nome (o protocolo tem `annotations.destructiveHint`, ainda não
// capturado no catálogo) — conservadora: na dúvida, NÃO trata como escrita.

const READ_VERBS = new Set([
  "info",
  "server",
  "tools",
  "resources",
  "templates",
  "resource-templates",
  "prompts",
  "prompt",
  "read",
  "resource",
  "ping",
]);

// Prefixos de nome de tool que indicam mutação/efeito colateral.
const WRITE_TOOL_RE =
  /^(write|create|delete|remove|destroy|move|rename|update|set|edit|put|append|drop|mkdir|insert|upsert|patch|save|send|publish|post|revoke|grant|kill|deploy|clear|reset|truncate|exec|execute|make)/i;

/** Nome da tool referenciada pelo comando, ou null se for verbo de leitura. */
export function mcpToolInvoked(sql: string): string | null {
  const t = sql.trim().replace(/;+\s*$/, "");
  if (!t) return null;
  const [head, ...rest] = t.split(/\s+/);
  const h = head.toLowerCase();
  if (READ_VERBS.has(h)) return null; // leitura pura
  if (h === "call" || h === "tool") return rest[0] ?? null; // call <tool>
  return head; // bareword estilo shell → é a própria tool
}

/** True se o comando MCP chama uma tool que provavelmente tem efeito colateral. */
export function mcpIsSideEffect(sql: string): boolean {
  const tool = mcpToolInvoked(sql);
  return tool != null && WRITE_TOOL_RE.test(tool);
}
