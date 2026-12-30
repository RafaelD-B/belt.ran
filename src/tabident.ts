// Identidade visual da aba: classe de ambiente (prod/staging) e cor da barra.
// Puro e testável; o TabBar consome. A cor de PROD é pintada por CSS (.tab.env-prod),
// que sobrepõe --tab-color — segurança acima de estética (prod vence a cor custom).

export type TabEnvClass = "" | "env-prod" | "env-staging";

/** Classe de ambiente da aba a partir do `environment` da conexão. */
export function tabEnvClass(environment?: string | null): TabEnvClass {
  if (environment === "production") return "env-prod";
  if (environment === "staging") return "env-staging";
  return "";
}

/**
 * Cor da barra da aba (`--tab-color`): cor por-aba, senão cor da CONEXÃO, senão o
 * accent do engine. (Para produção, o CSS `.tab.env-prod` sobrepõe isto.)
 */
export function tabColor(
  perTabColor: string | null | undefined,
  connColor: string | null | undefined,
  engineAccent: string | undefined,
): string | undefined {
  return perTabColor ?? connColor ?? engineAccent ?? undefined;
}
