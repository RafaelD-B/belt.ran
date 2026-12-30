import { beforeEach, describe, expect, it } from "vitest";
import {
  addUserSnippet,
  loadUserSnippets,
  removeUserSnippet,
  updateUserSnippet,
} from "./usersnippets";

beforeEach(() => localStorage.clear());

describe("snippets do usuário", () => {
  it("adiciona, edita e remove", () => {
    let list = addUserSnippet("sel10", "SELECT * FROM ${1:t} LIMIT 10;");
    expect(list).toHaveLength(1);
    expect(list[0].prefix).toBe("sel10");

    const id = list[0].id;
    list = updateUserSnippet(id, "top10", "SELECT 1");
    expect(list[0].prefix).toBe("top10");
    expect(list[0].body).toBe("SELECT 1");

    list = removeUserSnippet(id);
    expect(list).toHaveLength(0);
  });

  it("persiste entre leituras", () => {
    addUserSnippet("a", "SELECT 1");
    expect(loadUserSnippets()).toHaveLength(1);
  });

  it("prefixo é trimado", () => {
    const list = addUserSnippet("  sel  ", "SELECT 1");
    expect(list[0].prefix).toBe("sel");
  });
});
