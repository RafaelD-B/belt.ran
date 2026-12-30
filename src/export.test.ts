import { beforeEach, describe, expect, it, vi } from "vitest";

// Captura o que seria gravado no disco, sem tocar no Tauri.
const invoked: Array<{ cmd: string; args: unknown }> = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: unknown) => {
    invoked.push({ cmd, args });
    return Promise.resolve();
  },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: () => Promise.resolve("/tmp/out"),
}));

import { exportResultSets, resultSetsToTsv } from "./export";
import type { ResultSet } from "./types";

const rs = (name: string, val: string): ResultSet => ({
  columns: [{ name, type_name: "" }],
  rows: [[val]],
  truncated: false,
  affected_rows: null,
});

beforeEach(() => {
  invoked.length = 0;
});

describe("exportResultSets — TODOS os result sets", () => {
  it("CSV concatena os três resultados (não só o primeiro)", async () => {
    await exportResultSets([rs("a", "1"), rs("b", "2"), rs("c", "3")], "csv");
    const content = invoked.find((i) => i.cmd === "save_text_file")?.args as { content: string };
    expect(content.content).toContain("a");
    expect(content.content).toContain("b");
    expect(content.content).toContain("c");
  });

  it("JSON traz um bloco por resultado", async () => {
    await exportResultSets([rs("a", "1"), rs("b", "2")], "json");
    const content = invoked.find((i) => i.cmd === "save_text_file")?.args as { content: string };
    const obj = JSON.parse(content.content) as Record<string, unknown>;
    expect(Object.keys(obj)).toHaveLength(2);
  });
});

describe("resultSetsToTsv — Copiar tudo com vários resultados", () => {
  it("inclui todos os result sets (não só o primeiro)", () => {
    const tsv = resultSetsToTsv([rs("a", "1"), rs("b", "2"), rs("c", "3")]);
    expect(tsv).toContain("a");
    expect(tsv).toContain("b");
    expect(tsv).toContain("c");
    // Blocos separados por linha em branco (cabeçalho + valores por resultado).
    expect(tsv.split("\n\n")).toHaveLength(3);
  });

  it("pula result sets sem colunas (INSERT/DDL)", () => {
    const affected: ResultSet = { columns: [], rows: [], truncated: false, affected_rows: 5 };
    const tsv = resultSetsToTsv([rs("a", "1"), affected, rs("b", "2")]);
    expect(tsv.split("\n\n")).toHaveLength(2);
  });
});
