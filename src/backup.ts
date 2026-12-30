import { execute } from "./api";
import { getDefinition, listObjects, pgTableScriptParts } from "./catalog";
import type { DriverKind } from "./types";
import { fmtNumber, t } from "./i18n";

export interface BackupOptions {
  includeData: boolean;
  maxRowsPerTable: number;
}

export interface BackupResult {
  script: string;
  warnings: string[];
}

function ident(driver: DriverKind, name: string): string {
  const q = driver === "postgres" ? '"' : "`";
  return `${q}${name}${q}`;
}

/** Literal SQL seguro por dialeto: PG dobra aspas; MySQL também escapa `\`. */
export function sqlLiteral(driver: DriverKind, v: string | null): string {
  if (v === null) return "NULL";
  let s = v;
  if (driver === "mysql") s = s.replace(/\\/g, "\\\\");
  s = s.replace(/'/g, "''");
  return `'${s}'`;
}

function endSemi(sql: string): string {
  const t = sql.trimEnd();
  return t.endsWith(";") ? t : `${t};`;
}

/** INSERTs em lotes de 100 linhas por statement. */
export function buildInserts(
  driver: DriverKind,
  target: string,
  columns: string[],
  data: (string | null)[][],
): string[] {
  const cols = columns.join(", ");
  const statements: string[] = [];
  for (let i = 0; i < data.length; i += 100) {
    const values = data
      .slice(i, i + 100)
      .map((row) => `(${row.map((v) => sqlLiteral(driver, v)).join(", ")})`)
      .join(",\n");
    statements.push(`INSERT INTO ${target} (${cols}) VALUES\n${values};`);
  }
  return statements;
}

async function tableDataInserts(
  sessionId: string,
  driver: DriverKind,
  ns: string,
  table: string,
  maxRows: number,
  warnings: string[],
): Promise<string[]> {
  const target = `${ident(driver, ns)}.${ident(driver, table)}`;
  const outcome = await execute(sessionId, `SELECT * FROM ${target}`, maxRows);
  const rs = outcome.result_sets[0];
  if (!rs || rs.rows.length === 0) return [];
  if (rs.truncated) {
    warnings.push(
      t("backup.truncated", { table, max: fmtNumber(maxRows) }),
    );
  }
  const cols = rs.columns.map((c) => ident(driver, c.name));
  return buildInserts(driver, target, cols, rs.rows);
}

function header(driver: DriverKind, ns: string, options: BackupOptions): string {
  return `-- ============================================================
-- belt.ran · ${t(driver === "postgres" ? "backup.headerSchema" : "backup.headerDatabase", { ns })}
-- ${t("backup.generatedAt", { at: new Date().toISOString() })}
-- ${t(options.includeData ? "backup.structureAndData" : "backup.structureOnly")}
-- ============================================================`;
}

async function pgBackup(
  sessionId: string,
  ns: string,
  options: BackupOptions,
): Promise<BackupResult> {
  const warnings: string[] = [];
  const out: string[] = [header("postgres", ns, options)];
  const section = (title: string) => out.push(`\n-- ---------- ${title} ----------`);

  out.push(`\nCREATE SCHEMA IF NOT EXISTS "${ns}";`);

  // Tipos enum antes das tabelas (colunas podem depender deles).
  const enums = await execute(
    sessionId,
    `SELECT t.typname,
            string_agg(quote_literal(e.enumlabel), ', ' ORDER BY e.enumsortorder)
     FROM pg_catalog.pg_type t
     JOIN pg_catalog.pg_enum e ON e.enumtypid = t.oid
     JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = '${ns.replace(/'/g, "''")}'
     GROUP BY t.typname ORDER BY t.typname`,
    1000,
  );
  const enumRows = enums.result_sets[0]?.rows ?? [];
  if (enumRows.length) {
    section(t("backup.section.enums"));
    for (const r of enumRows) {
      out.push(`CREATE TYPE "${ns}"."${r[0]}" AS ENUM (${r[1]});`);
    }
  }
  const otherTypes = (await listObjects(sessionId, "postgres", ns, "types")).filter(
    (t) => t.detail !== "enum",
  );
  if (otherTypes.length) {
    warnings.push(
      t("backup.nonEnumSkipped", { types: otherTypes.map((ot) => ot.name).join(", ") }),
    );
  }

  const sequences = await listObjects(sessionId, "postgres", ns, "sequences");
  if (sequences.length) {
    section(t("explorer.cat.sequences"));
    for (const s of sequences) {
      out.push(`CREATE SEQUENCE IF NOT EXISTS "${ns}"."${s.name}";`);
    }
  }

  const tables = await listObjects(sessionId, "postgres", ns, "tables");
  const foreignKeys: string[] = [];
  const indexes: string[] = [];
  if (tables.length) {
    section(t("explorer.cat.tables"));
    for (const t of tables) {
      const parts = await pgTableScriptParts(sessionId, ns, t.name);
      out.push(parts.create);
      foreignKeys.push(...parts.foreignKeys);
      indexes.push(...parts.indexes);
    }
  }

  if (options.includeData) {
    section(t("props.data"));
    for (const t of tables) {
      const inserts = await tableDataInserts(
        sessionId,
        "postgres",
        ns,
        t.name,
        options.maxRowsPerTable,
        warnings,
      );
      out.push(...inserts);
    }
  }

  if (foreignKeys.length) {
    section(t("explorer.meta.fks"));
    out.push(...foreignKeys);
  }
  if (indexes.length) {
    section(t("explorer.folder.indexes"));
    out.push(...indexes);
  }

  for (const [category, title] of [
    ["views", "explorer.cat.views"],
    ["matviews", "explorer.cat.matviews"],
    ["functions", "explorer.cat.functions"],
    ["procedures", "explorer.cat.procedures"],
    ["triggers", "explorer.cat.triggers"],
  ] as const) {
    const objs = await listObjects(sessionId, "postgres", ns, category);
    if (!objs.length) continue;
    section(t(title));
    for (const obj of objs) {
      if (!obj.canDefinition) continue;
      const ddl = await getDefinition(sessionId, "postgres", ns, category, obj);
      out.push(endSemi(ddl));
    }
  }

  return { script: out.join("\n") + "\n", warnings };
}

async function myBackup(
  sessionId: string,
  ns: string,
  options: BackupOptions,
): Promise<BackupResult> {
  const warnings: string[] = [];
  const out: string[] = [header("mysql", ns, options)];
  const section = (title: string) => out.push(`\n-- ---------- ${title} ----------`);
  const stripDefiner = (ddl: string) => ddl.replace(/DEFINER=`[^`]*`@`[^`]*`\s*/g, "");

  out.push(`\nCREATE DATABASE IF NOT EXISTS \`${ns}\`;`);
  out.push(`USE \`${ns}\`;`);
  out.push(`SET FOREIGN_KEY_CHECKS = 0;`);

  const tables = await listObjects(sessionId, "mysql", ns, "tables");
  if (tables.length) {
    section(t("explorer.cat.tables"));
    for (const t of tables) {
      const ddl = await getDefinition(sessionId, "mysql", ns, "tables", t);
      out.push(endSemi(ddl));
    }
  }

  if (options.includeData) {
    section(t("props.data"));
    for (const t of tables) {
      const inserts = await tableDataInserts(
        sessionId,
        "mysql",
        ns,
        t.name,
        options.maxRowsPerTable,
        warnings,
      );
      out.push(...inserts);
    }
  }

  const views = await listObjects(sessionId, "mysql", ns, "views");
  if (views.length) {
    section(t("explorer.cat.views"));
    for (const v of views) {
      const ddl = await getDefinition(sessionId, "mysql", ns, "views", v);
      out.push(endSemi(stripDefiner(ddl)));
    }
  }

  out.push(`\nSET FOREIGN_KEY_CHECKS = 1;`);

  // Rotinas em blocos DELIMITER: o executor do belt.ran entende a diretiva
  // e roda cada bloco isolado, como o cliente mysql faria.
  for (const [category, title] of [
    ["procedures", "explorer.cat.procedures"],
    ["functions", "explorer.cat.functions"],
    ["triggers", "explorer.cat.triggers"],
    ["events", "explorer.cat.events"],
  ] as const) {
    const objs = await listObjects(sessionId, "mysql", ns, category);
    if (!objs.length) continue;
    section(t(title));
    for (const obj of objs) {
      const ddl = stripDefiner(
        await getDefinition(sessionId, "mysql", ns, category, obj),
      ).trimEnd();
      out.push(`DELIMITER $$\n${ddl.replace(/;+\s*$/, "")}$$\nDELIMITER ;`);
    }
  }

  return { script: out.join("\n") + "\n", warnings };
}

export async function generateBackup(
  sessionId: string,
  driver: DriverKind,
  ns: string,
  options: BackupOptions,
): Promise<BackupResult> {
  return driver === "postgres"
    ? pgBackup(sessionId, ns, options)
    : myBackup(sessionId, ns, options);
}
