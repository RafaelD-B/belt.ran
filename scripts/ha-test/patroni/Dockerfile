# PostgreSQL 16 + Patroni (etcd3), só para o ambiente de teste da Topologia.
# Base Ubuntu 24.04 (multi-arch: roda nativo no Mac com Apple Silicon); o PostgreSQL 16 vem do próprio Ubuntu.
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-16 python3-venv python3-psycopg2 ca-certificates \
 && python3 -m venv --system-site-packages /opt/patroni \
 && /opt/patroni/bin/pip install --no-cache-dir "patroni[etcd3]==4.0.4" \
 && install -d -o postgres -g postgres -m 700 /var/lib/postgresql/data \
 && rm -rf /var/lib/apt/lists/*
COPY patroni.yml /etc/patroni.yml
COPY entrypoint.sh /usr/local/bin/patroni-entrypoint
USER postgres
ENTRYPOINT ["/usr/local/bin/patroni-entrypoint"]
