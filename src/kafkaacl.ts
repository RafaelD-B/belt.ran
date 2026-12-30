// ACLs do Kafka no explorer — puro e testável.
//
// O backend fala o admin protocol (DescribeAcls/CreateAcls/DeleteAcls) e expõe
// a DSL `acls` · `grant …` · `revoke …`. Aqui só mapeamos as linhas do `acls`
// para exibição na árvore e geramos os comandos correspondentes.

export interface KafkaAcl {
  principal: string;
  host: string;
  resourceType: string; // TOPIC · GROUP · CLUSTER · TRANSACTIONAL_ID · …
  resourceName: string;
  pattern: string; // LITERAL · PREFIXED · …
  operation: string; // READ · WRITE · ALL · …
  permission: string; // ALLOW · DENY
}

/** Colunas do comando `acls`: principal, host, tipo, recurso, padrão, operação, permissão. */
export function parseAclRows(rows: (string | null)[][]): KafkaAcl[] {
  return rows.map((r) => ({
    principal: String(r[0] ?? ""),
    host: String(r[1] ?? "*"),
    resourceType: String(r[2] ?? ""),
    resourceName: String(r[3] ?? ""),
    pattern: String(r[4] ?? "LITERAL"),
    operation: String(r[5] ?? ""),
    permission: String(r[6] ?? "ALLOW"),
  }));
}

/** Rótulo curto do recurso (topic:pedidos, group:*, cluster). */
export function resourceLabel(a: KafkaAcl): string {
  const t = a.resourceType.toLowerCase();
  if (t === "cluster") return "cluster";
  const star = a.pattern.toUpperCase() === "PREFIXED" ? "*" : "";
  return `${t}:${a.resourceName}${star}`;
}

/** Linha principal exibida na árvore. */
export function aclLabel(a: KafkaAcl): string {
  return `${a.principal} · ${a.operation} · ${resourceLabel(a)}`;
}

/** Detalhe esmaecido (permissão + host quando não é o padrão). */
export function aclDetail(a: KafkaAcl): string {
  const parts = [a.permission];
  if (a.host && a.host !== "*") parts.push(`@${a.host}`);
  return parts.join(" ");
}

/** Comando `revoke …` que remove EXATAMENTE esta ACL (filtro completo). */
export function revokeCommand(a: KafkaAcl): string {
  return `revoke ${a.principal} ${a.operation} on ${a.resourceType} ${a.resourceName} ${a.permission} host ${a.host} pattern ${a.pattern}`.trim();
}

/** Template de criação de ACL (aberto numa aba para editar e executar). */
export const GRANT_TEMPLATE = `# New ACL (Kafka) — edit and run it (Run).
# grant <principal> <operation> on <topic|group|cluster|txid> <name> [allow|deny] [host <h>] [pattern literal|prefixed]
grant User:app read on topic orders

# Examples:
# grant User:app write on topic orders
# grant User:app read on group my-consumer
# grant User:admin all on cluster
# revoke User:app read on topic orders
`;
