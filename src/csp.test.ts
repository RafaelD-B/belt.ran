import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const conf = JSON.parse(
  readFileSync(resolve(__dirname, "../src-tauri/tauri.conf.json"), "utf8"),
);
const csp: string = conf.app?.security?.csp ?? "";
const directive = (name: string) =>
  csp.split(";").map((d: string) => d.trim()).find((d: string) => d.startsWith(name)) ?? "";

describe("CSP da webview (F-02)", () => {
  it("script-src forte: 'self', sem unsafe-eval e sem origem remota", () => {
    expect(csp).not.toBe("");
    const scriptSrc = directive("script-src");
    expect(scriptSrc).toContain("'self'");
    expect(scriptSrc).not.toContain("unsafe-eval");
    expect(scriptSrc).not.toContain("unsafe-inline");
    expect(scriptSrc).not.toMatch(/https?:\/\//); // nenhum CDN em script-src
  });

  it("worker-src com blob: e connect-src com a API da Anthropic", () => {
    expect(directive("worker-src")).toContain("blob:");
    const connect = directive("connect-src");
    expect(connect).toContain("'self'");
    expect(connect).toContain("https://api.anthropic.com");
  });
});

describe("Monaco empacotado localmente (F-05)", () => {
  const setup = readFileSync(resolve(__dirname, "./monaco-setup.ts"), "utf8");

  it("loader aponta para o bundle, não para o CDN", () => {
    expect(setup).toContain("loader.config");
    // core slim (editor.api) — sem as ~90 linguagens/serviços built-in
    expect(setup).toMatch(/import \* as monaco from "monaco-editor\/esm\/vs\/editor\/editor\.api"/);
    expect(setup).toContain("editor.worker?worker");
    expect(setup).not.toContain("jsdelivr");
  });

  it('registra a linguagem "sql" à mão (não vem das basic-languages)', () => {
    expect(setup).toContain('languages.register({ id: "sql" })');
  });
});
