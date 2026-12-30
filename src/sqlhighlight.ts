import type { Monaco } from "@monaco-editor/react";
// Definição da linguagem SQL embutida do Monaco (Monarch). Sem tipos exportados.
// Importamos tokenizer (`language`) E configuração (`conf`): como o core slim
// não traz as basic-languages, o `conf` (comentário `--`, brackets, auto-close
// de aspas/parênteses) precisa ser registrado à mão — senão ⌘/ e o auto-close
// param de funcionar.
// @ts-expect-error — módulo interno do monaco-editor
import { language as sqlLanguage, conf as sqlConf } from "monaco-editor/esm/vs/basic-languages/sql/sql";

// Keywords de JOIN → token próprio `keyword.join` (cor dedicada no tema).
const JOIN_RULE: [RegExp, string] = [
  /\b(?:inner|left|right|full|cross|outer|join)\b/i,
  "keyword.join",
];

let registered = false;

/**
 * Estende o tokenizer SQL do Monaco para dar às keywords de JOIN um token
 * próprio, permitindo colori-las à parte. Reaproveita toda a definição base
 * (comentários/strings/números/keywords) e só prepende a regra de join.
 */
export function registerJoinHighlight(monaco: Monaco): void {
  if (registered) return; // provider é global por linguagem — uma vez basta
  const base = sqlLanguage as { tokenizer?: { root?: unknown[] } };
  const root = base?.tokenizer?.root;
  if (!Array.isArray(root)) return; // estrutura inesperada: não mexe
  registered = true;
  // Configuração da linguagem (comentários/brackets/auto-close): perdida com o
  // core slim, então registramos a que vem do módulo base do SQL.
  if (sqlConf) {
    monaco.languages.setLanguageConfiguration(
      "sql",
      sqlConf as Parameters<typeof monaco.languages.setLanguageConfiguration>[1],
    );
  }
  monaco.languages.setMonarchTokensProvider("sql", {
    ...(base as object),
    tokenizer: { ...base.tokenizer, root: [JOIN_RULE, ...root] },
  } as Parameters<typeof monaco.languages.setMonarchTokensProvider>[1]);
}
