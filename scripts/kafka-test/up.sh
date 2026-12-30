#!/usr/bin/env bash
# Sobe os clusters Redpanda de TESTE que os testes de integração do Kafka usam
# (src-tauri/tests/kafka_driver.rs):
#   beltran-kafka      19092  PLAINTEXT (básico)
#   beltran-kafka-acl  29092  SASL_PLAINTEXT + autorização (ACLs)
#   beltran-kafka-tls  39092  SASL_SSL (cert autoassinado)
# Usuário admin/admin-secret (superusuário). NÃO toca na porta 9092 (é do host).
#
# Uso:  scripts/kafka-test/up.sh        (recria e sobe)
#       scripts/kafka-test/up.sh down   (para e remove os três)
set -euo pipefail
cd "$(dirname "$0")"
DIR="$(pwd)"
IMG=redpandadata/redpanda:latest
CERTS="$DIR/.certs"   # gerado aqui, fora do git (.gitignore)

down() {
  docker rm -f beltran-kafka beltran-kafka-acl beltran-kafka-tls >/dev/null 2>&1 || true
}

if [[ "${1:-}" == "down" ]]; then down; echo "clusters de teste removidos"; exit 0; fi
down

# Cert autoassinado para 127.0.0.1/localhost (a conexão de teste usa TLS «require»).
if [[ ! -f "$CERTS/broker.crt" ]]; then
  mkdir -p "$CERTS"
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
    -keyout "$CERTS/broker.key" -out "$CERTS/broker.crt" \
    -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" >/dev/null 2>&1
  chmod 644 "$CERTS/broker.key" "$CERTS/broker.crt"
fi

docker run -d --name beltran-kafka -p 19092:9092 -p 18081:8081 "$IMG" \
  redpanda start --overprovisioned --smp 1 --memory 512M --reserve-memory 0M --node-id 0 --check=false \
  --kafka-addr PLAINTEXT://0.0.0.0:9092,INTERNAL://0.0.0.0:9093 \
  --advertise-kafka-addr PLAINTEXT://127.0.0.1:19092,INTERNAL://127.0.0.1:9093 >/dev/null

sasl_node() { # nome porta [args extras…]
  local name=$1 port=$2; shift 2
  docker run -d --name "$name" -p "$port:$port" \
    -v "$DIR/redpanda-bootstrap.yaml:/etc/redpanda/.bootstrap.yaml:ro" "$@" "$IMG" \
    redpanda start --mode dev-container --smp 1 \
    --set "redpanda.kafka_api[0].address=0.0.0.0" --set "redpanda.kafka_api[0].port=$port" \
    --set "redpanda.kafka_api[0].name=internal" --set "redpanda.kafka_api[0].authentication_method=sasl" \
    --set "redpanda.advertised_kafka_api[0].address=127.0.0.1" --set "redpanda.advertised_kafka_api[0].port=$port" \
    --set "redpanda.advertised_kafka_api[0].name=internal" ${TLS_ARGS:-} >/dev/null
}

sasl_node beltran-kafka-acl 29092
TLS_ARGS="--set redpanda.kafka_api_tls[0].name=internal --set redpanda.kafka_api_tls[0].enabled=true \
--set redpanda.kafka_api_tls[0].cert_file=/etc/redpanda/certs/broker.crt \
--set redpanda.kafka_api_tls[0].key_file=/etc/redpanda/certs/broker.key \
--set redpanda.kafka_api_tls[0].require_client_auth=false" \
  sasl_node beltran-kafka-tls 39092 -v "$CERTS:/etc/redpanda/certs:ro"

# Espera a Admin API e cria o superusuário SCRAM (PLAIN usa a mesma credencial).
for c in beltran-kafka-acl beltran-kafka-tls; do
  for _ in $(seq 1 60); do
    docker exec "$c" rpk cluster health >/dev/null 2>&1 && break
    sleep 1
  done
  docker exec "$c" rpk acl user create admin -p admin-secret --mechanism SCRAM-SHA-256 >/dev/null 2>&1 \
    || docker exec "$c" rpk acl user update admin --new-password admin-secret --mechanism SCRAM-SHA-256 >/dev/null
done
# Aquece o coordenador de grupos do cluster básico: num Redpanda recém-criado o
# 1º consumer group espera o __consumer_offsets nascer, e o teste de lag
# (kafka_consumer_groups_and_lag) ficava pendurado na primeira rodada.
# O rpk de dentro do container usa o listener INTERNAL (9093): um cliente Kafka
# sempre disca o endereço anunciado, e 127.0.0.1:19092 só existe do lado de fora.
RPK=(docker exec -i beltran-kafka rpk -X brokers=127.0.0.1:9093)
for _ in $(seq 1 60); do
  "${RPK[@]}" topic create beltran-warmup -p 1 >/dev/null 2>&1 && break
  "${RPK[@]}" topic list 2>/dev/null | grep -q beltran-warmup && break
  sleep 1
done
echo warmup | "${RPK[@]}" topic produce beltran-warmup >/dev/null
"${RPK[@]}" topic consume beltran-warmup -g beltran-warmup -o start -n 1 >/dev/null

echo "clusters de teste no ar: 19092 (plain) · 29092 (sasl+acl) · 39092 (sasl_ssl)"
