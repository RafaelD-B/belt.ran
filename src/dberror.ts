/**
 * Explica erros de CONEXÃO crus (do driver) no idioma da UI (catálogo connerr.*), de forma ESTRUTURADA e
 * cross-engine: devolve `{ title, hint?, raw, category? }` — no espírito do
 * `explainQueryError` (queryError.ts) — e **sempre preserva o `raw`** do servidor.
 * Erros de EXECUÇÃO de query ficam em queryError.ts.
 */
import { t } from "./i18n";
import type { MessageKey } from "./i18n";

export interface ConnErrorInfo {
  /** Título curto e acionável (idioma da UI). */
  title: string;
  /** Sugestão acionável, quando aplicável. */
  hint?: string;
  /** Mensagem original do servidor (SEMPRE preservada). */
  raw: string;
  /** Classe reconhecida, quando houver (ex.: "access-rule", "auth", "tls"). */
  category?: string;
}

type ConnRule = {
  re: RegExp;
  category: string;
  title: MessageKey;
  hint?: MessageKey;
};

// Ordem importa: a classe mais específica vem primeiro. "Host/IP não autorizado"
// (regra de acesso) vem ANTES de auth e de TLS para não ser confundido com eles.
const RULES: ConnRule[] = [
  {
    // Atlas derruba o handshake TLS ("fatal alert: InternalError") de IP fora da Network Access —
    // e de cluster M0 pausado. Parece timeout/TLS, mas a causa quase sempre é a lista de IPs.
    re: /mongodb\.net[\s\S]*received fatal alert: InternalError|received fatal alert: InternalError[\s\S]*mongodb\.net/i,
    category: "atlas-access",
    title: "connerr.atlasAccess",
    hint: "connerr.hint.atlasAccess",
  },
  {
    // MySQL antigo pedindo o login legado (`mysql_old_password`), que o driver recusa por padrão.
    re: /mysql_old_password/i,
    category: "legacy-auth",
    title: "connerr.legacyAuth",
    hint: "connerr.hint.legacyAuth",
  },
  {
    // pg_hba (Postgres) e "is not allowed to connect" (MySQL): o servidor recusa
    // o HOST do cliente por regra de acesso — não é senha errada nem TLS.
    re: /no pg_hba|pg_hba\.conf|is not allowed to connect/i,
    category: "access-rule",
    title: "connerr.accessRule",
    hint: "connerr.hint.accessRule",
  },
  {
    // Autenticação: senha/credencial. Cross-engine (PG, MySQL, SQL Server, Redis,
    // Mongo, DynamoDB). "permission denied" sozinho é ambíguo demais e fica fora.
    re: /password authentication failed|access denied|authentication failed|auth\w* fail|login failed|\bnoauth\b|\bwrongpass\b|invalid username-password|the security token included in the request is invalid|unrecognizedclientexception|role .+ does not exist/i,
    category: "auth",
    title: "connerr.auth",
    hint: "connerr.hint.auth",
  },
  {
    re: /database .+ does not exist|unknown database|no such database|catalog .+ not found|database .+ doesn'?t exist/i,
    category: "database",
    title: "connerr.database",
  },
  {
    re: /getaddrinfo|failed to lookup|name or service not known|nodename nor servname|no such host|could not translate host/i,
    category: "host",
    title: "connerr.host",
    hint: "connerr.hint.host",
  },
  {
    // Servidor inacessível: recusado/inalcançável. Antes de "timeout" para que
    // "Can't connect … (timed out)" caia aqui como inacessível.
    re: /connection refused|econnrefused|could ?n'?t connect|could not connect|can'?t connect to .+ server|broker may not be available|could not be established|no route to host|connection reset|failed to connect/i,
    category: "unreachable",
    title: "connerr.unreachable",
    hint: "connerr.hint.unreachable",
  },
  {
    // MongoDB: o driver não achou nenhum servidor do cluster/replica set a tempo.
    re: /server selection timeout|no available servers/i,
    category: "mongo-selection",
    title: "connerr.mongoSelection",
    hint: "connerr.hint.mongoSelection",
  },
  {
    re: /tim(e|ed)?\s?-?\s?out|timeout expired/i,
    category: "timeout",
    title: "connerr.timeout",
    hint: "connerr.hint.timeout",
  },
  {
    re: /\bssl\b|\btls\b|self.signed|certificate|handshake/i,
    category: "tls",
    title: "connerr.tls",
    hint: "connerr.hint.tls",
  },
];

/** Explica um erro de conexão preservando sempre o texto cru do servidor. */
export function explainConnError(raw: string): ConnErrorInfo {
  for (const rule of RULES) {
    if (rule.re.test(raw)) {
      return { title: t(rule.title), hint: rule.hint && t(rule.hint), raw, category: rule.category };
    }
  }
  // Não reconhecido: 1ª linha como título; o texto do servidor fica visível no raw.
  const firstLine = raw.split("\n")[0];
  return { title: firstLine || t("connerr.fallback"), raw };
}

/** Tira o ruído do Debug do driver Rust do MongoDB (`Kind: `, `labels`, `source: None`…). */
function tidyMongo(s: string): string {
  return s
    .replace(/,?\s*labels: \{\}/g, "")
    .replace(/,?\s*source: None/g, "")
    .replace(/,?\s*server response: None/g, "")
    .replace(/\bKind: /g, "")
    // rótulos do driver («SystemOverloadedError»…) só confundem: o Atlas os põe até em IP bloqueado
    .replace(/,?\s*labels: \{[^}]*\}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Texto cru do servidor em forma legível para EXIBIR (o «Copiar» continua levando o cru). Hoje
 * reorganiza o erro de seleção de servidor do MongoDB — um parágrafo enorme com a topologia
 * inteira — em uma linha por servidor; o resto passa como veio.
 */
export function formatRawError(raw: string): string {
  const at = raw.indexOf("Servers: [");
  if (!/server selection timeout/i.test(raw) || at < 0) return raw;
  const head = tidyMongo(raw.slice(0, raw.indexOf("Topology:") >= 0 ? raw.indexOf("Topology:") : at))
    .replace(/^connection failed:\s*/i, "")
    .replace(/[.:,\s]+$/, "");
  const topo = /Topology:\s*\{\s*Type:\s*(\w+)(?:,\s*Set Name:\s*([^,]+))?/.exec(raw);
  const lines = [head];
  if (topo) lines.push(`Topology: ${topo[1]}${topo[2] ? ` · ${topo[2].trim()}` : ""}`);
  for (const chunk of raw.slice(at).split("{ Address: ").slice(1)) {
    const addr = chunk.slice(0, chunk.indexOf(",")).trim();
    const type = /Type:\s*(\w+)/.exec(chunk)?.[1];
    const e = chunk.indexOf("Error: ");
    let err = e >= 0 ? chunk.slice(e + 7) : "";
    err = err.replace(/\s*\}\s*(,\s*)?(\]\s*\}[\s\S]*)?$/, "");
    err = tidyMongo(err);
    lines.push(`  ${addr}${type && type !== "Unknown" ? ` (${type})` : ""}${err ? ` — ${err}` : ""}`);
  }
  return lines.join("\n");
}

/**
 * Assinaturas de conexão CAÍDA (sessão morreu) — distinto de erro de config.
 * Quando bate, a aba deve voltar ao estado desconectado para reconectar.
 */
const DROP_PATTERNS: RegExp[] = [
  /connection (refused|reset|closed|forcibly closed)|econnrefused|econnreset/i,
  /broken pipe|server closed the connection|terminating connection|connection (is )?closed|connection unexpectedly/i,
  /lost connection|server has gone away|mysql server has gone away/i,
  /tim(e|ed)?\s?-?\s?out|timeout expired/i,
];

/** O erro indica que a conexão caiu (e não um erro de SQL/config)? */
export function isConnectionError(raw: string): boolean {
  return DROP_PATTERNS.some((re) => re.test(raw));
}
