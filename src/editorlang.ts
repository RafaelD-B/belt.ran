// Linguagem do editor por engine: cada banco tem o seu realce. MCP e MongoDB têm linguagem
// própria (mcphighlight.ts, mongohighlight.ts); o resto é SQL (sqlhighlight.ts).

import type * as monacoNs from "monaco-editor";
import type { DriverKind } from "./types";
import { MCP_LANGUAGE_ID, registerMcpLanguage } from "./mcphighlight";
import { MONGO_LANGUAGE_ID, registerMongoLanguage } from "./mongohighlight";

export function editorLanguageFor(driver: DriverKind | undefined): string {
  if (driver === "mcp") return MCP_LANGUAGE_ID;
  if (driver === "mongodb") return MONGO_LANGUAGE_ID;
  return "sql";
}

/** Registra as linguagens próprias (idempotente). */
export function registerEditorLanguages(monaco: typeof monacoNs): void {
  registerMcpLanguage(monaco);
  registerMongoLanguage(monaco);
}
