import { describe, expect, it } from "vitest";
import { idleStreamsToStop } from "./streamidle";

const tab = (id: string, streamId: string | null, done = false) => ({
  id,
  stream: streamId ? { id: streamId, done } : null,
});

describe("idleStreamsToStop", () => {
  const now = 100_000;
  const idle = 60_000;

  it("encerra o stream cuja última atividade passou do limite", () => {
    const tabs = [tab("t1", "s1")];
    const seen = new Map([["s1", now - 61_000]]);
    expect(idleStreamsToStop(tabs, seen, now, idle)).toEqual([{ tabId: "t1", streamId: "s1" }]);
  });

  it("não encerra stream ativo recente", () => {
    const seen = new Map([["s1", now - 10_000]]);
    expect(idleStreamsToStop([tab("t1", "s1")], seen, now, idle)).toEqual([]);
  });

  it("não encerra stream ainda não visto (sem registro)", () => {
    expect(idleStreamsToStop([tab("t1", "s1")], new Map(), now, idle)).toEqual([]);
  });

  it("ignora streams já concluídos e abas sem stream", () => {
    const tabs = [tab("t1", "s1", true), tab("t2", null)];
    const seen = new Map([["s1", now - 999_999]]);
    expect(idleStreamsToStop(tabs, seen, now, idle)).toEqual([]);
  });

  it("encerra vários ociosos de uma vez", () => {
    const tabs = [tab("t1", "s1"), tab("t2", "s2"), tab("t3", "s3")];
    const seen = new Map([
      ["s1", now - 61_000],
      ["s2", now - 5_000], // recente
      ["s3", now - 80_000],
    ]);
    expect(idleStreamsToStop(tabs, seen, now, idle).map((s) => s.streamId)).toEqual(["s1", "s3"]);
  });
});
