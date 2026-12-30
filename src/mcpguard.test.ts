import { describe, it, expect } from "vitest";
import { mcpToolInvoked, mcpIsSideEffect } from "./mcpguard";

describe("mcpToolInvoked", () => {
  it("verbos de leitura → null", () => {
    expect(mcpToolInvoked("tools")).toBeNull();
    expect(mcpToolInvoked("read file:///x")).toBeNull();
    expect(mcpToolInvoked("info")).toBeNull();
    expect(mcpToolInvoked("prompt resumo { a: 1 }")).toBeNull();
  });
  it("call <tool> → nome da tool", () => {
    expect(mcpToolInvoked("call write_file { path: 'x' }")).toBe("write_file");
  });
  it("bareword → a própria tool", () => {
    expect(mcpToolInvoked("list_directory { path: '/x' }")).toBe("list_directory");
  });
});

describe("mcpIsSideEffect", () => {
  it("tools que mutam → true", () => {
    expect(mcpIsSideEffect("call write_file { path: 'x' }")).toBe(true);
    expect(mcpIsSideEffect("delete_file { path: 'x' }")).toBe(true);
    expect(mcpIsSideEffect("create_directory { path: 'x' }")).toBe(true);
    expect(mcpIsSideEffect("move_file { from: 'a', to: 'b' }")).toBe(true);
  });
  it("tools/verbos de leitura → false", () => {
    expect(mcpIsSideEffect("list_directory { path: '/x' }")).toBe(false);
    expect(mcpIsSideEffect("read_text_file { path: 'x' }")).toBe(false);
    expect(mcpIsSideEffect("call get_file_info { path: 'x' }")).toBe(false);
    expect(mcpIsSideEffect("tools")).toBe(false);
    expect(mcpIsSideEffect("read file:///x")).toBe(false);
  });
});
