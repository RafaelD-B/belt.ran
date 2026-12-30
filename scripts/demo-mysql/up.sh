#!/usr/bin/env bash
# MySQL de DEMONSTRAÇÃO (container próprio, porta 23406) com objetos de todo tipo para ver o explorer:
#   demo_loja  tabelas com FKs (CASCADE/RESTRICT/SET NULL), CHECK, UNIQUE, índices compostos e FULLTEXT,
#              coluna gerada, JSON, ENUM/SET; views; triggers; procedures; functions; event
#   demo_rh    departamentos/funcionários (FK para a própria tabela: gestor), colunas sensíveis
#   usuário demo_ro / demo_ro  SÓ LEITURA nos dois bancos
# Dados fictícios e determinísticos (gerados por CTE recursiva, sem RAND()).
#
# Uso:  scripts/demo-mysql/up.sh        (sobe o container se preciso e recria os bancos — idempotente)
#       scripts/demo-mysql/up.sh down   (remove o container)
# Conexão: 127.0.0.1:23406 · root / demo (admin) ou demo_ro / demo_ro
set -euo pipefail
cd "$(dirname "$0")"
CT=beltran-demo-mysql
PORT="${MYSQL_DEMO_PORT:-23406}"
PW=demo

if [[ "${1:-}" == "down" ]]; then
  docker rm -f "$CT" >/dev/null 2>&1 && echo "container $CT removido" || echo "nada a remover"
  exit 0
fi

if ! docker ps --format '{{.Names}}' | grep -qx "$CT"; then
  docker rm -f "$CT" >/dev/null 2>&1 || true
  echo "→ subindo MySQL 8.4 em 127.0.0.1:$PORT"
  docker run -d --name "$CT" -p "127.0.0.1:$PORT:3306" \
    -e MYSQL_ROOT_PASSWORD="$PW" mysql:8.4 \
    --event-scheduler=ON --log-bin-trust-function-creators=1 >/dev/null
fi

echo -n "→ esperando o servidor"
for _ in $(seq 1 90); do
  if docker exec "$CT" mysql -uroot -p"$PW" -e "select 1" >/dev/null 2>&1; then echo " ok"; break; fi
  echo -n "."; sleep 1
done

mysqlc() { docker exec -i "$CT" mysql -uroot -p"$PW" --default-character-set=utf8mb4 "$@" 2>&1 | grep -v "Using a password" || true; }

for f in demo_loja.sql demo_rh.sql users.sql; do
  echo "→ $f"
  out=$(mysqlc < "$f")
  if grep -q "ERROR" <<<"$out"; then echo "$out"; exit 1; fi
done

mysqlc -t -e "
select table_schema banco, table_type tipo, count(*) qtd from information_schema.tables
 where table_schema in ('demo_loja','demo_rh') group by 1,2
union all select routine_schema, routine_type, count(*) from information_schema.routines
 where routine_schema in ('demo_loja','demo_rh') group by 1,2
union all select trigger_schema, 'TRIGGER', count(*) from information_schema.triggers
 where trigger_schema in ('demo_loja','demo_rh') group by 1
union all select event_schema, 'EVENT', count(*) from information_schema.events
 where event_schema in ('demo_loja','demo_rh') group by 1
order by 1,2;"
echo "pronto. Conexão: 127.0.0.1:$PORT · root/$PW (admin) ou demo_ro/demo_ro (só leitura)."
