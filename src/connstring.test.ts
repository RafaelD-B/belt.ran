import { describe, expect, it } from "vitest";
import { buildConnString, parseConnString } from "./connstring";

describe("buildConnString", () => {
  it("gera URL por driver, sem senha", () => {
    expect(buildConnString({ driver: "postgres", host: "db", port: 5432, user: "u", password: "secreta", database: "app" })).toBe(
      "postgresql://u@db:5432/app",
    );
    expect(buildConnString({ driver: "mysql", host: "h", port: 3306, user: "root", database: "loja" })).toBe(
      "mysql://root@h:3306/loja",
    );
    expect(buildConnString({ driver: "mongodb", host: "h", port: 27017, user: "root" })).toBe(
      "mongodb://root@h:27017",
    );
  });

  it("codifica sslmode do postgres / tls dos demais", () => {
    expect(buildConnString({ driver: "postgres", host: "h", port: 5432, tls: "verifyfull" })).toBe(
      "postgresql://h:5432?sslmode=verify-full",
    );
    expect(buildConnString({ driver: "mysql", host: "h", port: 3306, tls: "require" })).toBe(
      "mysql://h:3306?tls=true",
    );
  });

  it("sqlite não tem URL", () => {
    expect(buildConnString({ driver: "sqlite", database: "/x.db" })).toBe("");
  });

  it("kafka gera/parseia o broker", () => {
    expect(buildConnString({ driver: "kafka", host: "b1", port: 9092 })).toBe("kafka://b1:9092");
    expect(parseConnString("kafka://127.0.0.1:19092")).toMatchObject({
      driver: "kafka",
      host: "127.0.0.1",
      port: 19092,
    });
  });
});

describe("parseConnString", () => {
  it("extrai campos de uma URL completa", () => {
    expect(parseConnString("postgresql://user:pass@host:5432/mydb")).toEqual({
      driver: "postgres",
      host: "host",
      port: 5432,
      user: "user",
      password: "pass",
      database: "mydb",
    });
  });

  it("aceita apelidos e jdbc:", () => {
    expect(parseConnString("jdbc:postgresql://h/db")?.driver).toBe("postgres");
    expect(parseConnString("mariadb://h:3306")?.driver).toBe("mysql");
    expect(parseConnString("mssql://h:1433")?.driver).toBe("sqlserver");
    expect(parseConnString("mongodb+srv://u@cluster")?.driver).toBe("mongodb");
  });

  it("lê TLS de sslmode/tls e do mongodb+srv", () => {
    expect(parseConnString("postgresql://h/db?sslmode=verify-full")?.tls).toBe("verifyfull");
    expect(parseConnString("postgresql://h/db?sslmode=require")?.tls).toBe("require");
    expect(parseConnString("mysql://h?tls=true")?.tls).toBe("require");
    expect(parseConnString("mongodb+srv://u@c")?.tls).toBe("require");
  });

  it("decodifica user/senha com caracteres especiais", () => {
    const p = parseConnString("mysql://bob%40corp:p%40ss@h:3306/db");
    expect(p?.user).toBe("bob@corp");
    expect(p?.password).toBe("p@ss");
  });

  it("caminho de arquivo → sqlite", () => {
    expect(parseConnString("/data/app.db")).toEqual({ driver: "sqlite", database: "/data/app.db" });
    expect(parseConnString("sqlite:////data/app.db")?.driver).toBe("sqlite");
  });

  it("lixo → null", () => {
    expect(parseConnString("")).toBeNull();
    expect(parseConnString("SELECT 1")).toBeNull();
    expect(parseConnString("redis://h")).toBeNull(); // driver não suportado
  });
});

describe("mongodb+srv", () => {
  it("marca a opção srv e lê o authSource ao colar", () => {
    const p = parseConnString("mongodb+srv://ana:s3nha@cluster0.abc.mongodb.net/loja?retryWrites=true&authSource=admin");
    expect(p).toMatchObject({ driver: "mongodb", host: "cluster0.abc.mongodb.net", user: "ana", database: "loja", tls: "require" });
    expect(p?.options).toEqual({ srv: "true", authSource: "admin" });
  });

  it("URL mongodb:// comum desliga o srv", () => {
    expect(parseConnString("mongodb://u@h:27017")?.options).toEqual({ srv: "" });
  });

  it("gera a URL +srv sem porta nem ?tls", () => {
    expect(
      buildConnString({ driver: "mongodb", host: "cluster0.abc.mongodb.net", port: 27017, user: "ana", tls: "require", options: { srv: "true" } }),
    ).toBe("mongodb+srv://ana@cluster0.abc.mongodb.net");
  });
});
