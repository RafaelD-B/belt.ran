# Clusters de alta disponibilidade (teste da Topologia do modo DBA)

```bash
scripts/ha-test/up.sh                 # sobe os três (MySQL, Patroni, SQL Server) e forma os clusters
scripts/ha-test/up.sh mysql patroni   # só os que você quiser
scripts/ha-test/up.sh down            # remove tudo (containers e volumes)
```

As portas (2xxxx) foram escolhidas para não colidir com os containers `osprey-*` do projeto (13306, 15432…).

Rodar `up.sh` de novo é seguro: só forma o que ainda não está formado, e religa o que caiu (depois de
reiniciar o Mac ou o Docker, o MySQL volta pelo `dba.rebootClusterFromCompleteOutage` do MySQL Shell).
Os três juntos usam uns 7 GB de RAM (o SQL Server sozinho fica com uns 4); no Docker Desktop, deixe pelo
menos 8 GB para a VM.

## Conexões no belt.ran (host `127.0.0.1`)

| Cluster | Nó | Porta | Usuário / senha | Extra |
| --- | --- | --- | --- | --- |
| MySQL InnoDB Cluster «belt» | mysql1 / mysql2 / mysql3 | 23306 / 23307 / 23308 | `root` / `beltran` | o primário começa no mysql1 |
| PostgreSQL + Patroni «beltran-pg» | pg1 / pg2 / pg3 | 25441 / 25442 / 25443 | `postgres` / `beltran` | «API do Patroni»: `http://127.0.0.1:28008` (28009/28010 nos outros); bancos `loja`, `vendas`, `rh` |
| PostgreSQL + Patroni «beltran-pg2» | pg4 / pg5 | 25444 / 25445 | `postgres` / `beltran` | «API do Patroni»: `http://127.0.0.1:28011` (28012 no outro); bancos `analytics`, `eventos` |
| SQL Server Always On | sql1 / sql2 | 21433 / 21434 | `sa` / `Beltran#2026` | `ag1` (`loja`, `vendas`; começa com primário no sql1) e `ag2` (`rh`, `financeiro`; primário no sql2) |

No belt.ran: ligue o **Modo avançado (DBA)** e ative a licença em Configurações, conecte num nó e abra
**Monitor → Topologia**. Vale abrir de um primário e de uma réplica para ver as duas perspectivas.

## Notas

- **MySQL**: Group Replication single-primary adotado como InnoDB Cluster «belt» pelo MySQL Shell
  (`dba.createCluster(…, {adoptFromGR: true})`), com um MySQL Router registrado. O Router é a imagem
  `mysql/mysql-router:8.0` (a única no Docker Hub): aparece na Topologia, mas não roteia escrita para o
  servidor 8.4, então não tem porta publicada.
- **Patroni**: o líder é eleito na hora (pode ser qualquer nó); `synchronous_mode` ligado, então um
  dos outros vira réplica síncrona. Os dois clusters dividem o mesmo etcd (scopes diferentes). A imagem é construída na primeira vez (`patroni/Dockerfile`).
- **SQL Server**: só há imagem amd64. No Mac com Apple Silicon, ligue «Use Rosetta for x86_64/amd64
  emulation» no Docker Desktop. São AGs `CLUSTER_TYPE = NONE` (sem Pacemaker/WSFC): sem failover
  automático e sem listener. Cada nó é primário de um grupo e secundário do outro, então a Topologia de
  qualquer conexão mostra os dois papéis.

## Modo DBA: o que testar

- **Vigiar em segundo plano**: marque na Topologia (ou adicione no painel «Clusters», pela barra de status ou
  pela paleta de comandos). O belt.ran checa a cada 30 s numa conexão própria e notifica as mudanças.
- **Ações guiadas** (botões nas linhas da Topologia, com confirmação digitando o nome do nó):
  - MySQL: «Tornar mysqlX primário» (`group_replication_set_as_primary`), de qualquer nó.
  - Patroni: «Switchover para pgX», «Pausar/Retomar o failover automático», «Ligar/Desligar o modo
    síncrono», o botão **pg_hba** (edita o pg_hba de todos os nós pela API do Patroni), **Parâmetros**
    (`postgresql.parameters` do cluster) e **Reiniciar pendentes**, que reinicia nó a nó quem tem
    parâmetro esperando restart (acha a API de cada nó em 28008–28010 sozinho).
  - PostgreSQL: seção **Slots de replicação** com o WAL retido de cada slot, alerta de slot inativo e
    «Remover». Para ver o alerta: `SELECT pg_create_physical_replication_slot('teste', true);` no líder e
    gere WAL (passa de 1 GB retido). **Criar slot** recria o slot de um membro (sugere os que faltam no nó)
    ou cria um avulso, físico ou lógico. No Patroni 4 o slot de membro volta sozinho no próximo ciclo
    (10 s), e numa réplica o Patroni remove slot avulso; no líder ele mantém.
  - Recuperar réplica: **Refazer** num membro do Patroni (reinitialize pela API do próprio nó; o app espera ele
    voltar como réplica), **Religar** no nó MySQL que saiu do grupo (para testar: `STOP GROUP_REPLICATION;` no
    mysql2 e conecte nele) e **Retomar** num banco suspenso do AG (para testar: `ALTER DATABASE [loja] SET HADR
    SUSPEND;` no secundário).
  - SQL Server: «Failover para sqlX». Como o grupo é `CLUSTER_TYPE = NONE`, a ação também conecta no outro
    nó, com o usuário e a senha desta conexão; o app acha `127.0.0.1:2143x` sozinho (portas vizinhas).
    «Tornar assíncrono/síncrono» em cada réplica troca o AVAILABILITY_MODE (roda no primário).
- **Backups**: o SQL Server mostra master/msdb sem backup completo; o PostgreSQL mostra o arquivamento de
  WAL desligado (informativo).

### Para provocar alertas na Topologia

```bash
docker stop beltran-ha-mysql3-1     # membro sai do grupo → o primário mostra 2 membros
docker stop beltran-ha-pg2-1        # Patroni promove outro síncrono; o parado some do /cluster
docker exec beltran-ha-pg1-1 /opt/patroni/bin/patronictl -c /etc/patroni.yml pause   # «Cluster em pausa»
docker stop beltran-ha-sql2-1       # sql1 mostra sql2 DISCONNECTED / NOT_HEALTHY
```
