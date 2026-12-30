// Empacota o Monaco no bundle (F-05): por padrão o @monaco-editor/react baixa o
// editor de um CDN externo em runtime. Apontamos o loader para o pacote local e
// registramos o web worker via Vite, para o app funcionar offline e sob uma CSP
// com `script-src 'self'` (sem depender de CDN).
//
// Startup/bundle: usamos `edcore.main` — o editor com TODAS as contribuições
// (autocomplete/suggest, find, hover, clipboard/copiar, etc.), mas SEM as ~90
// linguagens "basic" nem os serviços de TS/JSON/CSS/HTML (que o app não usa).
// Corta a maior parte do bundle e mantém as features do editor.
// (Regressão anterior: `editor.api` puro NÃO traz o suggestController → o
//  autocomplete morria silenciosamente, pois não havia widget para exibi-lo.)
// O tokenizer de SQL é importado explicitamente em `sqlhighlight.ts`.
import { loader } from "@monaco-editor/react";
// Tipos/namespace vêm do `editor.api` (é o que tem .d.ts); as CONTRIBUIÇÕES do
// editor (suggest/find/clipboard/hover…) entram pelo side-effect do `edcore.main`,
// que registra tudo no mesmo módulo singleton do editor.api.
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import "monaco-editor/esm/vs/editor/edcore.main";
import { registerEditorLanguages } from "./editorlang";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";

// O editor SQL usa só o worker base (linguagens "basic" rodam na thread principal).
self.MonacoEnvironment = {
  getWorker() {
    return new EditorWorker();
  },
};

// Sem as linguagens "basic", o id "sql" não vem pré-registrado — registramos
// aqui (síncrono, no load do módulo) para o modelo do editor já nascer como SQL
// e os providers de highlight/completion/hover encontrarem a linguagem.
monaco.languages.register({ id: "sql" });
// Linguagens próprias (MCP, MongoDB) também já no load: o modelo de uma aba Mongo nasce com o realce certo.
registerEditorLanguages(monaco as unknown as Parameters<typeof registerEditorLanguages>[0]);

loader.config({ monaco });

// O Monaco mede a largura dos caracteres ao criar o editor; se a fonte empacotada ainda não
// carregou, ele mede a de fallback e o cursor/seleção ficam desalinhados. Remede ao carregar.
if (typeof document !== "undefined" && document.fonts) {
  void document.fonts.ready.then(() => monaco.editor.remeasureFonts());
}
