-- demo_rh: departamentos e funcionários (FK para a própria tabela) com colunas sensíveis.
DROP DATABASE IF EXISTS demo_rh;
CREATE DATABASE demo_rh CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE demo_rh;
SET SESSION cte_max_recursion_depth = 5000;

CREATE TABLE departamentos (
  id      SMALLINT UNSIGNED PRIMARY KEY,
  nome    VARCHAR(60) NOT NULL,
  sigla   CHAR(4) NOT NULL,
  orcamento DECIMAL(14,2) NOT NULL,
  UNIQUE KEY uq_departamentos_sigla (sigla)
);

CREATE TABLE cargos (
  id          SMALLINT UNSIGNED PRIMARY KEY,
  titulo      VARCHAR(60) NOT NULL,
  nivel       ENUM('junior','pleno','senior','lider') NOT NULL,
  salario_min DECIMAL(10,2) NOT NULL,
  salario_max DECIMAL(10,2) NOT NULL,
  CONSTRAINT ck_cargos_faixa CHECK (salario_max >= salario_min)
);

CREATE TABLE funcionarios (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  nome            VARCHAR(100) NOT NULL,
  cpf             CHAR(14) NOT NULL COMMENT 'sensível',
  email           VARCHAR(120) NOT NULL COMMENT 'sensível',
  salario         DECIMAL(10,2) NOT NULL COMMENT 'sensível',
  departamento_id SMALLINT UNSIGNED NOT NULL,
  cargo_id        SMALLINT UNSIGNED NOT NULL,
  gestor_id       INT UNSIGNED NULL,
  admissao        DATE NOT NULL,
  desligamento    DATE NULL,
  UNIQUE KEY uq_funcionarios_cpf (cpf),
  UNIQUE KEY uq_funcionarios_email (email),
  KEY ix_funcionarios_depto (departamento_id),
  CONSTRAINT fk_func_depto  FOREIGN KEY (departamento_id) REFERENCES departamentos (id),
  CONSTRAINT fk_func_cargo  FOREIGN KEY (cargo_id)        REFERENCES cargos (id),
  CONSTRAINT fk_func_gestor FOREIGN KEY (gestor_id)       REFERENCES funcionarios (id) ON DELETE SET NULL,
  CONSTRAINT ck_func_datas CHECK (desligamento IS NULL OR desligamento >= admissao)
);

CREATE TABLE historico_salarios (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  funcionario_id INT UNSIGNED NOT NULL,
  anterior       DECIMAL(10,2) NOT NULL,
  novo           DECIMAL(10,2) NOT NULL,
  em             DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_hist_func FOREIGN KEY (funcionario_id) REFERENCES funcionarios (id) ON DELETE CASCADE
);

DELIMITER $$
CREATE TRIGGER trg_func_salario AFTER UPDATE ON funcionarios FOR EACH ROW
BEGIN
  IF NEW.salario <> OLD.salario THEN
    INSERT INTO historico_salarios (funcionario_id, anterior, novo) VALUES (NEW.id, OLD.salario, NEW.salario);
  END IF;
END$$

CREATE PROCEDURE sp_organograma(IN p_raiz INT UNSIGNED)
COMMENT 'Hierarquia abaixo de um gestor (CTE recursiva)'
BEGIN
  WITH RECURSIVE arvore AS (
    SELECT id, nome, gestor_id, 0 AS nivel FROM funcionarios WHERE id = p_raiz
    UNION ALL
    SELECT f.id, f.nome, f.gestor_id, a.nivel + 1 FROM funcionarios f JOIN arvore a ON f.gestor_id = a.id
  )
  SELECT CONCAT(REPEAT('    ', nivel), nome) AS organograma, nivel FROM arvore ORDER BY nivel, nome;
END$$
DELIMITER ;

CREATE VIEW vw_quadro_por_depto AS
SELECT d.sigla, d.nome, COUNT(f.id) AS ativos, ROUND(AVG(f.salario), 2) AS salario_medio
  FROM departamentos d LEFT JOIN funcionarios f ON f.departamento_id = d.id AND f.desligamento IS NULL
 GROUP BY d.id, d.sigla, d.nome;

INSERT INTO departamentos VALUES
 (1,'Diretoria','DIR',2500000),(2,'Tecnologia','TEC',4800000),(3,'Comercial','COM',1900000),
 (4,'Financeiro','FIN',1200000),(5,'Pessoas','RH',800000);
INSERT INTO cargos VALUES
 (1,'Diretor','lider',30000,60000),(2,'Gerente','lider',18000,30000),(3,'Engenheiro de Software','senior',14000,24000),
 (4,'Engenheiro de Software','pleno',9000,14000),(5,'Analista','junior',4500,8000),(6,'Executivo de Contas','pleno',7000,15000);

-- 1 diretor, 4 gerentes (um por área), o resto sob os gerentes.
INSERT INTO funcionarios (nome, cpf, email, salario, departamento_id, cargo_id, gestor_id, admissao, desligamento)
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 120)
SELECT CONCAT(ELT(1 + i % 10, 'Paula', 'Rafael', 'Sofia', 'Tiago', 'Úrsula', 'Vitor', 'Wanda', 'Xavier', 'Yara', 'Zeca'), ' ',
              ELT(1 + (i DIV 10) % 8, 'Barros', 'Cardoso', 'Dias', 'Esteves', 'Freitas', 'Gomes', 'Teixeira', 'Moura')),
       CONCAT(LPAD(i * 11 % 1000, 3, '0'), '.', LPAD(i * 23 % 1000, 3, '0'), '.', LPAD(i * 41 % 1000, 3, '0'), '-', LPAD(i % 97, 2, '0')),
       CONCAT('func', i, '@empresa.exemplo'),
       CASE WHEN i = 1 THEN 42000 WHEN i <= 5 THEN 21000 + i * 500 ELSE 4500 + (i * 977) % 15000 END,
       CASE WHEN i = 1 THEN 1 WHEN i <= 5 THEN i ELSE 2 + i % 4 END,
       CASE WHEN i = 1 THEN 1 WHEN i <= 5 THEN 2 ELSE 3 + i % 4 END,
       CASE WHEN i = 1 THEN NULL WHEN i <= 5 THEN 1 ELSE 2 + i % 4 END,
       DATE_SUB('2026-11-01', INTERVAL (i * 211) % 4000 DAY),
       IF(i % 15 = 0, '2026-06-30', NULL)
  FROM n;

UPDATE funcionarios SET salario = ROUND(salario * 1.06, 2) WHERE departamento_id = 2 AND id % 3 = 0;
