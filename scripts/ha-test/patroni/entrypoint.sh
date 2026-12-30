#!/bin/sh
# Endereços que os outros nós usam para achar este (nome do container).
export PATRONI_RESTAPI_CONNECT_ADDRESS="${PATRONI_NAME}:8008"
export PATRONI_POSTGRESQL_CONNECT_ADDRESS="${PATRONI_NAME}:5432"
exec /opt/patroni/bin/patroni /etc/patroni.yml
