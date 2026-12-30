#!/usr/bin/env bash
# Clusters de alta disponibilidade para testar a Topologia do modo DBA (belt.ran):
#   mysql      InnoDB Cluster «belt» (Group Replication single-primary + metadados), 3 nós + MySQL Router
#   patroni    Patroni + etcd + PostgreSQL 16: «beltran-pg» 3 nós (líder + síncrona + réplica) e «beltran-pg2» 2 nós
#   sqlserver  SQL Server 2022 Always On, 2 réplicas: «ag1» (loja, vendas; primário sql1) e «ag2» (rh, financeiro; primário sql2)
#
# Uso:  scripts/ha-test/up.sh [mysql|patroni|sqlserver ...]   (sem argumento: os três)
#       scripts/ha-test/up.sh down                           (remove containers e volumes)
#
# Conexões no belt.ran (todas em 127.0.0.1):
#   MySQL       23306 / 23307 / 23308   root / beltran
#   PostgreSQL  25441 / 25442 / 25443   postgres / beltran   «API do Patroni»: http://127.0.0.1:28008
#               25444 / 25445 (2º cluster)                  «API do Patroni»: http://127.0.0.1:28011
#   SQL Server  21433 / 21434           sa / Beltran#2026    grupos ag1 (primário sql1) e ag2 (primário sql2)
set -euo pipefail
cd "$(dirname "$0")"
DC=(docker compose -p beltran-ha -f compose.yaml)
SA_PW="Beltran#2026"

if [[ "${1:-}" == "down" ]]; then
  "${DC[@]}" --profile mysql --profile router --profile patroni --profile sqlserver down -v --remove-orphans
  exit 0
fi

ALVOS=("$@")
[[ ${#ALVOS[@]} -eq 0 ]] && ALVOS=(mysql patroni sqlserver)

espera() { # espera <descrição> <comando…>: tenta por até ~4 min
  local desc=$1; shift
  for _ in $(seq 1 120); do "$@" >/dev/null 2>&1 && return 0; sleep 2; done
  echo "tempo esgotado esperando: $desc" >&2
  return 1
}

# ---------------------------------------------------------------- MySQL
# O aviso de senha na linha de comando vai para o stderr; erros de SQL continuam aparecendo.
mysqlc() { docker exec -i -e MYSQL_PWD=beltran "beltran-ha-$1-1" mysql -uroot -N -e "$2"; }
saudavel() { [[ "$(docker inspect -f '{{.State.Health.Status}}' "beltran-ha-$1-1")" == healthy ]]; }

sobe_mysql() {
  echo "→ MySQL InnoDB Cluster (3 nós + Router)"
  "${DC[@]}" --profile mysql up -d
  # healthcheck usa TCP: só passa no servidor final (o temporário da inicialização não abre rede).
  for n in mysql1 mysql2 mysql3; do espera "$n" saudavel "$n"; done
  estado() { mysqlc "$1" "SELECT MEMBER_STATE FROM performance_schema.replication_group_members WHERE MEMBER_ID=@@server_uuid"; }
  online() { [[ "$(estado "$1")" == ONLINE ]]; }
  # Depois do Shell, o GR sobe sozinho com o container: espera um pouco antes de decidir que está fora.
  local algum=""
  for _ in $(seq 1 15); do
    for n in mysql1 mysql2 mysql3; do [[ "$(estado "$n")" =~ ONLINE|RECOVERING ]] && algum=$n; done
    [[ -n "$algum" ]] && break
    sleep 2
  done
  local metadados
  metadados=$(mysqlc mysql1 "SELECT cluster_name FROM mysql_innodb_cluster_metadata.clusters" 2>/dev/null || true)
  if [[ -z "$algum" && -n "$metadados" ]]; then
    # Cluster já formado, mas todos fora (o Docker reiniciou: o GR não sobe sozinho e o Shell deixou
    # super_read_only ligado). Reformar do zero apagaria os GTIDs; o Shell religa a partir do nó mais adiantado.
    echo "   religando o cluster «$metadados» (todos os nós estavam fora)"
    docker exec beltran-ha-mysql1-1 mysqlsh --js --uri root:beltran@localhost:3306 \
      -e "dba.rebootClusterFromCompleteOutage('$metadados')" >/dev/null
  elif [[ -n "$metadados" ]]; then
    # Grupo no ar: quem ficou de fora (container reiniciado) só precisa voltar.
    for n in mysql1 mysql2 mysql3; do
      # 3093 = o próprio nó já estava entrando (start_on_boot): tudo bem, a espera abaixo confere.
      [[ "$(estado "$n")" =~ ONLINE|RECOVERING ]] || mysqlc "$n" "START GROUP_REPLICATION;" 2>&1 | grep -v 3093 || true
    done
  else
    for n in mysql1 mysql2 mysql3; do
      online "$n" && continue # já no grupo (rodar de novo não refaz nada)
      # Usuário de recuperação criado fora do binlog, e os GTIDs locais da inicialização da imagem
      # (usuário root) zerados — senão o nó tem transações que o grupo não conhece.
      mysqlc "$n" "SET SQL_LOG_BIN=0;
        CREATE USER IF NOT EXISTS repl@'%' IDENTIFIED BY 'repl';
        GRANT REPLICATION SLAVE, CONNECTION_ADMIN, BACKUP_ADMIN, GROUP_REPLICATION_STREAM ON *.* TO repl@'%';
        FLUSH PRIVILEGES; SET SQL_LOG_BIN=1;
        CHANGE REPLICATION SOURCE TO SOURCE_USER='repl', SOURCE_PASSWORD='repl' FOR CHANNEL 'group_replication_recovery';
        RESET BINARY LOGS AND GTIDS;"
      if [[ "$n" == mysql1 ]]; then
        mysqlc mysql1 "SET GLOBAL group_replication_bootstrap_group=ON; START GROUP_REPLICATION; SET GLOBAL group_replication_bootstrap_group=OFF;"
      else
        mysqlc "$n" "START GROUP_REPLICATION;"
      fi
    done
  fi
  for n in mysql1 mysql2 mysql3; do espera "$n no grupo" online "$n"; done
  # Dados de exemplo no primário de agora (depois de uma troca pela Topologia, pode não ser o mysql1).
  local primario
  primario=$(mysqlc mysql1 "SELECT MEMBER_HOST FROM performance_schema.replication_group_members WHERE MEMBER_ROLE='PRIMARY'")
  mysqlc "${primario:-mysql1}" "CREATE DATABASE IF NOT EXISTS loja; CREATE TABLE IF NOT EXISTS loja.pedidos (id INT PRIMARY KEY AUTO_INCREMENT, total DECIMAL(10,2));
    INSERT INTO loja.pedidos (total) VALUES (10.5), (99.9);"
  # InnoDB Cluster: o MySQL Shell (vem na imagem) adota o grupo e grava os metadados.
  if [[ -z "$(mysqlc mysql1 "SELECT cluster_name FROM mysql_innodb_cluster_metadata.clusters" 2>/dev/null)" ]]; then
    docker exec beltran-ha-mysql1-1 mysqlsh --js --uri root:beltran@localhost:3306 \
      -e "dba.createCluster('belt', {adoptFromGR: true})" >/dev/null
  fi
  "${DC[@]}" --profile router up -d
  espera "MySQL Router registrado" sh -c "[ -n \"\$(docker exec -e MYSQL_PWD=beltran beltran-ha-mysql1-1 mysql -uroot -N -e 'SELECT router_id FROM mysql_innodb_cluster_metadata.routers' 2>/dev/null)\" ]"
  mysqlc mysql1 "SELECT MEMBER_HOST, MEMBER_ROLE, MEMBER_STATE FROM performance_schema.replication_group_members ORDER BY MEMBER_HOST" | sed 's/^/   /'
}

# ---------------------------------------------------------------- Patroni
# Clusters Patroni: «scope API-REST bancos…». O 2º usa o mesmo etcd, com outro scope.
PGS=("beltran-pg 28008 loja vendas rh" "beltran-pg2 28011 analytics eventos")

sobe_patroni() {
  echo "→ Patroni + etcd (PostgreSQL 16: beltran-pg com 3 nós, beltran-pg2 com 2)"
  "${DC[@]}" --profile patroni up -d
  local linha scope api bancos lider db
  for linha in "${PGS[@]}"; do
    read -r scope api bancos <<<"$linha"
    local nos=$([[ $scope == beltran-pg ]] && echo 3 || echo 2)
    espera "líder do $scope" sh -c "curl -sf http://127.0.0.1:$api/cluster | grep -q '\"role\": *\"leader\"'"
    espera "réplicas do $scope" sh -c "[ \$(curl -sf http://127.0.0.1:$api/cluster | grep -o '\"state\": *\"streaming\"' | wc -l) -ge $((nos - 1)) ]"
    # Bancos de exemplo no líder de agora (por TCP: o Patroni não abre o socket no diretório padrão do Ubuntu).
    lider=$(curl -sf "http://127.0.0.1:$api/cluster" | python3 -c 'import json,sys; print(next(m["name"] for m in json.load(sys.stdin)["members"] if m["role"] == "leader"))')
    for db in $bancos; do
      docker exec -e PGPASSWORD=beltran "beltran-ha-$lider-1" psql -h 127.0.0.1 -U postgres -qtA -c "SELECT 1 FROM pg_database WHERE datname = '$db'" | grep -q 1 && continue
      docker exec -e PGPASSWORD=beltran "beltran-ha-$lider-1" psql -h 127.0.0.1 -U postgres -q -c "CREATE DATABASE $db"
      docker exec -e PGPASSWORD=beltran "beltran-ha-$lider-1" psql -h 127.0.0.1 -U postgres -q -d "$db" -c "CREATE TABLE pedidos (id serial PRIMARY KEY, total numeric(10,2));
        INSERT INTO pedidos (total) VALUES (10.5), (99.9);"
      echo "   $db criado no $scope"
    done
    curl -sf "http://127.0.0.1:$api/cluster" | python3 -c 'import json,sys; [print("  ", m["name"], m["role"], m["state"]) for m in json.load(sys.stdin)["members"]]'
  done
}

# ---------------------------------------------------------------- SQL Server
sqlc() { # sqlc <nó> <sql> [banco]
  docker exec -i "beltran-ha-$1-1" /opt/mssql-tools18/bin/sqlcmd -C -b -S localhost -U sa -P "$SA_PW" -d "${3:-master}" -h -1 -W -Q "$2"
}

# Grupos de exemplo: «nome primário-inicial bancos…». Um primário em cada nó, para a Topologia
# mostrar os dois lados (cada nó é primário de um grupo e secundário do outro).
AGS=("ag1 sql1 loja vendas" "ag2 sql2 rh financeiro")

sobe_sqlserver() {
  echo "→ SQL Server Always On (2 réplicas, CLUSTER_TYPE=NONE, grupos ag1 e ag2)"
  "${DC[@]}" --profile sqlserver up -d
  for n in sql1 sql2; do espera "$n" sqlc "$n" "SELECT 1"; done
  if [[ "$(sqlc sql1 "SET NOCOUNT ON; SELECT count(*) FROM sys.database_mirroring_endpoints")" == "0" ]]; then
    # Certificado do endpoint: criado no sql1, copiado para o sql2 pelo volume compartilhado /certs
    # (o volume nasce do root; o SQL Server roda como o usuário mssql).
    docker exec -u 0 beltran-ha-sql1-1 chown mssql /certs
    sqlc sql1 "CREATE MASTER KEY ENCRYPTION BY PASSWORD = '$SA_PW';
      CREATE CERTIFICATE ag_cert WITH SUBJECT = 'belt.ran AG';
      BACKUP CERTIFICATE ag_cert TO FILE = '/certs/ag_cert.cer'
        WITH PRIVATE KEY (FILE = '/certs/ag_cert.pvk', ENCRYPTION BY PASSWORD = '$SA_PW');"
    docker exec -u 0 beltran-ha-sql1-1 chmod 644 /certs/ag_cert.cer /certs/ag_cert.pvk
    sqlc sql2 "CREATE MASTER KEY ENCRYPTION BY PASSWORD = '$SA_PW';
      CREATE CERTIFICATE ag_cert FROM FILE = '/certs/ag_cert.cer'
        WITH PRIVATE KEY (FILE = '/certs/ag_cert.pvk', DECRYPTION BY PASSWORD = '$SA_PW');"
    for n in sql1 sql2; do
      sqlc "$n" "CREATE ENDPOINT hadr_endpoint STATE = STARTED AS TCP (LISTENER_PORT = 5022)
          FOR DATABASE_MIRRORING (ROLE = ALL, AUTHENTICATION = CERTIFICATE ag_cert, ENCRYPTION = REQUIRED ALGORITHM AES);
        ALTER EVENT SESSION AlwaysOn_health ON SERVER WITH (STARTUP_STATE = ON);"
    done
  fi
  local linha ag inicial bancos primario outro db
  for linha in "${AGS[@]}"; do
    read -r ag inicial bancos <<<"$linha"
    if [[ "$(sqlc sql1 "SET NOCOUNT ON; SELECT count(*) FROM sys.availability_groups WHERE name = '$ag'")" == "0" ]]; then
      outro=$([[ $inicial == sql1 ]] && echo sql2 || echo sql1)
      sqlc "$inicial" "CREATE AVAILABILITY GROUP $ag WITH (CLUSTER_TYPE = NONE) FOR REPLICA ON
          N'sql1' WITH (ENDPOINT_URL = N'tcp://sql1:5022', AVAILABILITY_MODE = SYNCHRONOUS_COMMIT, FAILOVER_MODE = MANUAL,
                        SEEDING_MODE = AUTOMATIC, SECONDARY_ROLE (ALLOW_CONNECTIONS = ALL)),
          N'sql2' WITH (ENDPOINT_URL = N'tcp://sql2:5022', AVAILABILITY_MODE = SYNCHRONOUS_COMMIT, FAILOVER_MODE = MANUAL,
                        SEEDING_MODE = AUTOMATIC, SECONDARY_ROLE (ALLOW_CONNECTIONS = ALL));"
      sqlc "$outro" "ALTER AVAILABILITY GROUP $ag JOIN WITH (CLUSTER_TYPE = NONE);
        ALTER AVAILABILITY GROUP $ag GRANT CREATE ANY DATABASE;"
    else
      echo "   grupo $ag já existe"
    fi
    # Bancos entram pelo primário de agora (depois de um failover pela Topologia, pode não ser o inicial).
    primario=$(sqlc sql1 "SET NOCOUNT ON; SELECT gs.primary_replica FROM sys.dm_hadr_availability_group_states gs
      JOIN sys.availability_groups g ON g.group_id = gs.group_id WHERE g.name = '$ag'")
    primario=${primario:-$inicial}
    for db in $bancos; do
      [[ "$(sqlc "$primario" "SET NOCOUNT ON; SELECT count(*) FROM sys.availability_databases_cluster adc
        JOIN sys.availability_groups g ON g.group_id = adc.group_id WHERE g.name = '$ag' AND adc.database_name = '$db'")" != "0" ]] && continue
      # FULL + backup são pré-requisitos para entrar no grupo; a semeadura automática cria no outro nó.
      sqlc "$primario" "IF DB_ID('$db') IS NULL CREATE DATABASE $db; ALTER DATABASE $db SET RECOVERY FULL;"
      sqlc "$primario" "IF OBJECT_ID('pedidos') IS NULL BEGIN
          CREATE TABLE pedidos (id int IDENTITY PRIMARY KEY, total decimal(10,2));
          INSERT INTO pedidos (total) VALUES (10.5), (99.9);
        END" "$db" >/dev/null
      sqlc "$primario" "BACKUP DATABASE $db TO DISK = N'/var/opt/mssql/data/$db.bak' WITH INIT;
        ALTER AVAILABILITY GROUP $ag ADD DATABASE $db;" >/dev/null
      echo "   $db entrou no $ag"
    done
  done
  local total=0
  for linha in "${AGS[@]}"; do read -r _ _ bancos <<<"$linha"; total=$((total + $(wc -w <<<"$bancos"))); done
  sincronizados() { [[ "$(sqlc "$1" "SET NOCOUNT ON; SELECT count(*) FROM sys.dm_hadr_database_replica_states
    WHERE is_local = 1 AND synchronization_state_desc = 'SYNCHRONIZED'")" == "$total" ]]; }
  for n in sql1 sql2; do espera "$total bancos sincronizados no $n" sincronizados "$n"; done
  sqlc sql1 "SET NOCOUNT ON; SELECT g.name, gs.primary_replica, gs.synchronization_health_desc,
      (SELECT count(*) FROM sys.availability_databases_cluster adc WHERE adc.group_id = g.group_id)
    FROM sys.availability_groups g JOIN sys.dm_hadr_availability_group_states gs ON gs.group_id = g.group_id ORDER BY g.name" | sed 's/^/   /'
}

for alvo in "${ALVOS[@]}"; do
  case "$alvo" in
    mysql) sobe_mysql ;;
    patroni) sobe_patroni ;;
    sqlserver) sobe_sqlserver ;;
    *) echo "alvo desconhecido: $alvo (use mysql, patroni, sqlserver ou down)" >&2; exit 1 ;;
  esac
done
echo "pronto. Conexões em scripts/ha-test/README.md"
