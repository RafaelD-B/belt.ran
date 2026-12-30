import { describe, it, expect } from "vitest";
import { functionsForDriver } from "./sqlfunctions";
import { setLang } from "./i18n";

const names = (driver: Parameters<typeof functionsForDriver>[0]) =>
  functionsForDriver(driver).map((f) => f.name);

describe("functionsForDriver", () => {
  it("Postgres traz funções do dialeto + comuns", () => {
    const n = names("postgres");
    expect(n).toContain("STRING_AGG"); // específica do PG
    expect(n).toContain("COALESCE"); // comum
  });

  it("SQL Server traz ISNULL/GETDATE (e não IFNULL do MySQL)", () => {
    const n = names("sqlserver");
    expect(n).toContain("ISNULL");
    expect(n).toContain("GETDATE");
    expect(n).not.toContain("IFNULL");
  });

  it("MySQL traz IFNULL/GROUP_CONCAT", () => {
    const n = names("mysql");
    expect(n).toContain("IFNULL");
    expect(n).toContain("GROUP_CONCAT");
  });

  it("Doris herda a família mysql", () => {
    expect(names("doris")).toEqual(names("mysql"));
  });

  it("driver nulo → só o conjunto comum", () => {
    const n = names(null);
    expect(n).toContain("COALESCE");
    expect(n).not.toContain("STRING_AGG");
  });

  it("não há nomes duplicados", () => {
    const n = names("postgres");
    expect(new Set(n).size).toBe(n.length);
  });
});

describe("functionsForDriver — descrição no idioma da UI", () => {
  it("traduz só a descrição; a assinatura fica como na documentação", () => {
    const avg = () => functionsForDriver("postgres").find((f) => f.name === "AVG")?.detail;
    setLang("en");
    expect(avg()).toBe("AVG(expr) · average");
    setLang("pt");
    expect(avg()).toBe("AVG(expr) · média");
    setLang("en");
  });
});
