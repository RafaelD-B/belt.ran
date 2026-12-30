#!/usr/bin/env bash
# Banco de DEMONSTRAÇÃO no PostgreSQL do projeto (o container `osprey-pg` dos testes/CI, porta 15432):
#   demo_loja        clientes, produtos, pedidos, itens + view de receita mensal
#   demo_rh          funcionários com colunas sensíveis (cpf, e-mail, salário) — testa a máscara do agente
#   demo_financeiro  dois schemas (contabil, tesouraria)
#   papel demo_ro    SÓ-LEITURA nos três bancos (senha demo_ro) — um login, vários bancos no mesmo servidor
# Dados fictícios e determinísticos (setseed). Não toca nos outros bancos do servidor (loja, analytics…).
#
# Uso:  scripts/demo-db/up.sh          (recria os três bancos do zero — idempotente)
#       scripts/demo-db/up.sh down     (remove os bancos demo_* e o papel demo_ro)
# Variáveis: PG_CONTAINER (osprey-pg), PGPASSWORD (osprey), PG_SUPERUSER (postgres)
set -euo pipefail
cd "$(dirname "$0")"
CT="${PG_CONTAINER:-osprey-pg}"
PW="${PGPASSWORD:-osprey}"
SU="${PG_SUPERUSER:-postgres}"
BANCOS=(demo_loja demo_rh demo_financeiro)

psqlc() { docker exec -i -e PGPASSWORD="$PW" "$CT" psql -U "$SU" -v ON_ERROR_STOP=1 -q "$@"; }

if [[ "${1:-}" == "down" ]]; then
  for db in "${BANCOS[@]}"; do psqlc -d postgres -c "drop database if exists $db with (force)"; done
  psqlc -d postgres -c "drop role if exists demo_ro"
  echo "bancos demo_* e papel demo_ro removidos"
  exit 0
fi

psqlc -d postgres -f - < 00_roles.sql
for db in "${BANCOS[@]}"; do
  echo "→ $db"
  psqlc -d postgres -c "drop database if exists $db with (force)" -c "create database $db"
  psqlc -d "$db" -f - < "$db.sql"
  psqlc -d "$db" -f - < grants.sql
done
echo "pronto. Conexão: 127.0.0.1:15432, usuário postgres/$PW (admin) ou demo_ro/demo_ro (só leitura)."
