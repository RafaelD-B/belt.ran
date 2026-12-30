import { useCallback } from "react";
import { describeColumns, execute } from "../api";
import { completionCatalogFor, getPrimaryKey } from "../catalog";
import { detectSingleTable, resultStatement } from "../sqltable";
import { groupByTable, isSelfJoined, missingKey, originsFromSql, type ColumnOrigin } from "../editorigin";
import { buildMongoWrites } from "../mongodml";
import { applyScript, appliesOneByOne, buildDml, matchCountQuery } from "../griddml";
import type { CellChange, GridEditing, RowUpdate } from "../components/ResultsGrid";
import type { ConnectionProfile, DriverKind, QueryOutcome, QueryTab } from "../types";
import { t } from "../i18n";

interface Params {
  tabs: QueryTab[];
  activeTabId: string | null;
  profiles: ConnectionProfile[];
  explorerSessions: Record<string, string>;
  patchTab: (id: string, patch: Partial<QueryTab>) => void;
  newTab: (profile: ConnectionProfile, initialSql?: string) => Promise<string>;
  askConfirm: (title: string, message: string, opts?: { confirmLabel?: string; danger?: boolean }) => Promise<boolean>;
  askPick: (title: string, message: string, options: string[]) => Promise<number | null>;
}

/** Schema de uma tabela sem schema no SQL/metadado: o catálogo de autocomplete, senão o padrão. */
function namespaceFor(profile: ConnectionProfile, table: string): string {
  const catalog = completionCatalogFor(profile.id);
  if (catalog) {
    for (const [ns, tset] of catalog.tables) {
      if ([...tset].some((x) => x.toLowerCase() === table.toLowerCase())) return ns;
    }
  }
  return profile.driver === "postgres" ? "public" : profile.database ?? "";
}

type EditSource = NonNullable<QueryTab["source"]>;

export interface ResolveDeps {
  driver: DriverKind;
  /** O SELECT que gerou o resultado. */
  statement: string;
  resultColumns: string[];
  /** Metadado do driver (`describe_columns`); `null`/erro = cai no parse do SQL. */
  describe: (sql: string) => Promise<(ColumnOrigin | null)[] | null>;
  primaryKey: (namespace: string, table: string) => Promise<string[]>;
  defaultNamespace: (table: string) => string;
  /** Mais de uma tabela candidata: qual editar (`null` = cancelou). */
  pick: (n: number, options: string[]) => Promise<number | null>;
}

export type ResolveResult =
  | { kind: "ok"; source: Omit<EditSource, "sql" | "resultSet"> }
  | { kind: "error"; message: string }
  | { kind: "cancelled" };

/**
 * Qual tabela recebe o UPDATE e qual coluna do resultado é qual coluna dela. Antes, tudo era casado
 * pelo NOME da coluna e a tabela vinha de um parse que recusava JOIN — e a aba do explorer guardava
 * a tabela original mesmo depois de reescrita com JOIN, gerando UPDATE na tabela errada.
 */
export async function resolveEditTarget(d: ResolveDeps): Promise<ResolveResult> {
  const n = d.resultColumns.length;
  let origins = await Promise.resolve()
    .then(() => d.describe(d.statement))
    .catch(() => null);
  if (origins && origins.length !== n) origins = null; // metadado de outro formato: não arrisca
  origins = origins ?? originsFromSql(d.statement, d.resultColumns);
  const single = detectSingleTable(d.statement);
  // SELECT de UMA tabela/view cujo metadado aponta outra relação (view → tabela base): mantém o
  // alvo que está escrito no SQL, como sempre foi.
  if (single && origins && !origins.some((o) => o && o.table.toLowerCase() === single.table.toLowerCase())) origins = null;

  // Sem origem nenhuma: só o caso clássico (uma tabela) segue, com o mapa por nome de antes.
  if (!origins || origins.every((o) => !o)) {
    if (!single) return { kind: "error", message: t("edit.joinUnknownOrigin") };
    const namespace = single.schema ?? d.defaultNamespace(single.table);
    const pk = await d.primaryKey(namespace, single.table);
    // sem PK → chave = todas as colunas do resultado (WHERE por todos os valores)
    const key = pk.length > 0 ? pk : d.resultColumns;
    if (key.length === 0) return { kind: "error", message: t("edit.noKeyColumns") };
    return { kind: "ok", source: { namespace, table: single.table, pk: key } };
  }

  const groups = groupByTable(origins);
  const joined = !single || groups.length > 1;
  const problems: string[] = [];
  const candidates: { label: string; source: Omit<EditSource, "sql" | "resultSet"> }[] = [];
  for (const g of groups) {
    const namespace = g.schema ?? d.defaultNamespace(g.table);
    const label = namespace ? `${namespace}.${g.table}` : g.table;
    if (joined && isSelfJoined(d.statement, g)) {
      problems.push(t("edit.selfJoin", { table: label }));
      continue;
    }
    let pk = await d.primaryKey(namespace, g.table).catch(() => [] as string[]);
    // Tabela única sem PK (ex.: ClickHouse): como antes, a chave são todas as colunas dela.
    if (pk.length === 0 && !joined) pk = g.columns.filter((c): c is string => !!c);
    if (pk.length === 0) {
      problems.push(t("edit.noPk", { table: label }));
      continue;
    }
    const missing = missingKey(g.columns, pk);
    if (missing.length > 0) {
      problems.push(t("edit.missingKey", { table: label, cols: missing.join(", ") }));
      continue;
    }
    // Mapa por posição só quando precisa (JOIN, alias ou coluna fora da tabela); senão, o de antes.
    const identity = g.columns.every((c, i) => c !== null && c === d.resultColumns[i]);
    candidates.push({
      label,
      source: { namespace, table: g.table, pk, ...(identity ? {} : { columns: g.columns }), ...(joined ? { joined: true } : {}) },
    });
  }
  if (candidates.length === 0) {
    return { kind: "error", message: t("edit.noTarget", { details: problems.map((p) => `• ${p}`).join("\n") }) };
  }
  if (candidates.length === 1) return { kind: "ok", source: candidates[0].source };
  const i = await d.pick(candidates.length, candidates.map((c) => c.label));
  return i === null || !candidates[i] ? { kind: "cancelled" } : { kind: "ok", source: candidates[i].source };
}

/**
 * Edição em linha do grid: liga o modo edição numa aba (tabela única do FROM
 * + chave), aplica as mudanças numa transação do dialeto do engine (ou como
 * comandos, no Mongo) e gera o script para revisão. Extraído do App.tsx.
 */
/**
 * Recarrega o resultado que foi editado. Query manual (`source.sql`): roda SÓ o SELECT dele e troca esse
 * resultado no `outcome` atual, sem reexecutar os outros comandos do texto nem perder os outros resultados.
 * Aba aberta pelo explorer (sem `source.sql`): a aba é um SELECT só.
 */
async function reloadEdited(sessionId: string, tab: QueryTab): Promise<{ outcome: QueryOutcome; activeResultSet: number }> {
  const src = tab.source;
  if (!src || src.sql === undefined) return { outcome: await execute(sessionId, tab.sql, tab.maxRows), activeResultSet: 0 };
  const fresh = await execute(sessionId, src.sql, tab.maxRows);
  const idx = src.resultSet ?? tab.activeResultSet;
  const sets = (tab.outcome?.result_sets ?? []).slice();
  sets[idx] = fresh.result_sets[0] ?? sets[idx];
  return { outcome: { ...fresh, result_sets: sets }, activeResultSet: idx };
}

export function useGridEdit({ tabs, activeTabId, profiles, explorerSessions, patchTab, newTab, askConfirm, askPick }: Params) {
  /** Liga o modo edição numa aba de query manual. A origem de cada coluna vem do METADADO do
   *  driver (com fallback por parse do SQL); só vira alvo a tabela cuja PK inteira está no
   *  resultado. Com JOIN e mais de uma candidata, o usuário escolhe; as colunas das outras tabelas
   *  (e expressões) ficam só leitura. Marca o `source`, o que habilita edição + "Gerar script". */
  const enableGridEdit = useCallback(async (tabId?: string) => {
    const tab = tabs.find((t) => t.id === (tabId ?? activeTabId));
    const profile = profiles.find((p) => p.id === tab?.profileId);
    if (!tab || !profile || tab.kind !== "query") return;
    const tell = (msg: string) => void askConfirm(t("edit.title"), msg, { confirmLabel: t("common.gotIt") });
    // O texto pode ter VÁRIOS comandos: usa o SELECT do resultado ativo (não o primeiro do texto).
    const colCounts = (tab.outcome?.result_sets ?? []).map((r) => r.columns.length);
    const target = resultStatement(tab.ranSql ?? tab.sql, tab.activeResultSet, colCounts);
    if (!target.ok) {
      tell(t(target.reason === "ambiguous" ? "edit.ambiguous" : "edit.singleTableOnly"));
      return;
    }
    const session = explorerSessions[profile.id] ?? tab.sessionId;
    if (!session) return;
    const cols = tab.outcome?.result_sets[tab.activeResultSet]?.columns.map((c) => c.name) ?? [];
    try {
      const r = await resolveEditTarget({
        driver: profile.driver,
        statement: target.statement,
        resultColumns: cols,
        describe: (sql) => (tab.sessionId ? describeColumns(tab.sessionId, sql) : Promise.resolve(null)),
        primaryKey: (ns, table) => getPrimaryKey(session, profile.driver, ns, table),
        defaultNamespace: (table) => namespaceFor(profile, table),
        pick: (n, options) => askPick(t("edit.pickTitle"), t("edit.pickMsg", { n }), options),
      });
      if (r.kind === "cancelled") return;
      if (r.kind === "error") {
        tell(r.message);
        return;
      }
      patchTab(tab.id, {
        source: { ...r.source, sql: target.statement, resultSet: tab.activeResultSet },
      });
    } catch (e) {
      patchTab(tab.id, { error: String(e) });
    }
  }, [tabs, activeTabId, profiles, explorerSessions, patchTab, askConfirm, askPick]);

  const applyEdits = useCallback(
    async (updates: RowUpdate[], deletes: CellChange[][], inserts: CellChange[][]) => {
      const tab = tabs.find((t) => t.id === activeTabId);
      const profile = profiles.find((p) => p.id === tab?.profileId);
      if (!tab || !profile || !tab.sessionId || !tab.source) return;

      // MongoDB: gera updateOne/deleteOne/insertOne e roda cada comando (sem
      // transação SQL — Mongo não tem BEGIN/COMMIT multi-doc aqui).
      if (profile.driver === "mongodb") {
        if (profile.readOnly) {
          patchTab(tab.id, {
            error: t("edit.mongoReadOnly"),
            resultView: "messages",
          });
          return;
        }
        const types = Object.fromEntries(
          (tab.outcome?.result_sets[tab.activeResultSet]?.columns ?? []).map((c) => [c.name, c.type_name]),
        );
        const cmds = buildMongoWrites({
          db: tab.source.namespace,
          collection: tab.source.table,
          columnTypes: types,
          updates,
          deletes,
          inserts,
        });
        if (cmds.length === 0) return;
        patchTab(tab.id, { executing: true, startedAt: Date.now(), error: null });
        try {
          for (const cmd of cmds) await execute(tab.sessionId, cmd, 10);
          const outcome = await execute(tab.sessionId, tab.sql, tab.maxRows);
          patchTab(tab.id, { executing: false, outcome, activeResultSet: 0, runSeq: tab.runSeq + 1 });
        } catch (e) {
          patchTab(tab.id, {
            executing: false,
            error: t("edit.mongoApplyFailed", { error: String(e) }),
          });
        }
        return;
      }

      const statements = buildDml(profile.driver, tab.source, updates, deletes, inserts);
      if (statements.length === 0) return;

      // ClickHouse: sem transação, sem multi-statement e sem chave única. Antes
      // de gravar, cada linha editada/apagada tem de casar com EXATAMENTE uma
      // linha da tabela; depois, um statement por vez (não dá para desfazer).
      if (appliesOneByOne(profile.driver)) {
        const ok = await askConfirm(t("edit.chTitle"), t("edit.chConfirm", { n: statements.length }), {
          confirmLabel: t("grid.apply"),
        });
        if (!ok) return;
        const source = tab.source;
        const sessionId = tab.sessionId;
        patchTab(tab.id, { executing: true, startedAt: Date.now(), error: null });
        for (const key of [...updates.map((u) => u.pk), ...deletes]) {
          try {
            const res = await execute(sessionId, matchCountQuery(profile.driver, source, key), 10);
            const n = Number(res.result_sets[0]?.rows[0]?.[0] ?? 0);
            if (n !== 1) {
              patchTab(tab.id, { executing: false, error: t("edit.chNotUnique", { n }) });
              return;
            }
          } catch (e) {
            patchTab(tab.id, { executing: false, error: t("edit.chPartial", { done: 0, total: statements.length, error: String(e) }) });
            return;
          }
        }
        let done = 0;
        try {
          for (const stmt of statements) {
            await execute(sessionId, stmt, 10);
            done++;
          }
          const { outcome, activeResultSet } = await reloadEdited(sessionId, tab);
          patchTab(tab.id, { executing: false, outcome, activeResultSet, runSeq: tab.runSeq + 1 });
        } catch (e) {
          patchTab(tab.id, {
            executing: false,
            error: t("edit.chPartial", { done, total: statements.length, error: String(e) }),
          });
        }
        return;
      }

      const script = applyScript(profile.driver, statements);
      patchTab(tab.id, { executing: true, startedAt: Date.now(), error: null });
      try {
        await execute(tab.sessionId, script, 10);
        // Recarrega o SELECT para refletir o estado real do banco.
        const { outcome, activeResultSet } = await reloadEdited(tab.sessionId, tab);
        patchTab(tab.id, {
          executing: false,
          outcome,
          activeResultSet,
          runSeq: tab.runSeq + 1,
        });
      } catch (e) {
        try {
          await execute(tab.sessionId, "ROLLBACK;", 10);
        } catch {
          // sessão pode já ter revertido
        }
        patchTab(tab.id, {
          executing: false,
          error: t("edit.rolledBack", { error: String(e) }),
        });
      }
    },
    [tabs, activeTabId, profiles, patchTab, askConfirm],
  );

  const scriptEdits = useCallback(
    (updates: RowUpdate[], deletes: CellChange[][], inserts: CellChange[][]) => {
      const tab = tabs.find((t) => t.id === activeTabId);
      const profile = profiles.find((p) => p.id === tab?.profileId);
      if (!tab || !profile || !tab.source) return;
      if (profile.driver === "mongodb") {
        const types = Object.fromEntries(
          (tab.outcome?.result_sets[tab.activeResultSet]?.columns ?? []).map((c) => [c.name, c.type_name]),
        );
        const cmds = buildMongoWrites({
          db: tab.source.namespace,
          collection: tab.source.table,
          columnTypes: types,
          updates,
          deletes,
          inserts,
        });
        // Um comando por aba (o runner Mongo executa um por vez).
        void newTab(profile, cmds.join("\n"));
        return;
      }
      const statements = buildDml(profile.driver, tab.source, updates, deletes, inserts);
      void newTab(
        profile,
        `-- ${t("edit.reviewScript", { table: `${tab.source.namespace}.${tab.source.table}` })}\n${statements.join("\n")}\n`,
      );
    },
    [tabs, activeTabId, profiles, newTab],
  );

  /** Props de edição do grid para a aba (ou `undefined` = só leitura). */
  const gridEditing = (tab: QueryTab): GridEditing | undefined =>
    tab.source && tab.source.pk.length > 0
      ? {
          pk: tab.source.pk,
          columns: tab.source.columns,
          updateOnly: tab.source.joined,
          targetLabel: `${tab.source.namespace ? `${tab.source.namespace}.` : ""}${tab.source.table}`,
          onApply: (u, d, i) => void applyEdits(u, d, i),
          onScript: scriptEdits,
        }
      : undefined;

  return { enableGridEdit, applyEdits, scriptEdits, gridEditing };
}
