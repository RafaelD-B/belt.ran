/// <reference types="vite/client" />

// O core slim do Monaco (`editor.api`) tem a mesma API pública de "monaco-editor",
// mas o subpath não expõe a condição "types" no package.json — declaramos aqui
// para manter a tipagem completa sem `@ts-ignore`.
declare module "monaco-editor/esm/vs/editor/editor.api" {
  export * from "monaco-editor";
}
