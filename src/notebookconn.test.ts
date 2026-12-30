import { describe, it, expect } from "vitest";
import {
  effectiveProfileId,
  cellConnDiffers,
  setCellConn,
  pickCellSession,
} from "./notebookconn";
import type { NotebookCell } from "./types";

const cell = (profileId?: string): NotebookCell => ({
  id: "c1",
  kind: "sql",
  text: "SELECT 1",
  ...(profileId ? { profileId } : {}),
});

describe("effectiveProfileId", () => {
  it("usa a conexão própria da célula quando definida", () => {
    expect(effectiveProfileId(cell("pg"), "mssql")).toBe("pg");
  });

  it("herda a conexão do caderno quando a célula não tem própria", () => {
    expect(effectiveProfileId(cell(), "mssql")).toBe("mssql");
  });
});

describe("pickCellSession", () => {
  it("resolve a sessão da conexão efetiva (própria pelo mapa, herdada pela do caderno)", () => {
    // célula com conexão própria → sessão do mapa daquela conexão
    expect(pickCellSession(cell("pg"), "mssql", "sess-mssql", { pg: "sess-pg" })).toEqual({
      sessionId: "sess-pg",
    });
    // célula sem conexão própria → sessão do caderno
    expect(pickCellSession(cell(), "mssql", "sess-mssql", {})).toEqual({
      sessionId: "sess-mssql",
    });
  });

  it("sinaliza desconectado quando a conexão efetiva não tem sessão viva", () => {
    // própria sem sessão no mapa
    expect(pickCellSession(cell("pg"), "mssql", "sess-mssql", {})).toEqual({
      error: "disconnected",
    });
    // herdada, mas o caderno está desconectado
    expect(pickCellSession(cell(), "mssql", null, {})).toEqual({ error: "disconnected" });
  });
});

describe("cellConnDiffers", () => {
  it("difere só quando a célula tem conexão própria diferente da do caderno", () => {
    expect(cellConnDiffers(cell("pg"), "mssql")).toBe(true); // própria e diferente
    expect(cellConnDiffers(cell("mssql"), "mssql")).toBe(false); // própria mas igual
    expect(cellConnDiffers(cell(), "mssql")).toBe(false); // herda → não difere
  });
});

describe("setCellConn", () => {
  it("define e limpa a conexão da célula", () => {
    const set = setCellConn(cell(), "pg");
    expect(set.profileId).toBe("pg");
    const cleared = setCellConn(set, null);
    expect(cleared.profileId).toBeUndefined();
    expect("profileId" in cleared).toBe(false); // limpa de verdade, não vira undefined explícito
  });
});
