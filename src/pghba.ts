// Edição do pg_hba de um cluster Patroni (modo DBA, licenciado). O Patroni guarda as
// linhas na configuração dinâmica (`postgresql.pg_hba`) e reescreve o pg_hba.conf de
// todos os nós, com reload. Aqui fica a parte pura: validar cada linha, avisar do que
// pode trancar alguém para fora e mostrar a diferença antes de aplicar.

import { t } from "./i18n";

const TYPES = new Set(["local", "host", "hostssl", "hostnossl", "hostgssenc", "hostnogssenc"]);
const INCLUDES = new Set(["include", "include_if_exists", "include_dir"]);
const METHODS = new Set(["trust", "reject", "scram-sha-256", "md5", "password", "gss", "sspi", "ident", "peer", "ldap", "radius", "cert", "pam", "bsd", "oauth"]);

export interface HbaIssue {
  /** Linha (1-based) no texto editado. */
  line: number;
  text: string;
}

export interface HbaRule {
  type: string;
  databases: string[];
  users: string[];
  address: string | null;
  method: string;
}

/** Quebra a linha em campos, respeitando aspas e cortando o comentário (`#` fora de aspas). */
export function hbaFields(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  let has = false;
  for (const ch of line) {
    if (ch === '"') {
      quoted = !quoted;
      cur += ch;
      has = true;
    } else if (!quoted && ch === "#") {
      break;
    } else if (!quoted && /\s/.test(ch)) {
      if (has) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (has) out.push(cur);
  return out;
}

const isIp = (s: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) || (s.includes(":") && /^[0-9a-f:.]+$/i.test(s));
const isMask = (s: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) || (s.includes(":") && /^[0-9a-f:]+$/i.test(s));
const list = (s: string) => s.split(",").map((x) => x.replace(/^"|"$/g, "")).filter(Boolean);

/** Interpreta uma linha de regra (sem comentário). null + erro se não for válida. */
export function parseHbaRule(line: string): { rule: HbaRule | null; error?: string } {
  const f = hbaFields(line);
  if (f.length === 0) return { rule: null };
  const type = f[0].toLowerCase();
  if (INCLUDES.has(type)) return f.length === 2 ? { rule: null } : { rule: null, error: t("hba.err.include") };
  if (!TYPES.has(type)) return { rule: null, error: t("hba.err.type", { type: f[0] }) };
  let methodAt = 3;
  let address: string | null = null;
  if (type !== "local") {
    if (f.length < 5) return { rule: null, error: t("hba.err.fields") };
    address = f[3];
    // «IP máscara» em dois campos (sem /)
    if (!address.includes("/") && isIp(address) && f[4] && isMask(f[4])) methodAt = 5;
    else methodAt = 4;
  }
  const method = f[methodAt]?.toLowerCase();
  if (!method) return { rule: null, error: t("hba.err.fields") };
  if (!METHODS.has(method)) return { rule: null, error: t("hba.err.method", { method: f[methodAt] }) };
  const bad = f.slice(methodAt + 1).find((o) => !/^[^=\s]+=.*$/.test(o));
  if (bad) return { rule: null, error: t("hba.err.option", { option: bad }) };
  return { rule: { type, databases: list(f[1]), users: list(f[2]), address, method } };
}

/** Linhas que vão para o Patroni: sem brancas, cada uma aparada. */
export function hbaLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

/** Só as regras, normalizadas (para comparar o que foi pedido com o arquivo no nó). */
export function hbaRuleKey(lines: string[]): string[] {
  return lines.map((l) => hbaFields(l).join(" ")).filter((l) => l !== "");
}

/** Erros de sintaxe, por linha do texto editado. */
export function hbaErrors(text: string): HbaIssue[] {
  const out: HbaIssue[] = [];
  text.split(/\r?\n/).forEach((l, i) => {
    const { error } = parseHbaRule(l);
    if (error) out.push({ line: i + 1, text: error });
  });
  return out;
}

/**
 * Avisos sobre o conteúdo: sem regra de replicação (as réplicas não reconectam), nenhuma
 * regra de rede para o usuário desta conexão (o app perde o acesso) e `trust` aberto
 * para a rede toda.
 */
export function hbaWarnings(lines: string[], user: string): string[] {
  const rules = lines.map((l) => parseHbaRule(l).rule).filter((r): r is HbaRule => !!r);
  const out: string[] = [];
  if (rules.length === 0) return [t("hba.warn.empty")];
  const net = rules.filter((r) => r.type !== "local" && r.method !== "reject");
  if (!net.some((r) => r.databases.includes("replication"))) out.push(t("hba.warn.replication"));
  const u = user.toLowerCase();
  const forUser = net.some(
    (r) => r.databases.some((d) => d !== "replication") && r.users.some((x) => x === "all" || x.toLowerCase() === u || x.startsWith("+") || x.startsWith("@")),
  );
  if (user && !forUser) out.push(t("hba.warn.lockout", { user }));
  const open = rules.find((r) => r.type !== "local" && r.method === "trust" && ["0.0.0.0/0", "::/0", "all"].includes(r.address ?? ""));
  if (open) out.push(t("hba.warn.trust"));
  return out;
}

export type DiffLine = { op: "=" | "+" | "-"; text: string };

/** Diferença linha a linha (LCS) entre o pg_hba atual e o editado. */
export function hbaDiff(before: string[], after: string[]): DiffLine[] {
  const n = before.length;
  const m = after.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = before[i] === after[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && before[i] === after[j]) {
      out.push({ op: "=", text: before[i] });
      i++;
      j++;
    } else if (j < m && (i === n || lcs[i][j + 1] >= lcs[i + 1][j])) {
      out.push({ op: "+", text: after[j++] });
    } else {
      out.push({ op: "-", text: before[i++] });
    }
  }
  return out;
}

/**
 * Linhas do pg_hba.conf lido do nó, para começar a edição quando o Patroni ainda não
 * gerencia o pg_hba: tira comentários e linhas em branco (o cabeçalho do Patroni etc.).
 */
export function hbaFromFile(content: string): string[] {
  return hbaLines(content).filter((l) => !l.startsWith("#"));
}
