import { mongoStatementAt, mongoStatements, useTarget } from "../mongoscript";
import { sourceAfterRun } from "../sqltable";
import { useCallback, useRef } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { OnMount } from "@monaco-editor/react";
import { cancelQuery, execute, streamNext, streamStart, streamStop } from "../api";
import { countProbe } from "../blastradius";
import { noteSchemaChange } from "../catalog";
import { firstDataSet, resultViewFor } from "../resultview";
import { translateDsl } from "../dsl";
import { dangerousStatements, isWriteSql } from "../dmlguard";
import { fmtNumber, t } from "../i18n";
import { mcpIsSideEffect, mcpToolInvoked } from "../mcpguard";
import { redisFirstWrite, redisIsWrite } from "../redisguard";
import { buildMongoCommand, mongoAggregateWrites, mongoWrite } from "../mongoquery";
import { isConnectionError } from "../dberror";
import { addHistory } from "../history";
import type { HistoryEntry } from "../history";
import {
  applyBindVars,
  findBindVars,
  spaceMysqlLineComments,
  statementAtOffset,
  statementBounds,
} from "../sqlcursor";
import { splitDelimiterBatches } from "../sqlsplit";
import { transactionFor } from "../griddml";
import type { ConnectionProfile, DriverKind, QueryOutcome, QueryTab } from "../types";

const STREAM_PAGE_SIZE = 5_000;

/** SELECT único é elegível a streaming (primeira página + paginação no scroll). */
function isStreamable(driver: DriverKind, sql: string): boolean {
  // SQLite não faz streaming de rede — usa execute normal.
  if (driver === "sqlite") return false;
  const stmts = sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (stmts.length !== 1) return false;
  const s = stmts[0].toLowerCase();
  return s.startsWith("select") || s.startsWith("with") || s.startsWith("table");
}

/** O perfil apontado para o banco-alvo da aba (PG/SQL Server sem banco fixo ou trocado pelo seletor). */
export function profileForTab(profile: ConnectionProfile, tab: Pick<QueryTab, "database">): ConnectionProfile {
  return tab.database ? { ...profile, database: tab.database } : profile;
}

interface Deps {
  tabs: QueryTab[];
  activeTabId: string | null;
  profiles: ConnectionProfile[];
  editorRef: MutableRefObject<Parameters<OnMount>[0] | null>;
  detachedTabsRef: MutableRefObject<Set<string>>;
  patchTab: (id: string, patch: Partial<QueryTab>) => void;
  setHistory: Dispatch<SetStateAction<HistoryEntry[]>>;
  askConfirm: (
    title: string,
    message: string,
    opts?: { confirmLabel?: string; danger?: boolean },
  ) => Promise<boolean>;
  askTextAsync: (title: string, placeholder?: string) => Promise<string | null>;
  resolveProfile: (profile: ConnectionProfile) => Promise<ConnectionProfile>;
}

/**
 * Fluxo de execução de query: resolução do SQL (seleção/statement/script),
 * guardas (somente-leitura, produção, DML perigoso), bind vars, transação
 * manual, streaming de SELECT único e execução em lotes (DELIMITER).
 */
export function useQueryRunner({
  tabs,
  activeTabId,
  profiles,
  editorRef,
  detachedTabsRef,
  patchTab,
  setHistory,
  askConfirm,
  askTextAsync,
  resolveProfile,
}: Deps) {
  // Abas cujo stream foi cancelado pelo usuário — para o catch do streaming
  // não cair no fallback (que re-executaria a query) após um cancelamento.
  const cancelledRef = useRef<Set<string>>(new Set());

  const runActiveTab = useCallback(
    async (mode: "statement" | "script" = "statement") => {
      const tab = tabs.find((t) => t.id === activeTabId);
      // `connecting`: trocando de banco/reconectando — a sessão atual é a ANTIGA; rodar nela mandaria a
      // query para o banco errado. (O Executar enfileira a execução para quando a nova nascer.)
      if (!tab || tab.kind !== "query" || !tab.sessionId || tab.executing || tab.connecting) return;

      // Resolução do SQL:
      // - seleção não-vazia SEMPRE tem prioridade (roda a seleção);
      // - "statement" (padrão, F5/⌘Enter): só o comando sob o cursor;
      // - "script" (⌘⇧Enter): o script inteiro da aba.
      const editor = editorRef.current;
      let sql = tab.sql;
      const selection = editor?.getSelection();
      if (editor && selection && !selection.isEmpty()) {
        sql = editor.getModel()?.getValueInRange(selection) ?? sql;
      } else if (mode === "statement" && editor) {
        const model = editor.getModel();
        const pos = editor.getPosition();
        if (model && pos) {
          // MongoDB separa comandos por linha (mongosh), não pelas regras do SQL.
          const isMongo = profiles.find((p) => p.id === tab.profileId)?.driver === "mongodb";
          const stmt = (isMongo ? mongoStatementAt : statementAtOffset)(model.getValue(), model.getOffsetAt(pos));
          if (stmt) sql = stmt;
        }
      }
      if (!sql.trim()) return;

      const guardProfile = profiles.find((p) => p.id === tab.profileId);

      // DSL de dados uniforme (find/count): traduz para a query nativa do driver
      // (SQL ou find() do mongosh) antes das guardas e dos branches. Se não for
      // DSL, `sql` fica intacto — SQL/mongosh/Kafka normais seguem como antes.
      if (guardProfile) {
        const translated = translateDsl(sql, guardProfile.driver);
        if (translated) sql = translated;
        // MySQL/Doris rejeitam `--comentário` colado (exigem espaço após `--`).
        if (guardProfile.driver === "mysql" || guardProfile.driver === "doris") {
          sql = spaceMysqlLineComments(sql);
        }
        // Script inteiro sem `;` entre os statements: junta por `;` para o
        // servidor (protocolo simples) não receber "SELECT … SELECT …" grudado.
        const RELATIONAL = ["postgres", "mysql", "doris", "sqlite", "sqlserver", "clickhouse"];
        if (mode === "script" && RELATIONAL.includes(guardProfile.driver)) {
          const parts = statementBounds(sql)
            .map(([a, b]) => sql.slice(a, b).trim())
            .filter(Boolean);
          if (parts.length > 1) sql = parts.join(";\n");
        }
      }

      // MongoDB: não é SQL. Monta o comando (shell ou filtro/pipeline JSON) e
      // executa direto, fora das guardas de escrita/bind/transação (só-leitura v1).
      if (guardProfile?.driver === "mongodb") {
        const built = buildMongoCommand(
          sql,
          tab.source?.namespace ?? guardProfile.database ?? null,
          tab.source?.table ?? null,
        );
        if ("error" in built) {
          patchTab(tab.id, { error: built.error, resultView: "messages" });
          return;
        }

        // aggregate com $out/$merge grava numa coleção: bloqueia em somente-
        // leitura e confirma em produção, como as demais escritas.
        if (mongoAggregateWrites(built.command)) {
          if (guardProfile.readOnly) {
            patchTab(tab.id, { error: t("guard.mongoReadOnly"), resultView: "messages" });
            return;
          }
          if (guardProfile.environment === "production") {
            const ok = await askConfirm(
              t("guard.prodTitle"),
              [t("guard.prodWrite", { name: guardProfile.name }), t("guard.mongoAggWrites"), "", built.command.slice(0, 200), "", t("guard.runAnyway")].join("\n"),
              { confirmLabel: t("guard.runInProd"), danger: true },
            );
            if (!ok) return;
          }
        }

        // Guarda de escrita (fatia 3): somente-leitura, produção e RAIO DE
        // IMPACTO (conta os documentos do filtro antes de update/delete).
        // Script com vários comandos: a guarda olha TODOS (vale o mais arriscado).
        const stmts = mongoStatements(built.command);
        const writes = stmts.map((x) => mongoWrite(x.text)).filter((w): w is NonNullable<typeof w> => !!w);
        const write = writes.find((w) => w.unscoped) ?? writes.find((w) => w.many) ?? writes[0] ?? null;
        if (write) {
          if (guardProfile.readOnly) {
            patchTab(tab.id, {
              error:
                t("guard.mongoReadOnly"),
              resultView: "messages",
            });
            return;
          }
          const isProd = guardProfile.environment === "production";
          if (isProd || write.many || write.unscoped) {
            let affected: number | null = null;
            if ((write.kind === "update" || write.kind === "delete") && write.filter !== null) {
              try {
                const dbCtx = tab.source?.namespace ?? guardProfile.database ?? "";
                const probe = `${dbCtx ? `use ${dbCtx};\n` : ""}db.${write.collection}.countDocuments(${write.filter || "{}"})`;
                const r = await execute(tab.sessionId, probe, 1);
                const n = Number(r.result_sets[0]?.rows[0]?.[0]);
                if (Number.isFinite(n)) affected = n;
              } catch {
                // sonda falhou → mantém só o aviso textual
              }
            }
            const body: string[] = [];
            if (isProd) body.push(t("guard.prodWrite", { name: guardProfile.name }));
            if (affected !== null) {
              body.push(
                t("guard.affectedDocs", { count: fmtNumber(affected) }) + (write.unscoped ? t("guard.wholeCollection") : ""),
              );
            } else if (write.unscoped) {
              body.push(t("guard.unscopedMongo", { op: write.op }));
            }
            body.push("", built.command.slice(0, 200), "", t("guard.runAnyway"));
            const ok = await askConfirm(
              t(isProd ? "guard.prodTitle" : "guard.destructiveTitle"),
              body.join("\n"),
              { confirmLabel: t(isProd ? "guard.runInProd" : "toolbar.run"), danger: true },
            );
            if (!ok) return;
          }
        }

        if (tab.stream) void streamStop(tab.stream.id);
        patchTab(tab.id, { executing: true, startedAt: Date.now(), error: null, plan: null, stream: null });

        // find/aggregate → streaming (scroll infinito). As colunas são fixadas
        // na 1ª página. show/count/getIndexes vão pelo execute normal.
        const canStream =
          stmts.filter((x) => !useTarget(x.text)).length === 1 &&
          /\.(find|aggregate)\s*\(/.test(built.command) &&
          !detachedTabsRef.current.has(tab.id);
        if (canStream) {
          try {
            const t0 = Date.now();
            const { stream_id } = await streamStart(
              await resolveProfile(profileForTab(guardProfile, tab)),
              built.command,
              STREAM_PAGE_SIZE,
            );
            patchTab(tab.id, { stream: { id: stream_id, done: false } });
            const page = await streamNext(stream_id);
            const elapsed = Date.now() - t0;
            if (page.done) void streamStop(stream_id);
            patchTab(tab.id, {
              executing: false,
              outcome: {
                result_sets: [
                  { columns: page.columns, rows: page.rows, truncated: false, affected_rows: null },
                ],
                elapsed_ms: elapsed,
                messages: [],
                reconnected: false,
              },
              activeResultSet: 0,
              runSeq: tab.runSeq + 1,
              stream: { id: stream_id, done: page.done },
              resultView: page.rows.length > 0 ? "results" : "messages",
            });
            setHistory(
              addHistory({
                profileId: tab.profileId,
                profileName: guardProfile.name,
                sql: built.command,
                elapsedMs: elapsed,
                rows: page.rows.length,
              }),
            );
            return;
          } catch {
            if (cancelledRef.current.has(tab.id)) {
              cancelledRef.current.delete(tab.id);
              patchTab(tab.id, { executing: false, stream: null });
              return;
            }
            patchTab(tab.id, { stream: null }); // erro real → cai no execute
          }
        }

        try {
          const outcome = await execute(tab.sessionId, built.command, tab.maxRows);
          patchTab(tab.id, {
            executing: false,
            outcome,
            activeResultSet: 0,
            runSeq: tab.runSeq + 1,
            resultView: resultViewFor(outcome),
          });
          setHistory(
            addHistory({
              profileId: tab.profileId,
              profileName: guardProfile.name,
              sql: built.command,
              elapsedMs: outcome.elapsed_ms,
              rows: outcome.result_sets.reduce((acc, rs) => acc + rs.rows.length, 0),
            }),
          );
        } catch (e) {
          const raw = String(e);
          patchTab(tab.id, {
            executing: false,
            error: raw,
            sessionId: isConnectionError(raw) ? null : tab.sessionId,
            resultView: "messages",
          });
          setHistory(
            addHistory({ profileId: tab.profileId, profileName: guardProfile.name, sql: built.command, error: raw }),
          );
        }
        return;
      }

      // Kafka: `produce` é escrita — respeita somente-leitura e confirma em
      // produção. (Os demais comandos Kafka seguem pelo execute normal.)
      if (guardProfile?.driver === "kafka" && /^\s*produce\b/i.test(sql)) {
        if (guardProfile.readOnly) {
          patchTab(tab.id, {
            error: t("guard.kafkaReadOnly"),
            resultView: "messages",
          });
          return;
        }
        if (guardProfile.environment === "production") {
          const ok = await askConfirm(
            t("guard.prodKafkaTitle"),
            `${t("guard.prodKafkaBody", { name: guardProfile.name })}\n\n${sql.trim().slice(0, 200)}`,
            { confirmLabel: t("guard.publish"), danger: true },
          );
          if (!ok) return;
        }
      }

      // Redis: comando fora da lista de leitura (SET/DEL/FLUSHALL/CONFIG SET…)
      // é escrita — respeita somente-leitura e confirma em produção. A guarda
      // SQL genérica abaixo não conhece comandos Redis.
      if (guardProfile?.driver === "redis" && redisIsWrite(sql)) {
        if (guardProfile.readOnly) {
          patchTab(tab.id, {
            error:
              t("guard.redisReadOnly"),
            resultView: "messages",
          });
          return;
        }
        if (guardProfile.environment === "production") {
          const ok = await askConfirm(
            t("guard.prodRedisTitle"),
            `${t("guard.prodRedisBody", { name: guardProfile.name })}\n\n${(redisFirstWrite(sql) ?? sql.trim()).slice(0, 200)}`,
            { confirmLabel: t("toolbar.run"), danger: true },
          );
          if (!ok) return;
        }
      }

      // MCP: só tools com efeito colateral (write/create/delete/move…) passam
      // pelas guardas — leituras (read/list/get, e os verbos read da DSL) rodam
      // livres. O `call` genérico dispararia a guarda SQL por engano.
      if (guardProfile?.driver === "mcp" && mcpIsSideEffect(sql)) {
        if (guardProfile.readOnly) {
          patchTab(tab.id, {
            error:
              t("guard.mcpReadOnly"),
            resultView: "messages",
          });
          return;
        }
        if (guardProfile.environment === "production") {
          const ok = await askConfirm(
            t("guard.prodMcpTitle"),
            `${t("guard.prodMcpBody", { tool: mcpToolInvoked(sql) ?? "", name: guardProfile.name })}\n\n${sql.trim().slice(0, 200)}`,
            { confirmLabel: t("guard.call"), danger: true },
          );
          if (!ok) return;
        }
      }

      // Modo somente-leitura: bloqueia qualquer escrita antes de tudo.
      // (MCP e Redis têm guarda própria acima; aqui o `call`/`RENAME` dispararia
      // a regra SQL por engano.)
      const ownGuard = guardProfile?.driver === "mcp" || guardProfile?.driver === "redis";
      if (!ownGuard && guardProfile?.readOnly && isWriteSql(sql)) {
        patchTab(tab.id, {
          error:
            t("guard.sqlReadOnly"),
        });
        return;
      }

      // Bind variables (:nome): pergunta o valor uma vez e substitui como literal.
      const binds = findBindVars(sql);
      if (binds.length > 0) {
        const values: Record<string, string> = {};
        for (const name of binds) {
          const v = await askTextAsync(t("guard.bindValue", { name }), t("guard.bindPlaceholder"));
          if (v === null) return; // cancelou
          values[name] = v;
        }
        sql = applyBindVars(sql, values);
      }

      // Guarda de escrita com RAIO DE IMPACTO: produção ou escrita sem escopo
      // pedem confirmação. Quando dá, mede as linhas reais do alvo (sonda
      // count) e mostra o número — em vez de só chutar "sem WHERE = todas".
      if (!ownGuard && isWriteSql(sql)) {
        const isProd = guardProfile?.environment === "production";
        const dangers = dangerousStatements(sql);
        if (isProd || dangers.length > 0) {
          let affected: number | null = null;
          const probe = countProbe(sql);
          if (probe?.exact && probe.countSql) {
            try {
              const r = await execute(tab.sessionId, probe.countSql, 1);
              const n = Number(r.result_sets[0]?.rows[0]?.[0]);
              if (Number.isFinite(n)) affected = n;
            } catch {
              // sonda falhou (permissão/erro) → mantém só o aviso textual
            }
          }
          const body: string[] = [];
          if (isProd) body.push(t("guard.prodWrite", { name: guardProfile?.name ?? "" }));
          if (affected !== null) {
            const whole = probe && !probe.scoped ? t("guard.wholeTable") : "";
            body.push(t("guard.affectedRows", { count: fmtNumber(affected) }) + whole);
          } else if (dangers.length > 0) {
            body.push(...dangers);
          }
          body.push("", sql.trim().slice(0, 200), "", t("guard.runAnyway"));
          const ok = await askConfirm(
            t(isProd ? "guard.prodTitle" : "guard.destructiveTitle"),
            body.join("\n"),
            { confirmLabel: t(isProd ? "guard.runInProd" : "toolbar.run"), danger: true },
          );
          if (!ok) return;
        }
      }

      // Transação manual: abre BEGIN na sessão da aba antes do primeiro comando.
      if (!tab.autocommit && !tab.txnActive) {
        try {
          const driver = profiles.find((p) => p.id === tab.profileId)?.driver;
          const begin = driver ? transactionFor(driver).begin : "BEGIN;";
          await execute(tab.sessionId, begin, 10);
          patchTab(tab.id, { txnActive: true });
        } catch (e) {
          patchTab(tab.id, { error: String(e) });
          return;
        }
      }

      const profile = profiles.find((p) => p.id === tab.profileId);
      const profileName = profile?.name ?? "?";
      if (tab.stream) void streamStop(tab.stream.id);
      // A tabela do modo edição só sobrevive se o comando ainda é dela (ver sourceAfterRun).
      patchTab(tab.id, { executing: true, startedAt: Date.now(), error: null, plan: null, stream: null, ranSql: sql, source: sourceAfterRun(tab.source, sql) });

      // SELECT único → streaming (primeira página rápida, resto sob demanda).
      // Não usa em transação manual nem com o grid destacado.
      if (
        profile &&
        tab.autocommit &&
        !detachedTabsRef.current.has(tab.id) &&
        isStreamable(profile.driver, sql)
      ) {
        try {
          const t0 = Date.now();
          // O stream abre conexão PRÓPRIA: precisa ir ao banco da aba (trocado pelo seletor), não ao do perfil.
          const { stream_id } = await streamStart(await resolveProfile(profileForTab(profile, tab)), sql, STREAM_PAGE_SIZE);
          // Marca o stream ANTES de buscar a 1ª página → Cancelar já funciona nela
          // (a 1ª página pode demorar, ex.: pg_sleep).
          patchTab(tab.id, { stream: { id: stream_id, done: false } });
          const page = await streamNext(stream_id);
          const elapsed = Date.now() - t0;
          const outcome = {
            result_sets: [
              { columns: page.columns, rows: page.rows, truncated: false, affected_rows: null },
            ],
            elapsed_ms: elapsed,
            messages: [],
            reconnected: false,
          };
          if (page.done) void streamStop(stream_id);
          patchTab(tab.id, {
            executing: false,
            outcome,
            activeResultSet: 0,
            runSeq: tab.runSeq + 1,
            stream: { id: stream_id, done: page.done },
            resultView: page.rows.length > 0 ? "results" : "messages",
          });
          setHistory(
            addHistory({
              profileId: tab.profileId,
              profileName,
              sql,
              elapsedMs: elapsed,
              rows: page.rows.length,
            }),
          );
          return;
        } catch {
          // Cancelado pelo usuário: encerra limpo, sem re-executar a query.
          if (cancelledRef.current.has(tab.id)) {
            cancelledRef.current.delete(tab.id);
            patchTab(tab.id, { executing: false, stream: null });
            return;
          }
          // Erro real: limpa o stream e cai para o execute normal (mensagem
          // precisa / queries que não podem rodar via cursor).
          patchTab(tab.id, { stream: null });
        }
      }

      try {
        // Scripts com DELIMITER (rotinas MySQL) rodam em lotes sequenciais.
        const batches = splitDelimiterBatches(sql);
        let outcome: QueryOutcome;
        if (batches.length > 1) {
          outcome = { result_sets: [], elapsed_ms: 0, messages: [], reconnected: false };
          for (let i = 0; i < batches.length; i++) {
            try {
              const partial = await execute(tab.sessionId, batches[i], tab.maxRows);
              outcome.result_sets.push(...partial.result_sets);
              outcome.elapsed_ms += partial.elapsed_ms;
              outcome.reconnected ||= partial.reconnected;
            } catch (e) {
              throw new Error(`lote ${i + 1} de ${batches.length}: ${e}`);
            }
          }
        } else {
          outcome = await execute(tab.sessionId, sql, tab.maxRows);
        }
        patchTab(tab.id, {
          executing: false,
          outcome,
          activeResultSet: firstDataSet(outcome),
          runSeq: tab.runSeq + 1,
          resultView: resultViewFor(outcome),
        });
        // DDL (CREATE/DROP/ALTER) → o autocomplete acompanha sem reconectar.
        if (profile) noteSchemaChange(profile.id, profile.driver, tab.sessionId, sql);
        setHistory(
          addHistory({
            profileId: tab.profileId,
            profileName,
            sql,
            elapsedMs: outcome.elapsed_ms,
            rows: outcome.result_sets.reduce((acc, rs) => acc + rs.rows.length, 0),
          }),
        );
      } catch (e) {
        const raw = String(e);
        // Conexão caiu (e o backend não conseguiu reconectar): volta a aba ao
        // estado DESCONECTADO para aparecer o «⏻ conectar»/seletor de conexão.
        if (isConnectionError(raw)) {
          patchTab(tab.id, {
            executing: false,
            error: raw,
            sessionId: null,
            txnActive: false,
            resultView: "messages",
          });
        } else {
          patchTab(tab.id, { executing: false, error: raw, resultView: "messages" });
        }
        setHistory(addHistory({ profileId: tab.profileId, profileName, sql, error: raw }));
      }
    },
    [tabs, activeTabId, profiles, editorRef, detachedTabsRef, patchTab, setHistory, askConfirm, askTextAsync, resolveProfile],
  );

  // Cancela a query da aba ativa. Retorna a latência do cancelamento em ms (do
  // clique até o servidor confirmar) para a UI mostrar "cancelada em X ms" — ou
  // null quando não há o que cancelar ou é o caminho de streaming.
  const cancelActiveTab = useCallback(async (): Promise<number | null> => {
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab) return null;
    if (tab.stream && !tab.stream.done) {
      cancelledRef.current.add(tab.id);
      void streamStop(tab.stream.id);
      patchTab(tab.id, { executing: false, stream: { ...tab.stream, done: true } });
      return null;
    }
    if (tab.sessionId && tab.executing) {
      const t0 = performance.now();
      try {
        await cancelQuery(tab.sessionId);
        return Math.round(performance.now() - t0);
      } catch {
        // melhor esforço: a query pode terminar antes do cancel chegar
        return null;
      }
    }
    return null;
  }, [tabs, activeTabId, patchTab]);

  return { runActiveTab, cancelActiveTab };
}
