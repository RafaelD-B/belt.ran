import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import { aiRunQuery, keychainDelete, keychainGet, keychainSet } from "./api";
import { completionCatalogFor } from "./catalog";
import type { ConnectionProfile, QueryOutcome } from "./types";
import { getLang, t } from "./i18n";

// Tudo que vai PARA O MODELO (prompt, tool, retornos do run_query) é inglês
// fixo; o idioma da RESPOSTA segue a UI (instrução no prompt). O que o
// usuário lê direto (erros, avisos) vem do catálogo i18n.

/** A chave da API vive no Keychain do macOS, como as senhas de banco. */
const KEYCHAIN_ACCOUNT = "anthropic-api-key";

export interface AiMessage {
  role: "user" | "assistant";
  content: string;
}

let cachedKey: string | null | undefined;

export async function getAiKey(): Promise<string | null> {
  if (cachedKey !== undefined) return cachedKey;
  try {
    cachedKey = await keychainGet(KEYCHAIN_ACCOUNT);
  } catch {
    cachedKey = null;
  }
  return cachedKey;
}

export async function setAiKey(key: string): Promise<void> {
  await keychainSet(KEYCHAIN_ACCOUNT, key);
  cachedKey = key;
}

export async function clearAiKey(): Promise<void> {
  await keychainDelete(KEYCHAIN_ACCOUNT);
  cachedKey = null;
}

/** Schema da conexão como contexto compacto: ns.tabela(col, col, …). */
function schemaContext(profile: ConnectionProfile): string {
  const catalog = completionCatalogFor(profile.id);
  if (!catalog) {
    return "(schema not loaded yet — the user must expand the connection in the explorer to load it)";
  }
  const lines: string[] = [];
  let budget = 0;
  for (const [ns, tables] of catalog.tables) {
    for (const table of tables) {
      const cols = (catalog.columns.get(`${ns}.${table}`) ?? []).map((c) => c.name).join(", ");
      const line = `${ns}.${table}(${cols})`;
      budget += line.length;
      if (budget > 60_000) {
        lines.push("… (large schema — list truncated)");
        return lines.join("\n");
      }
      lines.push(line);
    }
  }
  return lines.length ? lines.join("\n") : "(database with no visible tables)";
}

/** Result set → texto compacto para o modelo (cap de linhas e chars). */
function resultToText(outcome: QueryOutcome): string {
  const rs = outcome.result_sets[0];
  if (!rs) return "(no result)";
  if (rs.columns.length === 0) return "(command returned no rows)";
  const header = rs.columns.map((c) => c.name).join(" | ");
  const rows = rs.rows.slice(0, 100).map((r) => r.map((v) => v ?? "NULL").join(" | "));
  let text = [header, ...rows].join("\n");
  if (rs.rows.length > 100 || rs.truncated) {
    text += `\n… (${rs.truncated ? "200+" : rs.rows.length} rows in total, showing 100)`;
  }
  return text.length > 8_000 ? `${text.slice(0, 8_000)}\n… (output truncated)` : text;
}

function systemPrompt(profile: ConnectionProfile): string {
  const dialect = profile.driver === "postgres" ? "PostgreSQL" : "MySQL";
  const language = { pt: "Brazilian Portuguese", en: "English", es: "Spanish" }[getLang()];
  return `You are the SQL copilot of belt.ran, a database administration tool used by DBAs and developers.

Active connection: ${dialect} ("${profile.name}"). Write ALL SQL in the ${dialect} dialect.

Schema of the connected database, as namespace.table(columns):
${schemaContext(profile)}

Rules:
- Answer in ${language}, straight to the point.
- Put all SQL in \`\`\`sql blocks — the user inserts them into the editor with one click.
- Prefer a single ready-to-run query; explain in 1 to 3 sentences after the block.
- Only use tables and columns present in the schema above; if something you need doesn't exist, say what is missing instead of inventing it.
- For destructive operations (UPDATE/DELETE/DROP/TRUNCATE), include a checking SELECT first and explicitly warn about the risk.
- When asked to optimize, explain the reason for the change (index, sargability, plan).
- If the run_query tool is available, use it to inspect real data (counts, samples, distinct values) whenever the answer depends on the data and not only on the schema. It is read-only.`;
}

export interface StreamHandle {
  abort: () => void;
}

/** Conversa em streaming; onDelta recebe cada trecho de texto. Com
 *  querySessionId, o modelo ganha a ferramenta run_query (somente leitura)
 *  e o Tool Runner do SDK conduz o loop agêntico. */
export async function streamChat(
  profile: ConnectionProfile,
  history: AiMessage[],
  onDelta: (text: string) => void,
  handle?: (h: StreamHandle) => void,
  querySessionId?: string,
  onToolUse?: (sql: string) => void,
): Promise<void> {
  const key = await getAiKey();
  if (!key) throw new Error(t("ai.noKey"));

  // App desktop: a chave é do próprio usuário e sai do Keychain — o acesso
  // direto do webview é o equivalente a um app nativo chamando a API.
  const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });

  const runQuery = betaTool({
    name: "run_query",
    description:
      "Runs a READ-ONLY SQL query (a single statement: SELECT/WITH/SHOW/EXPLAIN) on the connected database and returns up to 100 rows. Use it to inspect real data — counts, samples, distinct values — before answering.",
    inputSchema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "A single, read-only query" },
      },
      required: ["sql"],
      additionalProperties: false,
    },
    run: async (input) => {
      const sql = String((input as { sql?: unknown }).sql ?? "");
      onToolUse?.(sql);
      if (!querySessionId) return "ERROR: no database session available.";
      // A guarda e a máscara moram no Rust (`ai_run_query`): texto que começa com SELECT/WITH não basta
      // (`WITH d AS (DELETE … RETURNING *) SELECT …` escreve), e o resultado segue para o provedor do modelo.
      try {
        return resultToText(await aiRunQuery(querySessionId, profile.driver, sql, 200));
      } catch (e) {
        return `ERROR: ${e}`;
      }
    },
  });

  const runner = client.beta.messages.toolRunner({
    model: "claude-opus-4-8",
    max_tokens: 64000,
    thinking: { type: "adaptive" },
    system: [
      {
        type: "text",
        text: systemPrompt(profile),
        // O schema é grande e estável por conexão: cacheia o prefixo.
        cache_control: { type: "ephemeral" },
      },
    ],
    messages: history.map((m) => ({ role: m.role, content: m.content })),
    tools: querySessionId ? [runQuery] : [],
    stream: true,
  });

  let aborted = false;
  for await (const messageStream of runner) {
    handle?.({
      abort: () => {
        aborted = true;
        messageStream.abort();
      },
    });
    for await (const event of messageStream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        onDelta(event.delta.text);
      }
    }
    if (aborted) return;
    const message = await messageStream.finalMessage();
    if (message.stop_reason === "refusal") {
      onDelta(`\n\n_${t("ai.refused")}_`);
    } else if (message.stop_reason === "max_tokens") {
      onDelta(`\n\n_${t("ai.truncated")}_`);
    }
  }
}
