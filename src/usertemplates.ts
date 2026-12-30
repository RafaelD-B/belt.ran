import type { DriverKind } from "./types";

/**
 * Template comentado de criação de acesso, no dialeto/mecanismo de cada engine.
 * Não é SQL genérico: cada banco cria "usuário" de um jeito, e Kafka nem tem
 * usuário SQL — o acesso é por principals (SASL/mTLS) + ACLs no broker.
 *
 * Conteúdo em inglês de propósito (não passa pelo catálogo i18n): é o ponto de
 * partida de um script que o usuário edita, igual em qualquer idioma da UI.
 */
export function newUserTemplate(driver: DriverKind): string {
  switch (driver) {
    case "postgres":
      return `-- New user (PostgreSQL)
CREATE ROLE new_user LOGIN PASSWORD 'change-this-password';

-- Access to a schema:
GRANT USAGE ON SCHEMA public TO new_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO new_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO new_user;

-- Read-only:
-- GRANT SELECT ON ALL TABLES IN SCHEMA public TO new_user;
`;

    case "mysql":
      return `-- New user (MySQL)
CREATE USER 'new_user'@'%' IDENTIFIED BY 'change-this-password';

-- Access to a database:
GRANT SELECT, INSERT, UPDATE, DELETE ON my_db.* TO 'new_user'@'%';

-- Read-only:
-- GRANT SELECT ON my_db.* TO 'new_user'@'%';

FLUSH PRIVILEGES;
`;

    case "sqlserver":
      return `-- New access (SQL Server): server login + database user
CREATE LOGIN new_user WITH PASSWORD = 'Change!This1Password';

-- In the current database, map the user to the login:
CREATE USER new_user FOR LOGIN new_user;

-- Access roles:
ALTER ROLE db_datareader ADD MEMBER new_user;   -- read
ALTER ROLE db_datawriter ADD MEMBER new_user;   -- write

-- Read-only: keep only db_datareader.
`;

    case "clickhouse":
      return `-- New user (ClickHouse)
CREATE USER new_user IDENTIFIED WITH sha256_password BY 'change-this-password';

-- Grants (per database):
GRANT SELECT ON my_db.* TO new_user;
GRANT INSERT ON my_db.* TO new_user;

-- Read-only: keep only the GRANT SELECT.
-- Per-profile limits (optional):
-- ALTER USER new_user SETTINGS PROFILE 'default';
`;

    case "doris":
      // Doris fala o protocolo MySQL, mas os privilégios têm nomes próprios
      // (_PRIV) e a hierarquia é catálogo.db.tabela (catálogo interno = internal).
      return `-- New user (Apache Doris)
CREATE USER 'new_user'@'%' IDENTIFIED BY 'change-this-password';

-- Grants on the internal catalog:
GRANT SELECT_PRIV, LOAD_PRIV ON internal.my_db.* TO 'new_user'@'%';

-- Read-only:
-- GRANT SELECT_PRIV ON internal.my_db.* TO 'new_user'@'%';
`;

    case "sqlite":
      // SQLite é um arquivo: não há usuários no banco.
      return `-- SQLite has no users: access is controlled by the file system
-- (the .db file's permissions). There is no CREATE USER/ROLE.
`;

    case "mcp":
      return `# MCP has no users. Access/authentication belongs to the server itself
# (e.g. a token in an HTTP header, or an environment variable over stdio).
`;

    case "redis":
      return `# New user (Redis ACL, 6+). Run it in a query tab.
ACL SETUSER new_user on >change-this-password ~* +@read
# ~*  = access to every key   +@read = read commands only
# write: +@write  ·  everything: allcommands  ·  inspect: ACL GETUSER new_user
`;

    case "dynamodb":
      return `# DynamoDB has no users of its own: access goes through AWS IAM.
# Create an IAM user/role and a policy with the table permissions, e.g.:
# {
#   "Effect": "Allow",
#   "Action": ["dynamodb:GetItem","dynamodb:Query","dynamodb:Scan","dynamodb:PutItem"],
#   "Resource": "arn:aws:dynamodb:us-east-1:ACCOUNT:table/MyTable"
# }
# Read-only: Action = GetItem/Query/Scan/BatchGetItem/PartiQLSelect.
`;

    case "mongodb":
      // mongosh: usuários vivem num banco de autenticação (admin ou o do app).
      return `// New user (MongoDB) — run it in the authentication database
use admin;
db.createUser({
  user: "new_user",
  pwd: "change-this-password",
  roles: [
    { role: "readWrite", db: "my_db" }
    // read-only: { role: "read", db: "my_db" }
  ]
});
`;

    case "kafka":
      // Kafka não tem "usuário" SQL: o acesso é principal (SASL/mTLS) + ACLs,
      // configurados no broker via CLI — não pela janela de query do belt.ran.
      return `# Kafka has no SQL users. Access is done through PRINCIPALS (SASL/mTLS)
# + ACLs, configured on the broker via CLI — not through this query window.
#
# 1) Create the credential (SCRAM-SHA-256 example):
#    # Redpanda:
#    rpk cloud auth  # or, self-hosted:
#    rpk acl user create new_user -p 'change-this-password'
#    # Apache Kafka:
#    kafka-configs.sh --bootstrap-server localhost:9092 --alter \\
#      --add-config 'SCRAM-SHA-256=[password=change-this-password]' \\
#      --entity-type users --entity-name new_user
#
# 2) Grant ACLs (e.g. consume from the topic "my_topic"):
#    # Redpanda:
#    rpk acl create --allow-principal User:new_user \\
#      --operation read --topic my_topic --group '*'
#    # Apache Kafka:
#    kafka-acls.sh --bootstrap-server localhost:9092 --add \\
#      --allow-principal User:new_user --operation Read --topic my_topic
#
# 3) Point the belt.ran connection to SASL_PLAINTEXT/SASL_SSL with that user.
`;
  }
}
