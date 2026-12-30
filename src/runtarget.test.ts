import { describe, expect, it } from "vitest";
import { runTargetFor } from "./runtarget";
import type { ConnectionProfile } from "./types";

const p = (id: string) => ({ id, name: id }) as ConnectionProfile;

describe("runTargetFor", () => {
  it("sem conexões cadastradas, não há o que conectar", () => {
    expect(runTargetFor({ profileId: "a" }, [], [])).toEqual({ kind: "none", reason: "noConnections" });
  });

  it("conecta direto na conexão da própria aba, mesmo havendo outras compatíveis", () => {
    const all = [p("a"), p("b"), p("c")];
    expect(runTargetFor({ profileId: "b" }, all, all)).toEqual({ kind: "connect", profileId: "b" });
  });

  it("aba sem conexão própria: a única compatível conecta direto", () => {
    expect(runTargetFor({ profileId: "sumiu" }, [p("a"), p("x")], [p("a")])).toEqual({
      kind: "connect",
      profileId: "a",
    });
  });

  it("aba sem conexão própria e várias compatíveis: pede para escolher", () => {
    const compat = [p("a"), p("b")];
    expect(runTargetFor({ profileId: "sumiu" }, compat, compat)).toEqual({ kind: "pick", options: compat });
  });

  it("nenhuma compatível: avisa em vez de oferecer menu vazio", () => {
    expect(runTargetFor({ profileId: "sumiu" }, [p("a")], [])).toEqual({ kind: "none", reason: "noCompatible" });
  });
});
