// Ações guiadas do modo DBA (licenciado): switchover/failover e pausa do failover
// automático. Aqui só se MONTA o plano — os passos exatos, em que nó cada um roda e o
// que precisa ser confirmado. Quem executa é o HaActionDialog, depois da confirmação
// dupla (o usuário digita o nome do nó/cluster).
//
// Nada aqui roda sozinho: toda ação nasce de um clique na aba Topologia.

import type { Topo, HaNode, AgGroup } from "./topoload";
import { formatLagBytes, type SlotRow } from "./topology";
import { t } from "./i18n";

/** Onde o passo roda: a conexão desta aba, a conexão do outro nó (escolhida na hora) ou a API do Patroni. */
export type HaTarget = "here" | "other" | "patroni";

export interface HaStep {
  target: HaTarget;
  label: string;
  sql?: string;
  patroni?: {
    action: "switchover" | "pause" | "resume" | "sync_on" | "sync_off" | "reinitialize";
    leader?: string;
    candidate?: string;
    /** Roda na API deste membro (achada na hora), não na configurada na conexão. */
    member?: { name: string; apiUrl: string | null };
    /** Depois de aceito, espera o membro voltar como réplica (até `ms`). */
    waitMs?: number;
  };
  /** Verificação: o 1º valor do resultado precisa ser igual a isto (sem diferenciar maiúsculas). */
  expect?: { value: string; error: string };
  /** Erro passageiro: enquanto a mensagem contiver `match`, tenta de novo (a cada 2 s) até `ms`, mostrando `message`. */
  retry?: { match: string; ms: number; message: string };
  /** Fase do progresso (sem isto, sai da posição: conferências antes / mudança / conferências depois). */
  phase?: HaPhase;
}

/** As três fases que o diálogo mostra: conferir, mudar (virar) e confirmar (retomar). */
export type HaPhase = "check" | "apply" | "verify";

/** Tom do selo de estado na virada (primário em destaque, fora em vermelho). */
export type HaChangeTone = "primary" | "replica" | "off" | "plain";

/** O que muda num nó (ou objeto) com a ação: o diálogo mostra antes → depois. */
export interface HaChange {
  node: string;
  from: string;
  to: string;
  fromTone?: HaChangeTone;
  toTone?: HaChangeTone;
}

export interface HaPlan {
  id: string;
  title: string;
  /** Rótulo curto do botão na linha do nó (o título completo fica no diálogo). */
  short: string;
  /** O que acontece, em uma ou duas frases. */
  summary: string;
  /** Texto que o usuário precisa digitar para liberar a execução. */
  confirmWord: string;
  steps: HaStep[];
  warnings: string[];
  /** A ação precisa de uma 2ª conexão: qual nó ela tem que ser. */
  other?: {
    label: string;
    driver: "sqlserver";
    probe: { sql: string; value: string };
    /** Nomes de réplica que podem ser o outro nó (o alvo; ou, do secundário, as demais) — viram o endereço sugerido. */
    nodes: string[];
  };
  /** Se parar no meio: como voltar ao estado anterior. */
  recovery?: string;
  /** Destrutiva (apaga dados ou o que não volta): fica no menu, nunca como botão principal. */
  danger?: boolean;
  /** A virada, nó a nó (o que o diálogo desenha no lugar dos comandos). */
  changes?: HaChange[];
  /** Nome da fase do meio: «Virar» numa troca de primário, «Aplicar» no resto. */
  applyLabel?: string;
}

/** Fase de cada passo: a explícita ou, sem ela, pela posição em volta dos passos que mudam algo. */
export function stepPhases(steps: HaStep[]): HaPhase[] {
  // Passos com fase explícita não contam para achar onde a mudança começa e termina.
  const mutates = steps.map((s) => !s.expect && !s.phase);
  const first = mutates.indexOf(true);
  const last = mutates.lastIndexOf(true);
  return steps.map((s, i) => s.phase ?? (first < 0 || i < first ? "check" : i > last ? "verify" : "apply"));
}

const role = (k: "primary" | "replica" | "leader" | "primaryF" | "secondaryF" | "secondary") => t(`topo.map.role.${k}`);

/** Troca de quem escreve: o atual desce, o alvo sobe. */
function flipChanges(current: string | null | undefined, target: string, up: string, down: string): HaChange[] {
  return [
    ...(current ? [{ node: current, from: up, to: down, fromTone: "primary" as const, toTone: "replica" as const }] : []),
    { node: target, from: down, to: up, fromTone: "replica", toTone: "primary" },
  ];
}

/** Identificador entre colchetes (T-SQL). */
export const sqlIdent = (s: string) => `[${s.replace(/]/g, "]]")}]`;
/** Literal Unicode (T-SQL). */
export const sqlStr = (s: string) => `N'${s.replace(/'/g, "''")}'`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Group Replication / InnoDB Cluster

/** Tornar um secundário ONLINE o primário (single-primary). Roda de qualquer membro. */
export function planGroupSetPrimary(topo: Topo, node: HaNode): HaPlan | null {
  if (topo.kind !== "group" || node.role !== "replica" || !node.healthy || !node.id || !UUID.test(node.id)) return null;
  return {
    id: `gr-primary:${node.name}`,
    title: t("ha.act.grPrimary.title", { node: node.name }),
    short: t("ha.act.grPrimary.short"),
    summary: t("ha.act.grPrimary.summary", { node: node.name }),
    confirmWord: node.name,
    steps: [{ target: "here", label: t("ha.act.grPrimary.step", { node: node.name }), sql: `SELECT group_replication_set_as_primary('${node.id}')` }],
    warnings: [t("ha.act.grPrimary.warn")],
    changes: flipChanges(topo.nodes.find((n) => n.role === "primary")?.name, node.name, role("primary"), role("secondary")),
    applyLabel: t("ha.phase.flip"),
  };
}

/** Religar ao grupo dá tempo de recuperar (catch-up pelo binlog ou clone). */
export const REJOIN_WAIT_MS = 10 * 60_000;

/**
 * Religar este nó ao grupo quando ele saiu (OFFLINE) ou caiu em ERROR. Só no próprio nó:
 * os outros membros não enxergam quem saiu. STOP antes do START tira o estado ERROR.
 */
export function planGroupRejoin(topo: Topo, node: HaNode): HaPlan | null {
  const state = node.state.toUpperCase();
  if (topo.kind !== "group" || !node.local || (state !== "OFFLINE" && state !== "ERROR")) return null;
  const notOnline = t("ha.act.rejoin.notOnline", { node: node.name });
  return {
    id: `gr-rejoin:${node.name}`,
    title: t("ha.act.rejoin.title", { node: node.name }),
    short: t("ha.act.rejoin.short"),
    summary: t("ha.act.rejoin.summary", { node: node.name }),
    confirmWord: node.name,
    steps: [
      { target: "here", label: t("ha.act.rejoin.stop"), sql: "STOP GROUP_REPLICATION" },
      { target: "here", label: t("ha.act.rejoin.start"), sql: "START GROUP_REPLICATION" },
      {
        target: "here",
        label: t("ha.act.rejoin.check", { node: node.name }),
        sql: "SELECT MEMBER_STATE FROM performance_schema.replication_group_members WHERE MEMBER_ID = @@server_uuid",
        expect: { value: "ONLINE", error: notOnline },
        // RECOVERING enquanto alcança o grupo.
        retry: { match: notOnline, ms: REJOIN_WAIT_MS, message: t("ha.act.rejoin.waiting") },
      },
    ],
    warnings: [t("ha.act.rejoin.warnErrant"), t("ha.act.rejoin.warnClone")],
    changes: [{ node: node.name, from: state, to: "ONLINE", fromTone: "off", toTone: "replica" }],
  };
}

// ---------------------------------------------------------------------------
// Patroni

export function planPatroniSwitchover(topo: Topo, node: HaNode): HaPlan | null {
  const p = topo.patroni;
  if (topo.kind !== "patroni" || !p?.leader || node.role !== "replica" || !node.healthy || node.name === p.leader) return null;
  // Com synchronous_mode o Patroni só aceita switchover para a réplica síncrona (412 nas outras).
  if (topo.nodes.some((n) => n.sync) && !node.sync) return null;
  return {
    id: `patroni-switchover:${node.name}`,
    title: t("ha.act.switchover.title", { node: node.name }),
    short: "Switchover",
    summary: t("ha.act.switchover.summary", { from: p.leader, to: node.name }),
    confirmWord: node.name,
    steps: [
      {
        target: "patroni",
        label: t("ha.act.switchover.step", { from: p.leader, to: node.name }),
        patroni: { action: "switchover", leader: p.leader, candidate: node.name },
      },
    ],
    warnings: [t("ha.act.switchover.warn")],
    changes: flipChanges(p.leader, node.name, role("leader"), role("replica")),
    applyLabel: t("ha.phase.flip"),
  };
}

/** Reinitialize demora o tempo de copiar o banco inteiro do líder. */
export const REINIT_WAIT_MS = 30 * 60_000;

/**
 * Refazer uma réplica do Patroni do zero: o Patroni apaga o data dir do membro e copia de
 * novo do líder (pg_basebackup). Para réplica parada, com timeline divergente ou atrasada
 * além do WAL disponível. Vai para a API do próprio membro; o líder recusa.
 */
export function planPatroniReinit(topo: Topo, node: HaNode): HaPlan | null {
  const p = topo.patroni;
  if (topo.kind !== "patroni" || !p || node.name === p.leader || node.role === "primary") return null;
  const warnings = [t("ha.act.reinit.warnWipe", { node: node.name }), t("ha.act.reinit.warnLoad")];
  // Com synchronous_mode, refazer a única réplica síncrona deixa o commit esperando até outra assumir.
  if (node.sync && p.syncMode && topo.nodes.filter((n) => n.role === "replica" && n.healthy && n.name !== node.name).length === 0) {
    warnings.unshift(t("ha.act.reinit.warnSync", { node: node.name }));
  }
  return {
    id: `patroni-reinit:${node.name}`,
    title: t("ha.act.reinit.title", { node: node.name }),
    short: t("ha.act.reinit.short"),
    summary: t("ha.act.reinit.summary", { node: node.name, leader: p.leader ?? "?" }),
    confirmWord: node.name,
    steps: [
      {
        target: "patroni",
        label: t("ha.act.reinit.step", { node: node.name }),
        patroni: { action: "reinitialize", member: { name: node.name, apiUrl: node.apiUrl ?? null }, waitMs: REINIT_WAIT_MS },
      },
    ],
    warnings,
    danger: true,
    changes: [{ node: node.name, from: node.healthy ? role("replica") : node.state, to: t("ha.change.rebuilt"), fromTone: node.healthy ? "replica" : "off", toTone: "replica" }],
  };
}

export function planPatroniPause(topo: Topo): HaPlan | null {
  const p = topo.patroni;
  if (topo.kind !== "patroni" || !p) return null;
  const scope = p.scope ?? "patroni";
  const resume = p.paused;
  return {
    id: resume ? "patroni-resume" : "patroni-pause",
    title: t(resume ? "ha.act.resume.title" : "ha.act.pause.title"),
    short: t(resume ? "ha.act.resume.title" : "ha.act.pause.title"),
    summary: t(resume ? "ha.act.resume.summary" : "ha.act.pause.summary"),
    confirmWord: scope,
    steps: [{ target: "patroni", label: t(resume ? "ha.act.resume.title" : "ha.act.pause.title"), patroni: { action: resume ? "resume" : "pause" } }],
    warnings: resume ? [] : [t("ha.act.pause.warn")],
    changes: [
      {
        node: t("topo.map.chip.autoFailover"),
        from: t(resume ? "topo.map.paused" : "topo.map.active"),
        to: t(resume ? "topo.map.active" : "topo.map.paused"),
        fromTone: resume ? "off" : "plain",
        toTone: resume ? "plain" : "off",
      },
    ],
  };
}

/** Liga/desliga o `synchronous_mode` do Patroni (configuração dinâmica, vale para o cluster). */
export function planPatroniSync(topo: Topo): HaPlan | null {
  const p = topo.patroni;
  if (topo.kind !== "patroni" || !p || p.syncMode == null) return null;
  const scope = p.scope ?? "patroni";
  const on = !p.syncMode;
  const key = on ? "ha.act.syncOn" : "ha.act.syncOff";
  return {
    id: on ? "patroni-sync-on" : "patroni-sync-off",
    title: t(`${key}.title`),
    short: t(`${key}.title`),
    summary: t(`${key}.summary`),
    confirmWord: scope,
    steps: [{ target: "patroni", label: t(`${key}.title`), patroni: { action: on ? "sync_on" : "sync_off" } }],
    warnings: [t(`${key}.warn`)],
    changes: [{ node: t("topo.map.chip.syncMode"), from: t(on ? "topo.map.off" : "topo.map.on"), to: t(on ? "topo.map.on" : "topo.map.off") }],
  };
}

// ---------------------------------------------------------------------------
// SQL Server Always On

const localRoleSql = (g: string) =>
  `SELECT ars.role_desc FROM sys.dm_hadr_availability_replica_states ars
   JOIN sys.availability_groups ag ON ag.group_id = ars.group_id
   WHERE ars.is_local = 1 AND ag.name = ${sqlStr(g)}`;

const localReplicaSql = (g: string) =>
  `SELECT ar.replica_server_name FROM sys.availability_replicas ar
   JOIN sys.availability_groups ag ON ag.group_id = ar.group_id
   JOIN sys.dm_hadr_availability_replica_states ars ON ars.replica_id = ar.replica_id
   WHERE ars.is_local = 1 AND ag.name = ${sqlStr(g)}`;

// Bancos que ainda não estão SYNCHRONIZED neste nó (0 = pode virar primário sem perda).
// 'ok' ou o 1º banco fora de SYNCHRONIZED com o estado (e o motivo, se suspenso), para a mensagem.
const syncedSql = (g: string) =>
  `SELECT ISNULL((SELECT TOP 1 DB_NAME(drs.database_id) + ': ' + drs.synchronization_state_desc
                   + CASE WHEN drs.is_suspended = 1 THEN ' (' + ISNULL(drs.suspend_reason_desc, 'SUSPENDED') + ')' ELSE '' END
     FROM sys.dm_hadr_database_replica_states drs
     JOIN sys.availability_groups ag ON ag.group_id = drs.group_id
     WHERE drs.is_local = 1 AND ag.name = ${sqlStr(g)} AND drs.synchronization_state_desc <> 'SYNCHRONIZED'), 'ok')`;

// No antigo primário: retoma cada banco do grupo que estiver suspenso e responde como
// `syncedSql` ('ok' quando todos estão SYNCHRONIZED). Rodado de novo a cada tentativa.
const resumeOldSql = (g: string, dbs: string[]) =>
  [
    ...dbs.map(
      (db) => `IF EXISTS (SELECT 1 FROM sys.dm_hadr_database_replica_states
           WHERE is_local = 1 AND is_suspended = 1 AND database_id = DB_ID(${sqlStr(db)}))
  ALTER DATABASE ${sqlIdent(db)} SET HADR RESUME;`,
    ),
    syncedSql(g),
  ].join("\n");

/**
 * Failover planejado (sem perda de dados) para `targetName`, uma réplica SECUNDÁRIA síncrona.
 * - WSFC: `ALTER AVAILABILITY GROUP … FAILOVER` no alvo.
 * - CLUSTER_TYPE = NONE (sem cluster de SO): rebaixa o primário, força o alvo (já checado
 *   SYNCHRONIZED, então sem perda) e retoma a movimentação de dados no antigo primário.
 * - EXTERNAL (Pacemaker): o failover é do Pacemaker — sem ação aqui.
 * `here` é o papel desta conexão: o alvo (promover este nó) ou o primário.
 */
export function planAgFailover(group: AgGroup, targetName: string, here: "target" | "primary"): HaPlan | null {
  const target = group.replicas.find((r) => r.replica === targetName);
  if (!target) return null;
  const type = group.clusterType || "WSFC";
  if (type === "EXTERNAL") return null;
  if ((target.modo ?? "").toUpperCase() !== "SYNCHRONOUS_COMMIT") return null;
  const g = group.name;
  const ag = sqlIdent(g);
  const onTarget = here === "target" ? "here" : "other";
  const onPrimary = here === "primary" ? "here" : "other";
  const otherLabel = here === "target" ? t("ha.act.ag.otherPrimary", { group: g }) : t("ha.act.ag.otherTarget", { node: targetName });
  // Como reconhecer a conexão do outro nó entre as salvas: o primário do grupo ou o próprio alvo.
  const probe = here === "target" ? { sql: localRoleSql(g), value: "PRIMARY" } : { sql: localReplicaSql(g), value: targetName };
  const nodes =
    here === "target"
      ? group.replicas.map((r) => r.replica).filter((r): r is string => !!r && r !== targetName)
      : [targetName];

  const checks: HaStep[] = [
    {
      target: onTarget,
      label: t("ha.act.ag.checkTarget", { node: targetName }),
      sql: localReplicaSql(g),
      expect: { value: targetName, error: t("ha.act.ag.wrongTarget", { node: targetName }) },
    },
    {
      target: onTarget,
      label: t("ha.act.ag.checkSync", { node: targetName }),
      sql: syncedSql(g),
      expect: { value: "ok", error: t("ha.act.ag.notSynced", { node: targetName }) },
      // Logo depois de um failover o antigo primário passa alguns segundos em NOT SYNCHRONIZING
      // até alcançar o novo: espera em vez de recusar o failback na hora.
      retry: { match: t("ha.act.ag.notSynced", { node: targetName }), ms: 60_000, message: t("ha.act.ag.waitSync", { node: targetName }) },
    },
  ];
  // Banco suspenso não sincroniza nunca: retoma a movimentação no alvo antes (sem efeito se já está ativa).
  if (group.databases.length > 0) {
    checks.splice(1, 0, {
      target: onTarget,
      label: t("ha.act.ag.resumeTarget", { node: targetName }),
      sql: group.databases.map((db) => `ALTER DATABASE ${sqlIdent(db)} SET HADR RESUME`).join(";\n"),
      phase: "check",
    });
  }
  const primaryName = group.replicas.find((r) => (r.papel ?? "").toUpperCase() === "PRIMARY")?.replica;
  const changes = flipChanges(primaryName, targetName, role("primaryF"), role("secondaryF"));

  if (type === "WSFC") {
    return {
      id: `ag-failover:${g}:${targetName}`,
      title: t("ha.act.ag.title", { node: targetName }),
      short: here === "target" ? t("ha.act.ag.shortHere") : "Failover",
      summary: t("ha.act.ag.summaryWsfc", { group: g, node: targetName }),
      confirmWord: targetName,
      steps: [...checks, { target: onTarget, label: t("ha.act.ag.failover", { node: targetName }), sql: `ALTER AVAILABILITY GROUP ${ag} FAILOVER` }],
      warnings: [t("ha.act.ag.warnConnections")],
      other: onTarget === "other" ? { label: otherLabel, driver: "sqlserver", probe, nodes } : undefined,
      changes,
      applyLabel: t("ha.phase.flip"),
    };
  }

  // CLUSTER_TYPE = NONE — sequência da documentação da Microsoft para AG sem cluster:
  // exige 1 secundário sincronizado para commit, tira o primário do ar, força o alvo
  // (já conferido SYNCHRONIZED: sem perda), rebaixa o antigo e retoma os bancos nele.
  const raise = group.requiredSync < 1;
  return {
    id: `ag-failover:${g}:${targetName}`,
    title: t("ha.act.ag.title", { node: targetName }),
    short: here === "target" ? t("ha.act.ag.shortHere") : "Failover",
    summary: t("ha.act.ag.summaryNone", { group: g, node: targetName }),
    confirmWord: targetName,
    steps: [
      { target: onPrimary, label: t("ha.act.ag.checkPrimary"), sql: localRoleSql(g), expect: { value: "PRIMARY", error: t("ha.act.ag.notPrimary") } },
      ...checks,
      ...(raise
        ? [{ target: onPrimary, label: t("ha.act.ag.requireSync"), sql: `ALTER AVAILABILITY GROUP ${ag} SET (REQUIRED_SYNCHRONIZED_SECONDARIES_TO_COMMIT = 1)` } as HaStep]
        : []),
      { target: onPrimary, label: t("ha.act.ag.offline"), sql: `ALTER AVAILABILITY GROUP ${ag} OFFLINE` },
      { target: onTarget, label: t("ha.act.ag.promote", { node: targetName }), sql: `ALTER AVAILABILITY GROUP ${ag} FORCE_FAILOVER_ALLOW_DATA_LOSS` },
      // Logo depois da promoção o antigo primário ainda recusa o rebaixamento (Msg 41104) por
      // alguns segundos; reproduzido no Docker: na mesma sessão falha na hora e passa ~5 s depois.
      {
        target: onPrimary,
        label: t("ha.act.ag.demote"),
        sql: `ALTER AVAILABILITY GROUP ${ag} SET (ROLE = SECONDARY)`,
        retry: { match: "41104", ms: 60_000, message: t("ha.act.retrying") },
      },
      // Logo depois da promoção o novo primário suspende o antigo (SUSPEND_FROM_PARTNER), às vezes
      // depois do nosso RESUME — reproduzido no Docker 1 vez em 6. Então retoma o que estiver
      // suspenso e confere SYNCHRONIZED, repetindo até sincronizar; só então devolve o commit.
      ...(group.databases.length > 0
        ? [
            {
              target: onPrimary,
              label: t("ha.act.ag.resumeOld"),
              sql: resumeOldSql(g, group.databases),
              expect: { value: "ok", error: t("ha.act.ag.oldNotSynced") },
              retry: { match: t("ha.act.ag.oldNotSynced"), ms: 120_000, message: t("ha.act.ag.waitOld") },
              phase: "verify",
            } as HaStep,
          ]
        : []),
      ...(raise
        ? [
            {
              target: onTarget,
              label: t("ha.act.ag.restoreSync"),
              sql: `ALTER AVAILABILITY GROUP ${ag} SET (REQUIRED_SYNCHRONIZED_SECONDARIES_TO_COMMIT = ${group.requiredSync})`,
              phase: "verify",
            } as HaStep,
          ]
        : []),
    ],
    warnings: [t("ha.act.ag.warnNone"), t("ha.act.ag.warnConnections")],
    other: { label: otherLabel, driver: "sqlserver", probe, nodes },
    recovery: t("ha.act.ag.recovery", { group: g }),
    changes,
    applyLabel: t("ha.phase.flip"),
  };
}

/**
 * Troca o modo de disponibilidade de uma réplica (síncrono ↔ assíncrono). Roda no primário:
 * nesta conexão, se ela é o primário, ou na conexão do primário (pedida na hora).
 */
export function planAgMode(group: AgGroup, replicaName: string, hereIsPrimary: boolean): HaPlan | null {
  const r = group.replicas.find((x) => x.replica === replicaName);
  if (!r) return null;
  const mode = (r.modo ?? "").toUpperCase();
  if (mode !== "SYNCHRONOUS_COMMIT" && mode !== "ASYNCHRONOUS_COMMIT") return null;
  const primary = group.replicas.find((x) => (x.papel ?? "").toUpperCase() === "PRIMARY")?.replica;
  if (!hereIsPrimary && !primary) return null;
  const g = group.name;
  const ag = sqlIdent(g);
  const on = hereIsPrimary ? "here" : "other";
  const toAsync = mode === "SYNCHRONOUS_COMMIT";
  const modify = (opt: string) => `ALTER AVAILABILITY GROUP ${ag} MODIFY REPLICA ON ${sqlStr(replicaName)} WITH (${opt})`;
  const warnings: string[] = [];
  const steps: HaStep[] = [
    { target: on, label: t("ha.act.ag.checkPrimary"), sql: localRoleSql(g), expect: { value: "PRIMARY", error: t("ha.act.ag.notPrimary") } },
  ];
  if (toAsync) {
    // Réplica assíncrona não pode ter failover automático: o SQL Server recusa a troca antes.
    if ((r.failover ?? "").toUpperCase() === "AUTOMATIC") {
      steps.push({ target: on, label: t("ha.act.agMode.manual", { node: replicaName }), sql: modify("FAILOVER_MODE = MANUAL") });
      warnings.push(t("ha.act.agMode.warnManual", { node: replicaName }));
    }
    warnings.push(t("ha.act.agMode.warnAsync", { node: replicaName }));
    // Commit exige N secundários sincronizados: tirar um deles pode travar as escritas.
    const syncLeft = group.replicas.filter(
      (x) => x.replica !== replicaName && (x.papel ?? "").toUpperCase() === "SECONDARY" && (x.modo ?? "").toUpperCase() === "SYNCHRONOUS_COMMIT",
    ).length;
    if ((r.papel ?? "").toUpperCase() === "SECONDARY" && group.requiredSync > syncLeft) {
      warnings.unshift(t("ha.act.agMode.warnRequired", { n: group.requiredSync, group: g, node: replicaName }));
    }
  } else {
    warnings.push(t("ha.act.agMode.warnSync", { node: replicaName }));
  }
  steps.push({
    target: on,
    label: t(toAsync ? "ha.act.agMode.toAsync" : "ha.act.agMode.toSync", { node: replicaName }),
    sql: modify(`AVAILABILITY_MODE = ${toAsync ? "ASYNCHRONOUS_COMMIT" : "SYNCHRONOUS_COMMIT"}`),
  });
  return {
    id: `ag-mode:${g}:${replicaName}`,
    title: t(toAsync ? "ha.act.agMode.titleAsync" : "ha.act.agMode.titleSync", { node: replicaName }),
    short: t(toAsync ? "ha.act.agMode.shortAsync" : "ha.act.agMode.shortSync"),
    summary: t(toAsync ? "ha.act.agMode.summaryAsync" : "ha.act.agMode.summarySync", { node: replicaName, group: g }),
    confirmWord: replicaName,
    steps,
    warnings,
    other: hereIsPrimary
      ? undefined
      : { label: t("ha.act.ag.otherPrimary", { group: g }), driver: "sqlserver", probe: { sql: localRoleSql(g), value: "PRIMARY" }, nodes: [primary!] },
    changes: [
      { node: replicaName, from: t(toAsync ? "topo.map.modeSync" : "topo.map.modeAsync"), to: t(toAsync ? "topo.map.modeAsync" : "topo.map.modeSync") },
      ...(toAsync && (r.failover ?? "").toUpperCase() === "AUTOMATIC"
        ? [{ node: `${replicaName} · failover`, from: t("topo.map.failAuto"), to: t("topo.map.failManual") }]
        : []),
    ],
  };
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Slots de replicação (PostgreSQL)

const pgStr = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * Remover um slot inativo deste nó (libera o WAL que ele segura). Só slot inativo e, se
 * for lógico, do banco desta conexão (o PostgreSQL só remove slot lógico no próprio banco).
 */
export function planDropSlot(slot: SlotRow, topo: Topo): HaPlan | null {
  const name = slot.slot;
  if (!name || slot.ativo === "sim" || slot.mesmo_banco !== "sim") return null;
  const logical = (slot.tipo ?? "").toLowerCase() === "logical";
  const warnings = [t(logical ? "ha.act.slot.warnLogical" : "ha.act.slot.warnPhysical", { slot: name })];
  // O Patroni cria um slot por membro (nome do membro normalizado): ele recria enquanto o membro existir.
  if (topo.kind === "patroni" && topo.nodes.some((n) => patroniSlotName(n.name) === name)) warnings.push(t("ha.act.slot.warnPatroni", { slot: name }));
  return {
    id: `slot-drop:${name}`,
    title: t("ha.act.slot.title", { slot: name }),
    short: t("ha.act.slot.short"),
    summary: t("ha.act.slot.summary", { slot: name, size: formatLagBytes(slot.retido_bytes == null ? null : Number(slot.retido_bytes)) }),
    confirmWord: name,
    steps: [
      {
        target: "here",
        label: t("ha.act.slot.check", { slot: name }),
        sql: `SELECT CASE WHEN active THEN 'ativo' ELSE 'ok' END FROM pg_replication_slots WHERE slot_name = ${pgStr(name)}`,
        expect: { value: "ok", error: t("ha.act.slot.active", { slot: name }) },
      },
      { target: "here", label: t("ha.act.slot.drop", { slot: name }), sql: `SELECT pg_drop_replication_slot(${pgStr(name)})` },
    ],
    warnings,
    danger: true,
    changes: [{ node: name, from: t("ha.change.inactive"), to: t("ha.change.removed"), toTone: "off" }],
  };
}

/** Nome do slot como o Patroni cria para um membro (minúsculas; fora de [a-z0-9_] vira _). */
export const patroniSlotName = (member: string) => member.toLowerCase().replace(/[^a-z0-9_]/g, "_");

/** Erro do nome do slot (o PostgreSQL só aceita [a-z0-9_], até 63 caracteres), ou null. */
export function slotNameError(name: string): string | null {
  if (!name) return t("ha.act.slotNew.errEmpty");
  if (!/^[a-z0-9_]+$/.test(name)) return t("ha.act.slotNew.errChars");
  if (name.length > 63) return t("ha.act.slotNew.errLong");
  return null;
}

/** Membros do Patroni (fora este nó) sem o slot deles aqui: o que dá para recriar. */
export function missingMemberSlots(topo: Topo, slots: string[]): string[] {
  if (topo.kind !== "patroni") return [];
  const have = new Set(slots);
  return topo.nodes
    .filter((n) => !n.local)
    .map((n) => patroniSlotName(n.name))
    .filter((s) => !have.has(s));
}

export interface NewSlot {
  name: string;
  logical: boolean;
  /** Plugin de decodificação (só lógico), ex.: pgoutput. */
  plugin: string;
}

/**
 * Criar um slot de replicação neste nó. Físico já nasce reservando WAL (a réplica que
 * vier usar não perde nada a partir daqui); lógico nasce no banco desta conexão.
 */
export function planCreateSlot(slot: NewSlot, topo: Topo): HaPlan | null {
  const name = slot.name.trim();
  const plugin = slot.plugin.trim();
  if (slotNameError(name) || (slot.logical && !/^[A-Za-z0-9_]+$/.test(plugin))) return null;
  const warnings = [t("ha.act.slotNew.warnRetain", { slot: name })];
  if (topo.kind === "patroni") {
    const member = topo.nodes.some((n) => !n.local && patroniSlotName(n.name) === name);
    // Patroni 4: recria o slot de membro sozinho; numa réplica, remove slot que não conhece.
    if (member) warnings.push(t("ha.act.slotNew.warnMember", { slot: name }));
    else if (topo.role !== "primary") warnings.push(t("ha.act.slotNew.warnPatroni", { slot: name }));
  }
  return {
    id: `slot-create:${name}`,
    title: t("ha.act.slotNew.title", { slot: name }),
    short: t("ha.act.slotNew.short"),
    summary: t(slot.logical ? "ha.act.slotNew.summaryLogical" : "ha.act.slotNew.summaryPhysical", { slot: name, plugin }),
    confirmWord: name,
    steps: [
      {
        target: "here",
        label: t("ha.act.slotNew.check", { slot: name }),
        sql: `SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_replication_slots WHERE slot_name = ${pgStr(name)}) THEN 'existe' ELSE 'ok' END`,
        expect: { value: "ok", error: t("ha.act.slotNew.exists", { slot: name }) },
      },
      {
        target: "here",
        label: t("ha.act.slotNew.create", { slot: name }),
        sql: slot.logical
          ? `SELECT pg_create_logical_replication_slot(${pgStr(name)}, ${pgStr(plugin)})`
          : `SELECT pg_create_physical_replication_slot(${pgStr(name)}, true)`,
      },
    ],
    warnings,
    changes: [{ node: name, from: t("ha.change.absent"), to: t(slot.logical ? "ha.change.logical" : "ha.change.physical"), fromTone: "off" }],
  };
}

/** Linha de banco do AG (colunas de `databases` que as ações usam). */
interface AgDbRow {
  grupo: string | null;
  replica: string | null;
  banco: string | null;
  sincronizacao: string | null;
  suspenso?: string | null;
}

/**
 * Retomar a movimentação de dados de um banco do AG numa réplica (suspenso por erro, por
 * comando ou parado em NOT SYNCHRONIZING). Roda na réplica da linha: aqui, se for este nó.
 */
export function planAgResume(topo: Topo, row: AgDbRow): HaPlan | null {
  const { grupo: g, replica, banco: db } = row;
  if (topo.kind !== "ag" || !g || !replica || !db) return null;
  const state = (row.sincronizacao ?? "").toUpperCase();
  if (!row.suspenso && state !== "NOT SYNCHRONIZING") return null;
  const group = topo.ag?.find((x) => x.name === g);
  const local = group?.replicas.find((r) => r.replica === replica)?.este_no === "sim";
  const on: HaTarget = local ? "here" : "other";
  const stuck = t("ha.act.agResume.stuck", { db, node: replica });
  return {
    id: `ag-resume:${g}:${replica}:${db}`,
    title: t("ha.act.agResume.title", { db, node: replica }),
    short: t("ha.act.agResume.short"),
    summary: t("ha.act.agResume.summary", { db, node: replica, reason: row.suspenso || state }),
    confirmWord: db,
    steps: [
      {
        target: on,
        label: t("ha.act.ag.checkTarget", { node: replica }),
        sql: localReplicaSql(g),
        expect: { value: replica, error: t("ha.act.ag.wrongTarget", { node: replica }) },
      },
      { target: on, label: t("ha.act.agResume.step", { db }), sql: `ALTER DATABASE ${sqlIdent(db)} SET HADR RESUME` },
      {
        target: on,
        label: t("ha.act.agResume.check", { db }),
        sql: `SELECT CASE WHEN drs.is_suspended = 0 AND drs.synchronization_state_desc IN ('SYNCHRONIZED', 'SYNCHRONIZING') THEN 'ok'
                ELSE drs.synchronization_state_desc + ISNULL(' (' + drs.suspend_reason_desc + ')', '') END
           FROM sys.dm_hadr_database_replica_states drs
           JOIN sys.availability_groups ag ON ag.group_id = drs.group_id
           WHERE drs.is_local = 1 AND ag.name = ${sqlStr(g)} AND drs.database_id = DB_ID(${sqlStr(db)})`,
        expect: { value: "ok", error: stuck },
        retry: { match: stuck, ms: 60_000, message: t("ha.act.agResume.waiting", { db }) },
      },
    ],
    warnings: [t("ha.act.agResume.warn", { db })],
    changes: [{ node: `${db} @ ${replica}`, from: row.suspenso ? t("ha.change.suspended") : state, to: t("ha.change.syncing"), fromTone: "off" }],
    other: local ? undefined : { label: t("ha.act.ag.otherTarget", { node: replica }), driver: "sqlserver", probe: { sql: localReplicaSql(g), value: replica }, nodes: [replica] },
  };
}

/** Ações de uma linha de tabela que não é nó (slots, bancos do AG). */
export function rowActions(topo: Topo, sectionId: string, row: Record<string, string | null>): HaPlan[] {
  if (sectionId === "slots") return [planDropSlot(row as unknown as SlotRow, topo)].filter((p): p is HaPlan => !!p);
  if (sectionId === "agDatabases") return [planAgResume(topo, row as unknown as AgDbRow)].filter((p): p is HaPlan => !!p);
  return [];
}

/**
 * Baixa REQUIRED_SYNCHRONIZED_SECONDARIES_TO_COMMIT para `value` (o que está sincronizado
 * agora): destrava as gravações às custas da garantia de failover sem perda. Roda no primário.
 */
export function planAgRequired(group: AgGroup, value: number, hereIsPrimary: boolean): HaPlan | null {
  const primary = group.replicas.find((x) => (x.papel ?? "").toUpperCase() === "PRIMARY")?.replica;
  if (!hereIsPrimary && !primary) return null;
  if (value >= group.requiredSync) return null;
  const g = group.name;
  const on: HaTarget = hereIsPrimary ? "here" : "other";
  return {
    id: `ag-required:${g}`,
    title: t("ha.act.agReq.title", { group: g, n: value }),
    short: t("ha.act.agReq.short", { n: value }),
    summary: t("ha.act.agReq.summary", { group: g, from: group.requiredSync, n: value }),
    confirmWord: g,
    danger: true,
    steps: [
      { target: on, label: t("ha.act.ag.checkPrimary"), sql: localRoleSql(g), expect: { value: "PRIMARY", error: t("ha.act.ag.notPrimary") } },
      {
        target: on,
        label: t("ha.act.agReq.step", { n: value }),
        sql: `ALTER AVAILABILITY GROUP ${sqlIdent(g)} SET (REQUIRED_SYNCHRONIZED_SECONDARIES_TO_COMMIT = ${value})`,
      },
    ],
    warnings: [t("ha.act.agReq.warn", { group: g, from: group.requiredSync })],
    changes: [{ node: g, from: t("ha.change.requires", { n: group.requiredSync }), to: t("ha.change.requires", { n: value }), toTone: "off" }],
    other: hereIsPrimary
      ? undefined
      : { label: t("ha.act.ag.otherPrimary", { group: g }), driver: "sqlserver", probe: { sql: localRoleSql(g), value: "PRIMARY" }, nodes: [primary!] },
  };
}

/**
 * Saídas para um AG com gravações travadas: retomar os bancos dos secundários síncronos que
 * estão parados (o certo) e, como último recurso, baixar a exigência do commit.
 */
export function blockedActions(topo: Topo, group: AgGroup): HaPlan[] {
  if (!group.writeBlocked) return [];
  const sync = new Set(
    group.replicas.filter((r) => (r.papel ?? "").toUpperCase() === "SECONDARY" && (r.modo ?? "").toUpperCase() === "SYNCHRONOUS_COMMIT").map((r) => r.replica),
  );
  const herePrimary = group.replicas.some((x) => x.este_no === "sim" && (x.papel ?? "").toUpperCase() === "PRIMARY");
  return [
    ...agDbRows(topo).filter((d) => d.grupo === group.name && sync.has(d.replica)).map((d) => planAgResume(topo, d)),
    planAgRequired(group, group.writeBlocked.ok, herePrimary),
  ].filter((p): p is HaPlan => !!p);
}

/** Linhas da seção de bancos do AG como objetos (colunas em minúsculas). */
function agDbRows(topo: Topo): AgDbRow[] {
  const table = topo.sections.find((x) => x.id === "agDatabases")?.table;
  if (!table) return [];
  const cols = table.columns.map((c) => c.toLowerCase());
  return table.rows.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])) as unknown as AgDbRow);
}

/** Ações de um nó (botões na linha dele). */
export function nodeActions(topo: Topo, node: HaNode): HaPlan[] {
  const out: (HaPlan | null)[] = [];
  if (topo.kind === "group") out.push(planGroupSetPrimary(topo, node), planGroupRejoin(topo, node));
  if (topo.kind === "patroni") out.push(planPatroniSwitchover(topo, node), planPatroniReinit(topo, node));
  if (topo.kind === "ag" && topo.ag) {
    for (const g of topo.ag) {
      const r = g.replicas.find((x) => (topo.ag!.length > 1 ? `${g.name}/${x.replica}` : x.replica) === node.name);
      if (!r?.replica) continue;
      // Banco suspenso nesta réplica: retomar vem antes de tudo (promover falharia na conferência).
      out.push(...agDbRows(topo).filter((d) => d.grupo === g.name && d.replica === r.replica).map((d) => planAgResume(topo, d)));
      // Papel desta conexão NESTE grupo: com vários AGs, o nó pode ser primário de um e secundário de outro.
      const herePrimary = g.replicas.some((x) => x.este_no === "sim" && (x.papel ?? "").toUpperCase() === "PRIMARY");
      // Desta conexão: promover a si mesmo (somos o secundário) ou, do primário, mandar para outro.
      if ((r.papel ?? "").toUpperCase() === "SECONDARY") {
        if (r.este_no === "sim") out.push(planAgFailover(g, r.replica!, "target"));
        else if (herePrimary) out.push(planAgFailover(g, r.replica!, "primary"));
      }
      out.push(planAgMode(g, r.replica, herePrimary));
    }
  }
  return out.filter((p): p is HaPlan => !!p);
}

/** Ações do cluster (botões no cabeçalho). */
export function clusterActions(topo: Topo): HaPlan[] {
  return [planPatroniSync(topo), planPatroniPause(topo)].filter((p): p is HaPlan => !!p);
}

/** "host:porta" ou "host,porta" (estilo SQL Server) → [host, porta]. */
export function parseAddress(addr: string, defaultPort: number): [string, number] {
  const m = /^\s*([^\s:,]+)\s*(?:[:,]\s*(\d+))?\s*$/.exec(addr);
  if (!m) return [addr.trim(), defaultPort];
  return [m[1], m[2] ? Number(m[2]) : defaultPort];
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "host.docker.internal"]);

/**
 * Endereços a tentar para achar o outro nó, em ordem: os lembrados, «nó:porta desta
 * conexão» (servidores de verdade, mesma porta em hosts diferentes) e, se esta conexão
 * é local, as portas vizinhas no mesmo host (clusters em contêiner publicam cada nó
 * numa porta seguida). Nunca inclui o próprio endereço desta conexão.
 */
export function addressGuesses(host: string, port: number, nodes: string[], remembered: (node: string) => string | undefined): string[] {
  const out: string[] = [];
  const self = `${host}:${port}`.toLowerCase();
  const add = (a: string) => {
    const k = a.toLowerCase();
    if (k !== self && !out.some((o) => o.toLowerCase() === k)) out.push(a);
  };
  for (const n of nodes) {
    const r = remembered(n);
    if (r) add(r);
  }
  for (const n of nodes) add(`${n}:${port}`);
  if (LOOPBACK.has(host.toLowerCase()) && port > 0) {
    for (const d of [1, -1, 2, -2, 3, -3, 4, -4]) {
      if (port + d > 0 && port + d < 65536) add(`${host}:${port + d}`);
    }
  }
  return out;
}
