export type DriverKind =
  | "postgres"
  | "mysql"
  | "sqlite"
  | "sqlserver"
  | "clickhouse"
  | "doris"
  | "mongodb"
  | "kafka"
  | "mcp"
  | "redis"
  | "dynamodb";

export type TlsMode = "disable" | "require" | "verifyfull";

export interface SshConfig {
  host: string;
  port: number;
  user: string;
}

export interface ConnectionProfile {
  id: string;
  name: string;
  driver: DriverKind;
  host: string;
  port: number;
  user: string;
  /** Em repouso a senha vive no Keychain; este campo só é preenchido em memória. */
  password: string;
  database?: string;
  /** Pasta para organizar a lista de conexões (só na UI). */
  folder?: string;
  /** Ambiente: colore a conexão e ativa a guarda extra em produção. */
  environment?: "dev" | "staging" | "production";
  /** Somente leitura: bloqueia qualquer escrita (INSERT/UPDATE/DELETE/DDL). */
  readOnly?: boolean;
  /** @deprecated Legado: migrado para Gates (`gatesmigrate.ts`) e removido do perfil.
   *  Visível para agentes de IA pelo servidor MCP (`beltran mcp`). Padrão: desligado. */
  agentAccess?: boolean;
  /** Tempo limite (s) de cada query do agente nesta conexão. Ausente = padrão (60 s). */
  agentTimeoutSecs?: number;
  /** Escritas do agente: "allow" (padrão fora de produção), "approve" (pede
   *  aprovação no app) ou "block" (padrão em produção). Somente-leitura sempre
   *  bloqueia; produção nunca vira "allow". */
  agentWrites?: "allow" | "approve" | "block";
  /** Mascarar para o agente as colunas com nome sensível (email, cpf…).
   *  Ausente = ligado. O app continua mostrando tudo. */
  agentMaskAuto?: boolean;
  /** Colunas mascaradas para o agente além das automáticas (nomes exatos). */
  agentMaskColumns?: string[];
  /** O agente não manda SQL livre: só executa runbooks do time (cadernos e
   *  consultas da biblioteca com a tag `agent`) via `run_doc`. */
  agentRunbookOnly?: boolean;
  /** Texto para o agente escolher a conexão certa (o que é, quando usar). */
  agentDescription?: string;
  /** Cor de identificação (explorer + statusbar) — ex.: prod = vermelho. */
  color?: string | null;
  tls: TlsMode;
  /** Túnel SSH via chaves/agente do sistema (sem senha interativa). */
  ssh?: SshConfig | null;
  /** Atributos específicos do driver (ex.: Kafka saslMechanism/security, Mongo authSource). */
  options?: Record<string, string>;
}

export interface ColumnInfo {
  name: string;
  type_name: string;
}

export interface ResultSet {
  columns: ColumnInfo[];
  rows: (string | null)[][];
  truncated: boolean;
  affected_rows: number | null;
}

export interface StreamPage {
  columns: ColumnInfo[];
  rows: (string | null)[][];
  done: boolean;
}

export interface QueryOutcome {
  result_sets: ResultSet[];
  elapsed_ms: number;
  messages: string[];
  reconnected: boolean;
}

/** Célula de um notebook: texto (markdown) ou SQL com seu último resultado. */
/** Config do bloco de gráfico: índices de coluna do rótulo/valor + tipo. */
export interface ChartConfig {
  label: number;
  value: number;
  type: "bar" | "line" | "pie";
}

export interface NotebookCell {
  id: string;
  kind: "md" | "sql" | "chart";
  text: string;
  chart?: ChartConfig;
  outcome?: QueryOutcome | null;
  error?: string | null;
  executing?: boolean;
  /** Notebook híbrido: conexão PRÓPRIA da célula. Ausente = herda a do caderno. */
  profileId?: string;
  /** Conexão do bloco pelo nome (arquivo da biblioteca) sem perfil local de
   *  mesmo nome: a célula não roda até o usuário escolher uma conexão. */
  connName?: string;
}

export interface QueryTab {
  id: string;
  kind: "query" | "monitor" | "notebook" | "diff" | "agents";
  title: string;
  profileId: string;
  sessionId: string | null;
  /** Abrindo a conexão agora (transiente, não persistido): âncora do cronômetro
   *  «Conectando…» e do Cancelar. */
  connecting?: { since: number; name: string } | null;
  sql: string;
  /** O SQL que de fato rodou na última execução (seleção, comando sob o cursor ou script):
   *  é dele que sai a tabela do modo edição. Transiente. */
  ranSql?: string;
  executing: boolean;
  /** Epoch (ms) do início da execução atual — âncora do cronômetro "executando…",
   *  para o tempo NÃO resetar ao trocar de aba e voltar. */
  startedAt?: number;
  outcome: QueryOutcome | null;
  error: string | null;
  activeResultSet: number;
  maxRows: number;
  /** Contador de execuções — força remontagem do grid (limpa edições pendentes). */
  runSeq: number;
  /** Tabela de origem + PK quando a aba veio de "abrir tabela" — habilita edição. */
  source: {
    namespace: string;
    table: string;
    pk: string[];
    /** coluna → {tabela, coluna} referenciada, para navegação por FK. */
    fks?: Record<string, { refTable: string; refColumn: string }>;
    /** Edição ligada num SELECT de uma query manual: o comando exato e o resultado a que pertence
     *  (o recarregamento roda SÓ ele, não o texto inteiro da aba). Ausente = aba aberta pelo explorer. */
    sql?: string;
    resultSet?: number;
    /** Por coluna do RESULTADO: o nome dela na tabela-alvo, ou `null` = só leitura (veio de outra
     *  tabela do JOIN, ou é expressão). Ausente = o resultado inteiro é da tabela (mapa por nome). */
    columns?: (string | null)[];
    /** SELECT com mais de uma tabela: só UPDATE (sem INSERT/DELETE, que seriam ambíguos). */
    joined?: boolean;
  } | null;
  /** Plano de execução exibido no lugar do grid. */
  plan: { mode: "estimated" | "analyze"; raw: string } | null;
  /** Aba de resultado ativa no rodapé. Padrão: Resultados. */
  resultView?: "results" | "plan" | "stats" | "messages";
  /** Modo de visão da grade de resultados. Padrão: table. */
  gridView?: "table" | "tree" | "text" | "transpose";
  /** Resultado em streaming: o grid carrega mais páginas ao rolar. */
  stream: { id: string; done: boolean } | null;
  /** Cor de destaque da aba (dot + indicador), escolhida pelo usuário. */
  color: string | null;
  /** Grupo de abas. */
  groupId: string | null;
  /** Aba fixada: fica à esquerda e não fecha em "fechar outras". */
  pinned?: boolean;
  /** Autocommit: cada execução confirma sozinha (padrão). Desligado = transação manual. */
  autocommit: boolean;
  /** Há uma transação aberta na sessão desta aba (autocommit desligado). */
  txnActive: boolean;
  /** Banco-alvo (PG sem banco fixo): a sessão da aba conecta neste banco. */
  database?: string;
  /** Banco que a sessão ATUAL realmente usa (perguntado ao servidor ao conectar; transiente). */
  currentDb?: string;
  /** Aba «Atividade dos agentes»: conexão pré-filtrada (vazio = todas). */
  agentConnectionId?: string;
  /** Células do notebook (só quando kind === "notebook"). */
  cells?: NotebookCell[];
  /** Notebook híbrido: sessões vivas por conexão usada pelas células (transiente,
   *  não persistido). A conexão do caderno continua em `sessionId`. */
  cellSessions?: Record<string, string>;
  /** Doc salvo vinculado a este notebook (biblioteca): id/nome/emoji. */
  docId?: string;
  /** Biblioteca em pasta: assinatura (cellsSignature) dos blocos como estavam
   *  no disco quando a aba abriu/salvou — base para detectar mudança por fora. */
  docBase?: string;
  /** O arquivo do caderno foi apagado da pasta: a aba vira rascunho. */
  docRemoved?: boolean;
  /** O arquivo tem marcadores de conflito do Git: o app não grava nele. */
  docConflict?: boolean;
  docName?: string;
  docEmoji?: string;
  /** Valores dos parâmetros (:nome) do caderno — relatório reproduzível. */
  docParams?: Record<string, string>;
}

export interface TabGroup {
  id: string;
  name: string;
  color: string;
}
