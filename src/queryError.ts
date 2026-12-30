// Explica erros de EXECUÇÃO de query (sintaxe, coluna/tabela inexistente,
// constraints, tipo, permissão…) no idioma da UI (catálogo qerr.*), com uma dica acionável — mantendo
// sempre a mensagem crua do servidor por baixo. Cross-engine: casa as
// assinaturas de PostgreSQL, MySQL, SQL Server, SQLite e ClickHouse.
//
// (Erros de CONEXÃO ficam em dberror.ts; aqui é só o que vem ao rodar SQL.)

import type { DriverKind } from "./types";
import { t } from "./i18n";
import type { MessageKey } from "./i18n";

export interface QueryErrorInfo {
  /** Título curto e claro da categoria (idioma da UI). */
  title: string;
  /** Sugestão acionável, quando aplicável. */
  hint?: string;
  /** Mensagem original do servidor (sempre preservada). */
  raw: string;
  /** Categoria reconhecida (ex.: "undefined-column"), quando houver. */
  category?: string;
  /** Nome do objeto problemático (coluna/tabela), para "você quis dizer". */
  subject?: string;
  /** Linha do comando que falhou, quando o script tinha vários (MongoDB). */
  line?: number;
}

type Rule = {
  re: RegExp;
  /** Monta o título; `m` são os grupos do regex. */
  title: (m: RegExpMatchArray) => string;
  hint?: MessageKey;
  category?: string;
  /** Extrai o nome do objeto problemático dos grupos. */
  subject?: (m: RegExpMatchArray) => string | undefined;
};

const q = (s: string | undefined) => (s ? `«${s}»` : "");

// Ordem importa: as regras mais específicas vêm primeiro.
const RULES: Rule[] = [
  // ---- coluna inexistente ----
  {
    re: /column ["'`]?([\w$.]+)["'`]? does not exist|unknown column ['"`]?([\w$.]+)['"`]?|no such column:?\s*([\w$.]+)|invalid column name ['"`]?([\w$.]+)['"`]?|unknown identifier:?\s*['"`]?([\w$.]+)['"`]?/i,
    title: (m) => t("qerr.undefinedColumn", { name: q(m[1] || m[2] || m[3] || m[4] || m[5]) }),
    hint: "qerr.hint.undefinedColumn",
    category: "undefined-column",
    subject: (m) => m[1] || m[2] || m[3] || m[4] || m[5],
  },
  // ---- tabela/relação inexistente ----
  {
    re: /relation ["'`]?([\w$.]+)["'`]? does not exist|table ['"`]?([\w$.]+)['"`]? doesn'?t exist|no such table:?\s*([\w$.]+)|invalid object name ['"`]?([\w$.]+)['"`]?|unknown table ['"`]?([\w$.]+)['"`]?/i,
    title: (m) => t("qerr.undefinedTable", { name: q(m[1] || m[2] || m[3] || m[4] || m[5]) }),
    hint: "qerr.hint.undefinedTable",
    category: "undefined-table",
    subject: (m) => m[1] || m[2] || m[3] || m[4] || m[5],
  },
  // ---- valor duplicado (unique) ----
  {
    re: /duplicate key value violates unique constraint ["'`]?([\w$.]+)["'`]?|duplicate entry ['"`]?(.+?)['"`]? for key|unique constraint failed:?\s*([\w$.,]+)|violation of unique key constraint ['"`]?([\w$.]+)['"`]?/i,
    title: (m) =>
      t("qerr.duplicate", { name: q(m[1] || m[3] || m[4] || (m[2] ? t("qerr.valueOf", { value: m[2] }) : "")) }),
    hint: "qerr.hint.duplicate",
  },
  // ---- NOT NULL ----
  {
    re: /null value in column ["'`]?([\w$.]+)["'`]? .*not-null|column ['"`]?([\w$.]+)['"`]? cannot be null|not null constraint failed:?\s*([\w$.]+)|cannot insert the value null into column ['"`]?([\w$.]+)['"`]?/i,
    title: (m) => t("qerr.notNull", { name: q(m[1] || m[2] || m[3] || m[4]) }),
    hint: "qerr.hint.notNull",
  },
  // ---- chave estrangeira ----
  {
    re: /foreign key constraint|violates foreign key|a foreign key constraint fails|conflicted with the (reference|foreign key) constraint/i,
    title: () => t("qerr.foreignKey"),
    hint: "qerr.hint.foreignKey",
  },
  // ---- CHECK ----
  {
    re: /check constraint ["'`]?([\w$.]+)["'`]?|violates check constraint|conflicted with the check constraint/i,
    title: (m) => (m[1] ? t("qerr.checkNamed", { name: q(m[1]) }) : t("qerr.check")),
    hint: "qerr.hint.check",
  },
  // ---- coluna ambígua ----
  {
    re: /column reference ["'`]?([\w$.]+)["'`]? is ambiguous|ambiguous column name:?\s*['"`]?([\w$.]+)['"`]?|column ['"`]?([\w$.]+)['"`]? in field list is ambiguous/i,
    title: (m) => t("qerr.ambiguous", { name: q(m[1] || m[2] || m[3]) }),
    hint: "qerr.hint.ambiguous",
  },
  // ---- divisão por zero ----
  {
    re: /division by zero|divide by zero|divided by zero/i,
    title: () => t("qerr.divZero"),
    hint: "qerr.hint.divZero",
  },
  // ---- tipo/conversão ----
  {
    re: /invalid input syntax for type ([\w ]+)|conversion failed when converting|incorrect .+ value|data truncated for column|datatype mismatch|cannot be cast|invalid text representation/i,
    title: (m) => (m[1] ? t("qerr.typeNamed", { name: q(m[1].trim()) }) : t("qerr.type")),
    hint: "qerr.hint.type",
  },
  // ---- permissão ----
  {
    re: /permission denied for|access denied for user|the (select|insert|update|delete|execute|\w+) permission was denied|must be owner of/i,
    title: () => t("qerr.permission"),
    hint: "qerr.hint.permission",
  },
  // ---- sintaxe (por último: assinatura genérica) ----
  {
    re: /syntax error(?:\s+at or near\s+["'`]?([^"'`\n]+)["'`]?)?|incorrect syntax near ['"`]?([^"'`\n]+)['"`]?|you have an error in your sql syntax/i,
    title: (m) => {
      const near = m[1] || m[2];
      return near ? t("qerr.syntaxNear", { near: q(near.trim()) }) : t("qerr.syntax");
    },
    hint: "qerr.hint.syntax",
    category: "syntax",
    subject: (m) => (m[1] || m[2])?.trim(),
  },
];

/**
 * Acha o intervalo [start, end) do token problemático no SQL, para sublinhar no
 * editor. Prefere ocorrência como palavra inteira; cai para substring simples.
 * `null` quando não há token ou ele não aparece no texto.
 */
export function locateError(sql: string, subject: string | undefined, line?: number): { start: number; end: number } | null {
  // Script com vários comandos (Mongo): o erro diz a linha — procura o token só nela, ou marca a linha toda.
  if (line && line > 0) {
    const lines = sql.split("\n");
    if (line <= lines.length) {
      const offset = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
      const inLine = locateError(lines[line - 1], subject);
      if (inLine) return { start: offset + inLine.start, end: offset + inLine.end };
      const text = lines[line - 1];
      const lead = text.length - text.trimStart().length;
      if (text.trim()) return { start: offset + lead, end: offset + text.trimEnd().length };
    }
  }
  const tok = subject?.trim();
  if (!tok || tok.length < 1) return null;
  // último segmento (schema.tab.col → col) casa melhor com o texto digitado.
  const bare = tok.split(".").pop() ?? tok;
  const esc = bare.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const word = new RegExp(`\\b${esc}\\b`, "i").exec(sql);
  if (word) return { start: word.index, end: word.index + bare.length };
  const idx = sql.toLowerCase().indexOf(bare.toLowerCase());
  return idx >= 0 ? { start: idx, end: idx + bare.length } : null;
}

// ---- MongoDB: os erros do próprio belt.ran (parser do shell) e os do servidor ----
// Cada banco é único: estas regras só valem para o Mongo, antes das genéricas de SQL.
const MONGO_RULES: Rule[] = [
  {
    re: /unsupported Mongo operation: '([^']+)'/i,
    title: (m) => t("qerr.mongo.method", { name: q(m[1]) }),
    hint: "qerr.hint.mongo.method",
    category: "mongo-method",
    subject: (m) => m[1],
  },
  {
    re: /invalid Mongo command/i,
    title: () => t("qerr.mongo.command"),
    hint: "qerr.hint.mongo.command",
    category: "mongo-command",
  },
  {
    re: /invalid filter|o filtro deve ser um objeto|each pipeline stage must be an object|o pipeline deve ser um array/i,
    title: () => t("qerr.mongo.argument"),
    hint: "qerr.hint.mongo.argument",
    category: "mongo-argument",
  },
  {
    re: /missing '\)' parenthesis/i,
    title: () => t("qerr.mongo.paren"),
    hint: "qerr.hint.mongo.paren",
    category: "mongo-syntax",
  },
  {
    re: /E11000 duplicate key error.*?(?:index: (\S+))?/i,
    title: (m) => t("qerr.duplicate", { name: q(m[1]) }),
    hint: "qerr.hint.duplicate",
    category: "duplicate",
  },
  {
    re: /not authorized on (\S+) to execute command|Unauthorized|requires authentication/i,
    title: () => t("qerr.permission"),
    hint: "qerr.hint.mongo.permission",
    category: "permission",
  },
];

/** `query error: line 3: …` (script do Mongo com vários comandos) → (3, resto). */
function splitLine(text: string): { line?: number; body: string } {
  const m = /^(?:query error:\s*)?line (\d+):\s*/i.exec(text);
  if (!m) return { body: text };
  return { line: Number(m[1]), body: text.slice(m[0].length) };
}

/**
 * Explica um erro de execução. Sempre devolve `raw`; `title`/`hint` vêm quando
 * a categoria é reconhecida (senão o título é a 1ª linha do próprio erro).
 */
export function explainQueryError(raw: string, driver?: DriverKind): QueryErrorInfo {
  const full = (raw ?? "").trim();
  const { line, body } = driver === "mongodb" ? splitLine(full) : { line: undefined, body: full };
  // O prefixo genérico do backend não ajuda quem lê: sai do texto mostrado.
  const text = driver === "mongodb" ? body.replace(/^query error:\s*/i, "") : full;
  const rules = driver === "mongodb" ? [...MONGO_RULES, ...RULES] : RULES;
  for (const rule of rules) {
    const m = text.match(rule.re);
    if (m) {
      const subject = rule.subject?.(m);
      // desqualifica schema.tabela.coluna → último segmento, para o match.
      const bare = subject?.split(".").pop();
      return {
        title: rule.title(m),
        hint: rule.hint && t(rule.hint),
        raw: text,
        category: rule.category,
        subject: bare,
        line,
      };
    }
  }
  // Sem categoria: usa a 1ª linha como título (o resto continua no raw).
  const firstLine = text.split("\n")[0];
  return { title: firstLine || t("qerr.fallback"), raw: text, line };
}

/** Distância de edição (Levenshtein) entre duas strings. */
function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let cur = new Array(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

/**
 * "Você quis dizer?": o candidato mais próximo de `name` (case-insensitive) por
 * distância de edição, dentro de um limiar tolerante a typos. `null` se nada
 * for próximo o bastante.
 */
export function didYouMean(name: string, candidates: string[]): string | null {
  const target = name.trim().toLowerCase();
  if (target.length < 2) return null;
  // limiar: proporcional ao tamanho (typos curtos toleram 1-2; nomes longos mais).
  const threshold = Math.max(2, Math.floor(target.length / 3));
  let best: string | null = null;
  let bestDist = Infinity;
  for (const c of candidates) {
    const cand = c.toLowerCase();
    if (cand === target) return null; // igual → não é typo (não sugere)
    const d = editDistance(target, cand);
    if (d < bestDist && d <= threshold) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}
