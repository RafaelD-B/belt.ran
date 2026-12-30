import { useState } from "react";
import type { ConnectionProfile, DriverKind } from "../types";
import { ENGINES } from "../engines";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";
import { ModalHead, Section, ToggleChip } from "./ui/Form";
import { CloseIcon } from "./Icons";

interface Props {
  profile: ConnectionProfile;
  namespace: string;
  /** Modo ALTER: tabela existente com colunas atuais para diferenciar. */
  existing?: { table: string; columns: Array<{ name: string; dataType: string; nullable: boolean }> };
  /** Abre o DDL gerado numa aba para revisão e execução (F5). */
  onOpenSql: (sql: string) => void;
  onClose: () => void;
}

interface ColumnDef {
  name: string;
  type: string;
  length: string;
  nullable: boolean;
  pk: boolean;
  autoInc: boolean;
  defaultValue: string;
}


const LENGTH_TYPES = new Set(["varchar", "char", "numeric", "decimal"]);

const emptyColumn = (driver: DriverKind): ColumnDef => ({
  name: "",
  type: driver === "postgres" ? "text" : "varchar",
  length: "",
  nullable: true,
  pk: false,
  autoInc: false,
  defaultValue: "",
});

export function TableDesigner({ profile, namespace, existing, onOpenSql, onClose }: Props) {
  const driver = profile.driver;
  const isAlter = Boolean(existing);
  const q = driver === "postgres" ? '"' : "`";
  const qid = (name: string) => `${q}${name}${q}`;

  const [tableName, setTableName] = useState(existing?.table ?? "");
  const [columns, setColumns] = useState<ColumnDef[]>(
    existing
      ? existing.columns.map((c) => ({
          name: c.name,
          type: c.dataType,
          length: "",
          nullable: c.nullable,
          pk: false,
          autoInc: false,
          defaultValue: "",
        }))
      : [
          {
            name: "id",
            type: "bigint",
            length: "",
            nullable: false,
            pk: true,
            autoInc: true,
            defaultValue: "",
          },
          emptyColumn(driver),
        ],
  );

  const patch = (i: number, p: Partial<ColumnDef>) =>
    setColumns((prev) => prev.map((c, ci) => (ci === i ? { ...c, ...p } : c)));

  const colTypeSql = (c: ColumnDef): string => {
    let type = c.type;
    if (LENGTH_TYPES.has(c.type) && c.length.trim()) type += `(${c.length.trim()})`;
    return type;
  };

  /** Diff da tabela existente → ALTER TABLE ADD/DROP/ALTER COLUMN. */
  const buildAlter = (): string => {
    const table = `${qid(namespace)}.${qid(existing!.table)}`;
    const orig = new Map(existing!.columns.map((c) => [c.name, c]));
    const current = columns.filter((c) => c.name.trim());
    const currentNames = new Set(current.map((c) => c.name.trim()));
    const stmts: string[] = [];

    for (const c of current) {
      const name = c.name.trim();
      const o = orig.get(name);
      if (!o) {
        // coluna nova
        let s = `ALTER TABLE ${table} ADD COLUMN ${qid(name)} ${colTypeSql(c)}`;
        if (!c.nullable) s += " NOT NULL";
        if (c.defaultValue.trim()) s += ` DEFAULT ${c.defaultValue.trim()}`;
        stmts.push(s + ";");
      } else {
        // mudança de tipo
        if (o.dataType.toLowerCase() !== colTypeSql(c).toLowerCase()) {
          stmts.push(
            driver === "postgres"
              ? `ALTER TABLE ${table} ALTER COLUMN ${qid(name)} TYPE ${colTypeSql(c)};`
              : `ALTER TABLE ${table} MODIFY ${qid(name)} ${colTypeSql(c)};`,
          );
        }
        // mudança de nullability
        if (o.nullable !== c.nullable) {
          if (driver === "postgres") {
            stmts.push(
              `ALTER TABLE ${table} ALTER COLUMN ${qid(name)} ${c.nullable ? "DROP NOT NULL" : "SET NOT NULL"};`,
            );
          } else {
            stmts.push(
              `ALTER TABLE ${table} MODIFY ${qid(name)} ${colTypeSql(c)}${c.nullable ? "" : " NOT NULL"};`,
            );
          }
        }
      }
    }
    // colunas removidas
    for (const o of existing!.columns) {
      if (!currentNames.has(o.name)) {
        stmts.push(`ALTER TABLE ${table} DROP COLUMN ${qid(o.name)};`);
      }
    }
    return stmts.length
      ? `-- ${t("designer.renameWarning")}\n${stmts.join("\n")}\n`
      : `-- ${t("designer.noChanges")}\n`;
  };

  const buildDdl = (): string => {
    if (isAlter) return buildAlter();
    const valid = columns.filter((c) => c.name.trim());
    const lines = valid.map((c) => {
      let type = c.type;
      if (LENGTH_TYPES.has(c.type) && c.length.trim()) type += `(${c.length.trim()})`;
      let line = `    ${qid(c.name.trim())} ${type}`;
      if (c.autoInc) {
        line =
          driver === "postgres"
            ? `    ${qid(c.name.trim())} ${c.type === "integer" ? "integer" : "bigint"} GENERATED ALWAYS AS IDENTITY`
            : `${line} AUTO_INCREMENT`;
      }
      if (!c.nullable && !c.autoInc) line += " NOT NULL";
      if (c.defaultValue.trim() && !c.autoInc) line += ` DEFAULT ${c.defaultValue.trim()}`;
      return line;
    });
    const pks = valid.filter((c) => c.pk).map((c) => qid(c.name.trim()));
    if (pks.length) lines.push(`    PRIMARY KEY (${pks.join(", ")})`);
    return `CREATE TABLE ${qid(namespace)}.${qid(tableName.trim())} (\n${lines.join(",\n")}\n);`;
  };

  const ready = tableName.trim() && columns.some((c) => c.name.trim());

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal conn-modal designer-modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <ModalHead
          icon={<TableIcon />}
          title={
            <>
              {isAlter ? t("designer.alter", { table: existing!.table }) : t("designer.new")}
              <span className="driver-badge">{ENGINES[driver].label}</span>
            </>
          }
          subtitle={namespace}
        />

        <Section>{t("designer.section.table")}</Section>
        <label>
          {t("designer.tableName")}
          <input
            value={tableName}
            onChange={(e) => setTableName(e.target.value)}
            placeholder={t("designer.namePlaceholder")}
            disabled={isAlter}
            autoFocus={!isAlter}
          />
        </label>

        <Section>{t("designer.section.columns")}</Section>
        <div className="designer-cols">
          {columns.map((c, i) => (
            <div className={`designer-col ${c.pk ? "is-pk" : ""}`} key={i}>
              <div className="designer-col-main">
                <span className="designer-col-n" aria-hidden="true">{i + 1}</span>
                <input
                  className="designer-col-name"
                  value={c.name}
                  placeholder={t("designer.colPlaceholder")}
                  aria-label={t("designer.col.column")}
                  onChange={(e) => patch(i, { name: e.target.value })}
                />
                <select
                  className="designer-col-type"
                  value={c.type}
                  aria-label={t("designer.col.type")}
                  onChange={(e) => patch(i, { type: e.target.value })}
                >
                  {ENGINES[driver].columnTypes.map((ty) => (
                    <option key={ty} value={ty}>{ty}</option>
                  ))}
                </select>
                <input
                  className="designer-len"
                  value={c.length}
                  disabled={!LENGTH_TYPES.has(c.type)}
                  placeholder={LENGTH_TYPES.has(c.type) ? "255" : "—"}
                  aria-label={t("designer.col.size")}
                  title={t("designer.col.size")}
                  onChange={(e) => patch(i, { length: e.target.value })}
                />
                <button
                  className="icon-btn"
                  title={t("designer.removeColumn")}
                  aria-label={t("designer.removeColumn")}
                  onClick={() => setColumns((prev) => prev.filter((_, ci) => ci !== i))}
                >
                  <CloseIcon />
                </button>
              </div>
              <div className="designer-col-opts">
                <ToggleChip
                  on={c.pk}
                  tone="warn"
                  title={t("explorer.meta.pk")}
                  onClick={() => patch(i, { pk: !c.pk, nullable: !c.pk ? false : c.nullable })}
                >
                  PK
                </ToggleChip>
                <ToggleChip on={c.nullable} title={t("designer.col.nullHint")} onClick={() => patch(i, { nullable: !c.nullable })}>
                  NULL
                </ToggleChip>
                <ToggleChip on={c.autoInc} title={t("designer.col.autoHint")} onClick={() => patch(i, { autoInc: !c.autoInc })}>
                  AUTO
                </ToggleChip>
                <input
                  className="designer-col-default"
                  value={c.defaultValue}
                  placeholder={`default: ${t("designer.defaultPlaceholder")}`}
                  aria-label="default"
                  onChange={(e) => patch(i, { defaultValue: e.target.value })}
                />
              </div>
            </div>
          ))}
          <button className="designer-add" onClick={() => setColumns((prev) => [...prev, emptyColumn(driver)])}>
            + {t("designer.addColumn")}
          </button>
        </div>

        {ready && (
          <>
            <Section>{t("designer.section.ddl")}</Section>
            <pre className="designer-preview">{buildDdl()}</pre>
          </>
        )}

        <div className="modal-actions">
          <button onClick={onClose}>{t("toolbar.cancel")}</button>
          <div style={{ flex: 1 }} />
          <button
            className="primary"
            disabled={!ready}
            onClick={() => {
              onOpenSql(buildDdl());
              onClose();
            }}
            title={t("designer.openHint")}
          >
            {t("designer.openDdl")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Ícone de tabela (grade 3×3). */
function TableIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 10h18M3 15h18M9 4v16" />
    </svg>
  );
}
