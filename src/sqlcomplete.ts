// Lógica pura do IntelliSense de SQL — sem dependência do Monaco, para poder
// testar em unidade. `completion.ts` mapeia estes itens para o provider.

import type { CatalogColumn, CompletionCatalog } from "./catalog";
// `tr`: este arquivo usa `t` como nome de tabela nos laços.
import { t as tr } from "./i18n";

export const KEYWORDS = [
  "SELECT", "FROM", "WHERE", "GROUP BY", "ORDER BY", "HAVING", "LIMIT",
  "OFFSET", "INSERT INTO", "VALUES", "UPDATE", "SET", "DELETE FROM",
  "CREATE TABLE", "CREATE INDEX", "CREATE VIEW", "ALTER TABLE", "DROP TABLE",
  "INNER JOIN", "LEFT JOIN", "RIGHT JOIN", "FULL JOIN", "CROSS JOIN", "ON",
  "AS", "AND", "OR", "NOT", "IN", "EXISTS", "BETWEEN", "LIKE", "ILIKE",
  "IS NULL", "IS NOT NULL", "DISTINCT", "UNION", "UNION ALL", "CASE", "WHEN",
  "THEN", "ELSE", "END", "WITH", "RETURNING", "BEGIN", "COMMIT", "ROLLBACK",
  "EXPLAIN", "ANALYZE",
];

/** Função built-in do dialeto (ex.: COALESCE, NOW). O `insertText` é montado
 *  no provider como snippet: `nome($0)` (cursor entre parênteses) ou `nome()`. */
export interface SqlFunction {
  /** Nome exibido/inserido (ex.: "COALESCE"). */
  name: string;
  /** `true` quando recebe argumentos → cursor fica dentro dos parênteses. */
  args: boolean;
  /** Assinatura + descrição curta, mostrada no `detail`. */
  detail: string;
}

/** Palavras que nunca são um alias real (aparecem logo após FROM/JOIN). */
export const RESERVED = new Set([
  "select", "where", "on", "set", "left", "right", "inner", "outer", "full",
  "cross", "join", "group", "order", "having", "limit", "union", "values",
  "using", "natural", "lateral", "returning",
]);

/** FROM/JOIN/UPDATE/INTO <tabela> [alias] → mapa alias/nome → tabela. */
export function collectAliases(text: string): Map<string, string> {
  const aliases = new Map<string, string>();
  const re = /\b(?:from|join|update|into)\s+([\w$"`.]+)(?:\s+(?:as\s+)?([\w$]+))?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const table = m[1].replace(/["`]/g, "");
    const alias = m[2]?.toLowerCase();
    const bare = table.includes(".") ? table.split(".").pop()! : table;
    aliases.set(bare.toLowerCase(), table);
    if (alias && !RESERVED.has(alias)) aliases.set(alias, table);
  }
  return aliases;
}

/** Nomes definidos em WITH x AS (...) — não são tabelas reais. */
export function collectCtes(text: string): Set<string> {
  const ctes = new Set<string>();
  const re = /(?:\bwith\b|,)\s+([\w$]+)\s+as\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) ctes.add(m[1].toLowerCase());
  return ctes;
}

/** Nome sem qualificação de schema: `public.users` → `users`. */
function bareTable(table: string): string {
  return (table.includes(".") ? table.split(".").pop()! : table).toLowerCase();
}

/** `key` do mapa de colunas é `namespace.tabela`; devolve só a tabela. */
function tableOfKey(key: string): string {
  return key.split(".")[1] ?? "";
}

export type CompletionKind = "column" | "table" | "schema" | "keyword" | "join" | "function";

export interface SqlCompletionItem {
  label: string;
  insertText: string;
  kind: CompletionKind;
  detail?: string;
  /** Ordena a lista; menor = mais acima. */
  sortText: string;
}

export interface CompletionInput {
  catalog?: CompletionCatalog;
  /** Documento inteiro (para resolver aliases do FROM/JOIN). */
  fullText: string;
  /** Linha atual da coluna 0 até imediatamente antes da palavra digitada. */
  lineBefore: string;
  /** Funções built-in do dialeto ativo. Ausente → nenhuma função é sugerida. */
  functions?: readonly SqlFunction[];
}

function colDetail(prefix: string, c: CatalogColumn): string {
  return c.type ? `${prefix} · ${c.type}` : prefix;
}

/**
 * Monta as sugestões de SQL. Ordem de prioridade (sortText):
 *   00 JOIN por FK · 0 colunas em escopo · 1 tabelas · 2 schemas ·
 *   4 colunas fora de escopo (fallback) · 6 keywords.
 *
 * Depois de `alias.`/`schema.` o contexto é exclusivo (só o que faz sentido
 * ali). Numa posição de tabela (logo após FROM/JOIN/INTO/UPDATE) não sugere
 * colunas. Fora disso, colunas sempre aparecem — as das tabelas do FROM no
 * topo e, como rede de segurança, as demais colunas do banco logo abaixo.
 */
export function buildCompletions(input: CompletionInput): SqlCompletionItem[] {
  const { catalog, fullText, lineBefore } = input;
  const out: SqlCompletionItem[] = [];

  const dotMatch = /([\w$]+)\.$/.exec(lineBefore);

  // ---- Contexto «prefixo.» — colunas do alias/tabela ou tabelas do schema ----
  if (catalog && dotMatch) {
    const prefix = dotMatch[1];
    const lp = prefix.toLowerCase();

    // schema. → tabelas do schema
    let tables = catalog.tables.get(prefix);
    let schemaName = prefix;
    if (!tables) {
      for (const [ns, set] of catalog.tables) {
        if (ns.toLowerCase() === lp) { tables = set; schemaName = ns; break; }
      }
    }
    if (tables) {
      for (const t of tables) {
        out.push({ label: t, insertText: t, kind: "table", detail: tr("sqlc.tableIn", { schema: schemaName }), sortText: "0" + t });
      }
    }

    // alias./tabela. → colunas
    const aliases = collectAliases(fullText);
    const resolved = aliases.get(lp);
    const targets = new Set<string>([lp]);
    if (resolved) targets.add(bareTable(resolved));
    for (const [key, cols] of catalog.columns) {
      if (!targets.has(tableOfKey(key).toLowerCase())) continue;
      for (const c of cols) {
        out.push({ label: c.name, insertText: c.name, kind: "column", detail: colDetail(tr("sqlc.columnOf", { table: key }), c), sortText: "0" + c.name });
      }
    }
    return out; // contexto do ponto é exclusivo
  }

  // ---- Contexto geral ----
  if (catalog) {
    // Logo após FROM/JOIN/INTO/UPDATE espera-se uma tabela, não colunas.
    const expectsTable = /\b(from|join|into|update)\s+[\w."]*$/i.test(lineBefore);

    const aliases = collectAliases(fullText);
    const inScope = new Set<string>();
    for (const [, table] of aliases) inScope.add(bareTable(table));

    // nomes de coluna já sugeridos (evita duplicar homônimas entre tabelas)
    const emitted = new Set<string>();

    // 1) colunas das tabelas em escopo (topo)
    if (!expectsTable) {
      for (const [key, cols] of catalog.columns) {
        const t = tableOfKey(key);
        if (!inScope.has(t.toLowerCase())) continue;
        for (const c of cols) {
          const ln = c.name.toLowerCase();
          if (emitted.has(ln)) continue;
          emitted.add(ln);
          out.push({ label: c.name, insertText: c.name, kind: "column", detail: colDetail(tr("sqlc.columnOf", { table: t }), c), sortText: "0" + c.name });
        }
      }
    }

    // 2) JOIN automático por FK a partir das tabelas já no FROM/JOIN.
    //    Um «source» por tabela (o alias tem prioridade sobre o nome nu), para
    //    não duplicar o mesmo JOIN qualificado de duas formas.
    if (catalog.fks && catalog.fks.size > 0) {
      const srcByTable = new Map<string, string>();
      for (const [aliasOrName, table] of aliases) {
        const bare = bareTable(table);
        if (aliasOrName === bare) {
          if (!srcByTable.has(bare)) srcByTable.set(bare, bare);
        } else {
          srcByTable.set(bare, aliasOrName); // alias vence
        }
      }
      for (const [bare, src] of srcByTable) {
        const edges = catalog.fks.get(bare);
        if (!edges) continue;
        for (const e of edges) {
          out.push({
            label: `JOIN ${e.refTable} (FK ${e.column})`,
            insertText: `JOIN ${e.refTable} ON ${src}.${e.column} = ${e.refTable}.${e.refColumn}`,
            kind: "join",
            detail: `${bare}.${e.column} → ${e.refTable}.${e.refColumn}`,
            sortText: "00" + e.refTable,
          });
        }
      }
    }

    // 3) tabelas e schemas — namespaces de sistema (ex.: `sys`) ficam fora da
    //    sugestão geral (só aparecem via `sys.`), para não poluir.
    for (const [ns, tables] of catalog.tables) {
      if (catalog.systemNamespaces?.has(ns)) continue;
      for (const t of tables) {
        out.push({ label: t, insertText: t, kind: "table", detail: tr("sqlc.tableIn", { schema: ns }), sortText: "1" + t });
      }
    }
    for (const ns of catalog.namespaces) {
      out.push({ label: ns, insertText: ns, kind: "schema", detail: "schema", sortText: "2" + ns });
    }

    // 4) rede de segurança: demais colunas do banco (fora do FROM atual).
    //    Garante que colunas apareçam mesmo escrevendo de cima para baixo
    //    (SELECT antes do FROM) ou quando o FROM ainda não resolve.
    if (!expectsTable) {
      const oos = new Map<string, { name: string; type: string; table: string; multi: boolean }>();
      for (const [key, cols] of catalog.columns) {
        const t = tableOfKey(key);
        if (inScope.has(t.toLowerCase())) continue; // já cobertas no passo 1
        for (const c of cols) {
          const ln = c.name.toLowerCase();
          if (emitted.has(ln)) continue; // já está em escopo
          const ex = oos.get(ln);
          if (ex) ex.multi = true;
          else oos.set(ln, { name: c.name, type: c.type, table: t, multi: false });
        }
      }
      for (const info of oos.values()) {
        out.push({
          label: info.name,
          insertText: info.name,
          kind: "column",
          detail: info.multi ? tr("sqlc.columnMulti") : colDetail(tr("sqlc.columnOf", { table: info.table }), { name: info.name, type: info.type }),
          sortText: "4" + info.name,
        });
      }
    }
  }

  // Funções built-in do dialeto — não numa posição de tabela (após FROM/JOIN).
  const expectsTableName = /\b(from|join|into|update)\s+[\w."]*$/i.test(lineBefore);
  if (input.functions && !expectsTableName) {
    for (const fn of input.functions) {
      out.push({
        label: fn.name,
        insertText: fn.args ? `${fn.name}($0)` : `${fn.name}()`,
        kind: "function",
        detail: fn.detail,
        sortText: "5" + fn.name,
      });
    }
  }

  // keywords sempre por último
  for (const kw of KEYWORDS) {
    out.push({ label: kw, insertText: kw, kind: "keyword", sortText: "6" + kw });
  }

  return out;
}
