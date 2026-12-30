// ▶ na margem do editor, na 1ª linha de cada comando: clicar roda aquele
// comando. Os limites vêm das mesmas regras do F5 — SQL (sqlcursor.ts) ou MongoDB (mongoscript.ts),
// então o ▶ sempre marca exatamente o que o F5 rodaria.

import type * as monacoNs from "monaco-editor";
import { statementBounds } from "./sqlcursor";
import { mongoStatements } from "./mongoscript";
import { MONGO_LANGUAGE_ID } from "./mongohighlight";
import { t } from "./i18n";

/** Linhas (1-based) onde começa cada comando do texto. Puro/testável. */
export function statementStartLines(text: string, language: string): number[] {
  const starts: number[] =
    language === MONGO_LANGUAGE_ID
      ? mongoStatements(text)
          .filter((s) => !/^use\s/i.test(s.text)) // `use banco` só troca o banco: sem ▶ próprio
          .map((s) => s.start)
      : language === "sql"
        ? statementBounds(text).map(([a]) => {
            // pula espaços e comentários de linha no começo do trecho
            let i = a;
            for (;;) {
              while (i < text.length && /\s/.test(text[i])) i++;
              if (text.startsWith("--", i)) {
                const nl = text.indexOf("\n", i);
                if (nl < 0) return text.length;
                i = nl + 1;
                continue;
              }
              return i;
            }
          })
        : [];
  const lines = new Set<number>();
  for (const off of starts) {
    if (off >= text.length) continue;
    let line = 1;
    for (let i = 0; i < off; i++) if (text.charCodeAt(i) === 10) line++;
    lines.add(line);
  }
  return [...lines].sort((a, b) => a - b);
}

/** Liga o ▶ no editor. `run` executa o comando sob o cursor (o ▶ põe o cursor na linha antes). */
export function registerRunGutter(
  editor: monacoNs.editor.IStandaloneCodeEditor,
  monaco: typeof monacoNs,
  run: () => void,
): void {
  const deco = editor.createDecorationsCollection();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    const model = editor.getModel();
    if (!model) return deco.clear();
    const lines = statementStartLines(model.getValue(), model.getLanguageId());
    deco.set(
      lines.map((line) => ({
        range: new monaco.Range(line, 1, line, 1),
        options: { glyphMarginClassName: "run-glyph", glyphMarginHoverMessage: { value: t("editor.runThis") } },
      })),
    );
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 150);
  };
  refresh();
  editor.onDidChangeModelContent(schedule);
  editor.onDidChangeModel(refresh);
  editor.onDidChangeModelLanguage(refresh);
  editor.onMouseDown((e) => {
    if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
    const line = e.target.position?.lineNumber;
    if (!line || !deco.getRanges().some((r) => r.startLineNumber === line)) return;
    editor.setPosition({ lineNumber: line, column: 1 });
    editor.focus();
    run();
  });
}
