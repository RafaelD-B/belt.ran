// Catálogo de servidores MCP: busca no registro oficial
// (registry.modelcontextprotocol.io, via comando Rust p/ evitar CORS) e traduz
// um servidor escolhido num rascunho de conexão do belt.ran (stdio ou http).

import { invoke } from "@tauri-apps/api/core";
import type { ConnectionProfile } from "./types";

export interface RegistryServer {
  /** Nome canônico (ex.: "io.github.org/servidor"). */
  name: string;
  title: string;
  description: string;
  version: string;
  transport: "stdio" | "http";
  /** Resumo do que será executado/conectado (para exibir). */
  target: string;
  /** Variáveis de ambiente obrigatórias (stdio) — o usuário precisa preencher. */
  requiredEnv: string[];
  repository?: string;
  /** Opções já traduzidas para o ConnectionModal (mode/command/args/url/env…). */
  options: Record<string, string>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

function argValues(arr: Json): string[] {
  if (!Array.isArray(arr)) return [];
  return arr.map((a) => (a?.value ?? a?.name ?? "") as string).filter(Boolean);
}

/** Traduz um `package` (stdio) em command + args conforme o runtime. */
function stdioFromPackage(pkg: Json): { command: string; args: string[] } | null {
  const id: string = pkg.identifier ?? "";
  if (!id) return null;
  const ver: string = pkg.version ?? "";
  const runtime: string = pkg.runtimeHint ?? pkg.registryType ?? "";
  const runArgs = argValues(pkg.runtimeArguments);
  const pkgArgs = argValues(pkg.packageArguments);

  if (runtime === "npx" || pkg.registryType === "npm") {
    const args = [...runArgs];
    if (!args.includes("-y")) args.unshift("-y");
    args.push(ver ? `${id}@${ver}` : id);
    args.push(...pkgArgs);
    return { command: "npx", args };
  }
  if (runtime === "uvx" || pkg.registryType === "pypi") {
    return { command: "uvx", args: [...runArgs, id, ...pkgArgs] };
  }
  if (runtime === "docker" || pkg.registryType === "oci") {
    return { command: "docker", args: ["run", "-i", "--rm", ...runArgs, id, ...pkgArgs] };
  }
  // Runtime desconhecido: melhor esforço.
  return { command: runtime || id, args: [...runArgs, ...pkgArgs] };
}

function envLines(pkg: Json): { text: string; required: string[] } {
  const vars = Array.isArray(pkg.environmentVariables) ? pkg.environmentVariables : [];
  const required: string[] = [];
  const lines = vars.map((v: Json) => {
    if (v.isRequired) required.push(v.name);
    return `${v.name}=${v.default ?? ""}`;
  });
  return { text: lines.join("\n"), required };
}

/** Converte um item cru do registro num RegistryServer (ou null se não dá p/ usar). */
function fromRaw(raw: Json): RegistryServer | null {
  const s = raw?.server ?? raw;
  if (!s?.name) return null;
  const base = {
    name: s.name as string,
    title: (s.title ?? s.name) as string,
    description: (s.description ?? "") as string,
    version: (s.version ?? "") as string,
    repository: s.repository?.url as string | undefined,
  };

  // Preferência: http (remoto) é mais simples de conectar; senão stdio (pacote).
  const remote = Array.isArray(s.remotes) ? s.remotes[0] : undefined;
  if (remote?.url) {
    return {
      ...base,
      transport: "http",
      target: remote.url,
      requiredEnv: [],
      options: { mode: "http", url: remote.url },
    };
  }
  const pkg = Array.isArray(s.packages) ? s.packages[0] : undefined;
  if (pkg) {
    const stdio = stdioFromPackage(pkg);
    if (stdio) {
      const env = envLines(pkg);
      return {
        ...base,
        transport: "stdio",
        target: `${stdio.command} ${stdio.args.join(" ")}`,
        requiredEnv: env.required,
        options: {
          mode: "stdio",
          command: stdio.command,
          args: stdio.args.join("\n"),
          ...(env.text ? { env: env.text } : {}),
        },
      };
    }
  }
  return null;
}

/** Busca servidores no registro. Query vazia lista os mais recentes. */
export async function searchMcpRegistry(query: string): Promise<RegistryServer[]> {
  const raw = await invoke<Json[]>("mcp_registry_search", { query: query || null });
  const list = Array.isArray(raw) ? raw : [];
  const out: RegistryServer[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const srv = fromRaw(item);
    if (!srv || seen.has(srv.name)) continue; // dedup por nome (versões repetem)
    seen.add(srv.name);
    out.push(srv);
  }
  return out;
}

/** Rascunho de conexão a partir de um servidor do catálogo (id novo → é nova). */
export function draftFromRegistry(server: RegistryServer): ConnectionProfile {
  // Nome curto e legível a partir do id canônico.
  const short = server.title || server.name.split("/").pop() || server.name;
  return {
    id: crypto.randomUUID(),
    name: short,
    driver: "mcp",
    host: "",
    port: 0,
    user: "",
    password: "",
    database: "",
    environment: "dev",
    tls: "disable",
    options: server.options,
  };
}
