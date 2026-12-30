import { describe, expect, it } from "vitest";
import { editorLanguageFor } from "./editorlang";

describe("editorLanguageFor", () => {
  it("cada engine com o seu realce", () => {
    expect(editorLanguageFor("mongodb")).toBe("mongo-shell");
    expect(editorLanguageFor("mcp")).toBe("mcp-dsl");
    expect(editorLanguageFor("postgres")).toBe("sql");
    expect(editorLanguageFor(undefined)).toBe("sql");
  });
});
