import { describe, it, expect } from "vitest";
import { buildMcpCompletions, parseArgNames, type McpCatalog } from "./mcpcomplete";

const catalog: McpCatalog = {
  tools: [
    { name: "list_directory", detail: "lista", args: ["path"] },
    { name: "echo", detail: "eco", args: ["message"] },
  ],
  resources: [{ uri: "file:///a.md", name: "a.md", detail: "" }],
  prompts: [{ name: "resumo", detail: "", args: ["texto", "idioma"] }],
};

describe("parseArgNames", () => {
  it("tira chaves e o * de obrigatório (tools)", () => {
    expect(parseArgNames("{ message*, foo }")).toEqual(["message", "foo"]);
  });
  it("aceita o formato dos prompts (sem chaves)", () => {
    expect(parseArgNames("city*, state")).toEqual(["city", "state"]);
  });
  it("vazio → lista vazia", () => {
    expect(parseArgNames(undefined)).toEqual([]);
    expect(parseArgNames("")).toEqual([]);
  });
});

describe("buildMcpCompletions", () => {
  it("no início sugere verbos + tools", () => {
    const labels = buildMcpCompletions({ catalog, lineBefore: "" }).map((i) => i.label);
    expect(labels).toContain("call");
    expect(labels).toContain("tools");
    expect(labels).toContain("list_directory");
  });

  it("após 'call ' sugere só nomes de tools", () => {
    const items = buildMcpCompletions({ catalog, lineBefore: "call " });
    expect(items.map((i) => i.label)).toEqual(["list_directory", "echo"]);
    expect(items.every((i) => i.kind === "tool")).toBe(true);
  });

  it("após 'read ' sugere URIs de resources", () => {
    const items = buildMcpCompletions({ catalog, lineBefore: "read " });
    expect(items.map((i) => i.label)).toEqual(["file:///a.md"]);
  });

  it("após 'prompt ' sugere nomes de prompts", () => {
    const items = buildMcpCompletions({ catalog, lineBefore: "prompt " });
    expect(items.map((i) => i.label)).toEqual(["resumo"]);
  });

  it("dentro de { } sugere as chaves de argumento da tool", () => {
    const items = buildMcpCompletions({ catalog, lineBefore: "call echo { " });
    expect(items.map((i) => i.label)).toEqual(["message"]);
    expect(items[0].insertText).toBe("message: ");
  });

  it("bareword (sem call) também completa argumentos", () => {
    const items = buildMcpCompletions({ catalog, lineBefore: "list_directory { " });
    expect(items.map((i) => i.label)).toEqual(["path"]);
  });

  it("sem catálogo, ainda sugere os verbos no início", () => {
    const labels = buildMcpCompletions({ catalog: undefined, lineBefore: "" }).map((i) => i.label);
    expect(labels).toContain("info");
    expect(labels).not.toContain("list_directory");
  });
});
