-- demo_loja: loja fictícia com objetos de todo tipo (MySQL 8.4).
DROP DATABASE IF EXISTS demo_loja;
CREATE DATABASE demo_loja CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE demo_loja;
SET SESSION cte_max_recursion_depth = 20000;

-- ---------------------------------------------------------------- tabelas
CREATE TABLE categorias (
  id        INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  nome      VARCHAR(60) NOT NULL,
  pai_id    INT UNSIGNED NULL COMMENT 'subcategoria (FK para a própria tabela)',
  slug      VARCHAR(60) NOT NULL,
  UNIQUE KEY uq_categorias_slug (slug),
  CONSTRAINT fk_categorias_pai FOREIGN KEY (pai_id) REFERENCES categorias (id) ON DELETE SET NULL
) COMMENT = 'Árvore de categorias do catálogo';

CREATE TABLE produtos (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  sku           CHAR(10) NOT NULL,
  nome          VARCHAR(120) NOT NULL,
  descricao     TEXT,
  categoria_id  INT UNSIGNED NOT NULL,
  preco         DECIMAL(10,2) NOT NULL,
  custo         DECIMAL(10,2) NOT NULL,
  margem_pct    DECIMAL(6,2) AS (ROUND((preco - custo) / preco * 100, 2)) STORED COMMENT 'coluna gerada',
  estoque       INT NOT NULL DEFAULT 0,
  ativo         BOOLEAN NOT NULL DEFAULT TRUE,
  atributos     JSON NULL,
  criado_em     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_em DATETIME NULL ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_produtos_sku (sku),
  KEY ix_produtos_categoria_preco (categoria_id, preco),
  FULLTEXT KEY ft_produtos_busca (nome, descricao),
  CONSTRAINT fk_produtos_categoria FOREIGN KEY (categoria_id) REFERENCES categorias (id) ON DELETE RESTRICT,
  CONSTRAINT ck_produtos_preco CHECK (preco > 0 AND custo >= 0),
  CONSTRAINT ck_produtos_estoque CHECK (estoque >= 0)
);

CREATE TABLE clientes (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  nome        VARCHAR(100) NOT NULL,
  email       VARCHAR(120) NOT NULL,
  cpf         CHAR(14) NULL,
  telefone    VARCHAR(20) NULL,
  segmento    ENUM('varejo','atacado','vip') NOT NULL DEFAULT 'varejo',
  canais      SET('email','sms','whatsapp') NOT NULL DEFAULT 'email',
  nascimento  DATE NULL,
  criado_em   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_clientes_email (email),
  UNIQUE KEY uq_clientes_cpf (cpf),
  KEY ix_clientes_segmento (segmento)
);

CREATE TABLE enderecos (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  cliente_id  INT UNSIGNED NOT NULL,
  tipo        ENUM('entrega','cobranca') NOT NULL DEFAULT 'entrega',
  logradouro  VARCHAR(120) NOT NULL,
  cidade      VARCHAR(60) NOT NULL,
  uf          CHAR(2) NOT NULL,
  cep         CHAR(9) NOT NULL,
  KEY ix_enderecos_cidade (uf, cidade),
  CONSTRAINT fk_enderecos_cliente FOREIGN KEY (cliente_id) REFERENCES clientes (id) ON DELETE CASCADE
);

CREATE TABLE cupons (
  codigo      VARCHAR(20) PRIMARY KEY,
  desconto    DECIMAL(5,2) NOT NULL,
  valido_ate  DATE NOT NULL,
  ativo       BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT ck_cupons_desconto CHECK (desconto > 0 AND desconto <= 50)
);

CREATE TABLE pedidos (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  cliente_id    INT UNSIGNED NOT NULL,
  endereco_id   INT UNSIGNED NULL,
  cupom         VARCHAR(20) NULL,
  status        ENUM('aberto','pago','enviado','entregue','cancelado') NOT NULL DEFAULT 'aberto',
  total         DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT 'mantido pelos triggers de itens_pedido',
  criado_em     DATETIME NOT NULL,
  pago_em       DATETIME NULL,
  KEY ix_pedidos_cliente_data (cliente_id, criado_em),
  KEY ix_pedidos_status (status),
  CONSTRAINT fk_pedidos_cliente  FOREIGN KEY (cliente_id)  REFERENCES clientes (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pedidos_endereco FOREIGN KEY (endereco_id) REFERENCES enderecos (id) ON DELETE SET NULL,
  CONSTRAINT fk_pedidos_cupom    FOREIGN KEY (cupom)       REFERENCES cupons (codigo) ON UPDATE CASCADE
);

CREATE TABLE itens_pedido (
  pedido_id   INT UNSIGNED NOT NULL,
  linha       SMALLINT UNSIGNED NOT NULL,
  produto_id  INT UNSIGNED NOT NULL,
  quantidade  INT NOT NULL,
  preco_unit  DECIMAL(10,2) NOT NULL,
  subtotal    DECIMAL(12,2) AS (quantidade * preco_unit) VIRTUAL,
  PRIMARY KEY (pedido_id, linha),
  KEY ix_itens_produto (produto_id),
  CONSTRAINT fk_itens_pedido  FOREIGN KEY (pedido_id)  REFERENCES pedidos (id)  ON DELETE CASCADE,
  CONSTRAINT fk_itens_produto FOREIGN KEY (produto_id) REFERENCES produtos (id) ON DELETE RESTRICT,
  CONSTRAINT ck_itens_quantidade CHECK (quantidade > 0)
);

CREATE TABLE pagamentos (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  pedido_id   INT UNSIGNED NOT NULL,
  metodo      ENUM('pix','cartao','boleto') NOT NULL,
  valor       DECIMAL(12,2) NOT NULL,
  parcelas    TINYINT UNSIGNED NOT NULL DEFAULT 1,
  dados       JSON NULL COMMENT 'payload do gateway',
  pago_em     DATETIME NOT NULL,
  UNIQUE KEY uq_pagamentos_pedido (pedido_id),
  CONSTRAINT fk_pagamentos_pedido FOREIGN KEY (pedido_id) REFERENCES pedidos (id) ON DELETE CASCADE,
  CONSTRAINT ck_pagamentos_parcelas CHECK (parcelas BETWEEN 1 AND 12)
);

CREATE TABLE auditoria_precos (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  produto_id   INT UNSIGNED NOT NULL,
  preco_antes  DECIMAL(10,2) NOT NULL,
  preco_depois DECIMAL(10,2) NOT NULL,
  usuario      VARCHAR(80) NOT NULL,
  em           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_auditoria_produto (produto_id, em),
  CONSTRAINT fk_auditoria_produto FOREIGN KEY (produto_id) REFERENCES produtos (id) ON DELETE CASCADE
) COMMENT = 'Preenchida pelo trigger trg_produtos_preco_audit';

CREATE TABLE movimentos_estoque (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  produto_id  INT UNSIGNED NOT NULL,
  delta       INT NOT NULL,
  motivo      ENUM('venda','compra','ajuste','devolucao') NOT NULL,
  pedido_id   INT UNSIGNED NULL,
  em          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_mov_produto (produto_id, em),
  CONSTRAINT fk_mov_produto FOREIGN KEY (produto_id) REFERENCES produtos (id) ON DELETE CASCADE,
  CONSTRAINT fk_mov_pedido  FOREIGN KEY (pedido_id)  REFERENCES pedidos (id)  ON DELETE SET NULL
);

-- ---------------------------------------------------------------- functions
DELIMITER $$
CREATE FUNCTION fn_preco_com_desconto(p_preco DECIMAL(10,2), p_pct DECIMAL(5,2))
RETURNS DECIMAL(10,2) DETERMINISTIC
COMMENT 'Preço aplicando um percentual de desconto'
BEGIN
  RETURN ROUND(p_preco * (1 - IFNULL(p_pct, 0) / 100), 2);
END$$

CREATE FUNCTION fn_faixa_cliente(p_cliente INT UNSIGNED)
RETURNS VARCHAR(10) READS SQL DATA
COMMENT 'bronze/prata/ouro pelo total comprado'
BEGIN
  DECLARE v_total DECIMAL(14,2);
  SELECT IFNULL(SUM(total), 0) INTO v_total FROM pedidos
   WHERE cliente_id = p_cliente AND status <> 'cancelado';
  RETURN CASE WHEN v_total >= 20000 THEN 'ouro' WHEN v_total >= 5000 THEN 'prata' ELSE 'bronze' END;
END$$

-- ---------------------------------------------------------------- triggers
-- Total do pedido acompanha os itens.
CREATE TRIGGER trg_itens_ai AFTER INSERT ON itens_pedido FOR EACH ROW
BEGIN
  UPDATE pedidos SET total = total + NEW.quantidade * NEW.preco_unit WHERE id = NEW.pedido_id;
END$$

CREATE TRIGGER trg_itens_ad AFTER DELETE ON itens_pedido FOR EACH ROW
BEGIN
  UPDATE pedidos SET total = total - OLD.quantidade * OLD.preco_unit WHERE id = OLD.pedido_id;
END$$

-- Toda troca de preço fica registrada.
CREATE TRIGGER trg_produtos_preco_audit AFTER UPDATE ON produtos FOR EACH ROW
BEGIN
  IF NEW.preco <> OLD.preco THEN
    INSERT INTO auditoria_precos (produto_id, preco_antes, preco_depois, usuario)
    VALUES (NEW.id, OLD.preco, NEW.preco, CURRENT_USER());
  END IF;
END$$

-- Barra preço abaixo do custo (regra de negócio que um CHECK não expressa com mensagem própria).
CREATE TRIGGER trg_produtos_bu BEFORE UPDATE ON produtos FOR EACH ROW
BEGIN
  IF NEW.preco < NEW.custo THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'preço abaixo do custo';
  END IF;
END$$

-- ---------------------------------------------------------------- procedures
CREATE PROCEDURE sp_pagar_pedido(IN p_pedido INT UNSIGNED, IN p_metodo VARCHAR(10), IN p_parcelas TINYINT)
COMMENT 'Registra o pagamento, marca o pedido como pago e baixa o estoque'
BEGIN
  DECLARE v_total DECIMAL(12,2);
  DECLARE v_status VARCHAR(20);
  DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN ROLLBACK; RESIGNAL; END;

  START TRANSACTION;
  SELECT total, status INTO v_total, v_status FROM pedidos WHERE id = p_pedido FOR UPDATE;
  IF v_status IS NULL THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pedido não existe'; END IF;
  IF v_status <> 'aberto' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pedido não está aberto'; END IF;

  INSERT INTO pagamentos (pedido_id, metodo, valor, parcelas, dados, pago_em)
  VALUES (p_pedido, p_metodo, v_total, p_parcelas, JSON_OBJECT('origem', 'sp_pagar_pedido'), NOW());
  UPDATE pedidos SET status = 'pago', pago_em = NOW() WHERE id = p_pedido;
  UPDATE produtos p JOIN itens_pedido i ON i.produto_id = p.id
     SET p.estoque = GREATEST(p.estoque - i.quantidade, 0) WHERE i.pedido_id = p_pedido;
  INSERT INTO movimentos_estoque (produto_id, delta, motivo, pedido_id)
  SELECT produto_id, -quantidade, 'venda', pedido_id FROM itens_pedido WHERE pedido_id = p_pedido;
  COMMIT;
END$$

CREATE PROCEDURE sp_relatorio_vendas(IN p_ano INT, OUT p_total DECIMAL(14,2))
COMMENT 'Vendas por mês do ano (result set) e o total no parâmetro OUT'
BEGIN
  SELECT DATE_FORMAT(criado_em, '%Y-%m') AS mes, COUNT(*) AS pedidos, SUM(total) AS receita
    FROM pedidos WHERE YEAR(criado_em) = p_ano AND status <> 'cancelado'
   GROUP BY mes ORDER BY mes;
  SELECT IFNULL(SUM(total), 0) INTO p_total FROM pedidos
   WHERE YEAR(criado_em) = p_ano AND status <> 'cancelado';
END$$

CREATE PROCEDURE sp_reajustar_categoria(IN p_categoria INT UNSIGNED, IN p_pct DECIMAL(5,2))
COMMENT 'Reajusta os preços de uma categoria (dispara a auditoria)'
BEGIN
  UPDATE produtos SET preco = ROUND(preco * (1 + p_pct / 100), 2) WHERE categoria_id = p_categoria;
  SELECT ROW_COUNT() AS produtos_reajustados;
END$$

-- ---------------------------------------------------------------- event
CREATE EVENT ev_desativar_cupons_vencidos
  ON SCHEDULE EVERY 1 HOUR
  COMMENT 'Desliga cupons fora da validade'
  DO UPDATE cupons SET ativo = FALSE WHERE ativo AND valido_ate < CURRENT_DATE()$$
DELIMITER ;

-- ---------------------------------------------------------------- views
CREATE VIEW vw_receita_mensal AS
SELECT DATE_FORMAT(p.criado_em, '%Y-%m') AS mes,
       COUNT(DISTINCT p.id)              AS pedidos,
       SUM(p.total)                      AS receita,
       ROUND(AVG(p.total), 2)            AS ticket_medio
  FROM pedidos p
 WHERE p.status <> 'cancelado'
 GROUP BY mes;

CREATE VIEW vw_top_clientes AS
SELECT c.id, c.nome, c.segmento, COUNT(p.id) AS pedidos, SUM(p.total) AS total_comprado,
       fn_faixa_cliente(c.id) AS faixa
  FROM clientes c JOIN pedidos p ON p.cliente_id = c.id AND p.status <> 'cancelado'
 GROUP BY c.id, c.nome, c.segmento
 ORDER BY total_comprado DESC
 LIMIT 50;

CREATE VIEW vw_estoque_baixo AS
SELECT p.sku, p.nome, cat.nome AS categoria, p.estoque
  FROM produtos p JOIN categorias cat ON cat.id = p.categoria_id
 WHERE p.ativo AND p.estoque < 20;

-- ---------------------------------------------------------------- dados
INSERT INTO categorias (id, nome, pai_id, slug) VALUES
 (1,'Eletrônicos',NULL,'eletronicos'),(2,'Casa',NULL,'casa'),(3,'Esporte',NULL,'esporte'),
 (4,'Livros',NULL,'livros'),(5,'Celulares',1,'celulares'),(6,'Notebooks',1,'notebooks'),
 (7,'Áudio',1,'audio'),(8,'Cozinha',2,'cozinha'),(9,'Ciclismo',3,'ciclismo'),(10,'Ficção',4,'ficcao');

INSERT INTO cupons VALUES
 ('BEMVINDO10',10,'2027-12-31',TRUE),('FRETE5',5,'2027-06-30',TRUE),
 ('BLACK30',30,'2025-11-30',TRUE),('VIP15',15,'2027-12-31',TRUE);

INSERT INTO produtos (sku, nome, descricao, categoria_id, preco, custo, estoque, ativo, atributos)
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60)
SELECT CONCAT('SKU', LPAD(i, 7, '0')),
       CONCAT(ELT(1 + i % 6, 'Smartphone', 'Notebook', 'Fone', 'Panela', 'Bicicleta', 'Romance'), ' ',
              ELT(1 + i % 5, 'Pro', 'Max', 'Lite', 'Plus', 'Clássico'), ' ', i),
       CONCAT('Produto de demonstração número ', i, '. ', ELT(1 + i % 3, 'Garantia de 1 ano.', 'Frete grátis.', 'Edição limitada.')),
       ELT(1 + i % 6, 5, 6, 7, 8, 9, 10),
       ROUND(29.9 + (i * 137 % 4000) + (i % 10) * 0.9, 2),
       ROUND((29.9 + (i * 137 % 4000)) * 0.55, 2),
       (i * 53) % 180,
       i % 17 <> 0,
       JSON_OBJECT('cor', ELT(1 + i % 4, 'preto', 'branco', 'azul', 'vermelho'),
                   'peso_kg', ROUND(0.2 + (i % 30) / 7, 2),
                   'tags', JSON_ARRAY(ELT(1 + i % 3, 'novo', 'promo', 'top'), ELT(1 + i % 2, 'nacional', 'importado')))
  FROM n;

INSERT INTO clientes (nome, email, cpf, telefone, segmento, canais, nascimento, criado_em)
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300)
SELECT CONCAT(ELT(1 + i % 12, 'Ana', 'Bruno', 'Carla', 'Diego', 'Elena', 'Fábio', 'Gabriela', 'Hugo', 'Isabela', 'João', 'Larissa', 'Marcos'), ' ',
              ELT(1 + (i DIV 12) % 10, 'Silva', 'Souza', 'Oliveira', 'Santos', 'Lima', 'Costa', 'Pereira', 'Almeida', 'Rocha', 'Nunes')),
       CONCAT('cliente', i, '@exemplo.com.br'),
       IF(i % 9 = 0, NULL, CONCAT(LPAD(i * 7 % 1000, 3, '0'), '.', LPAD(i * 13 % 1000, 3, '0'), '.', LPAD(i * 17 % 1000, 3, '0'), '-', LPAD(i % 100, 2, '0'))),
       IF(i % 4 = 0, NULL, CONCAT('(', 11 + i % 80, ') 9', LPAD(i * 7919 % 100000000, 8, '0'))),
       ELT(1 + IF(i % 20 = 0, 2, i % 2), 'varejo', 'atacado', 'vip'),
       ELT(1 + i % 4, 'email', 'email,sms', 'email,whatsapp', 'sms,whatsapp'),
       DATE_SUB('2006-01-01', INTERVAL (i * 97) % 15000 DAY),
       DATE_SUB('2026-11-30', INTERVAL (i * 3) % 900 DAY)
  FROM n;

INSERT INTO enderecos (cliente_id, tipo, logradouro, cidade, uf, cep)
SELECT id, 'entrega', CONCAT('Rua ', ELT(1 + id % 6, 'das Flores', 'Sete de Setembro', 'XV de Novembro', 'do Comércio', 'Bahia', 'Amazonas'), ', ', 10 + id * 7 % 900),
       ELT(1 + id % 6, 'São Paulo', 'Recife', 'Curitiba', 'Porto Alegre', 'Salvador', 'Belo Horizonte'),
       ELT(1 + id % 6, 'SP', 'PE', 'PR', 'RS', 'BA', 'MG'),
       CONCAT(LPAD(id * 37 % 100000, 5, '0'), '-', LPAD(id % 1000, 3, '0'))
  FROM clientes;
INSERT INTO enderecos (cliente_id, tipo, logradouro, cidade, uf, cep)
SELECT id, 'cobranca', CONCAT('Av. Paulista, ', 1000 + id), 'São Paulo', 'SP', '01310-100'
  FROM clientes WHERE segmento <> 'varejo';

INSERT INTO pedidos (cliente_id, endereco_id, cupom, status, criado_em)
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2500)
SELECT 1 + (i * 7919) % 300,
       NULL,
       CASE WHEN i % 11 = 0 THEN 'BEMVINDO10' WHEN i % 29 = 0 THEN 'VIP15' END,
       ELT(1 + (i * 31) % 20 DIV 4, 'entregue', 'entregue', 'enviado', 'pago', 'cancelado'),
       DATE_SUB('2026-12-01 18:00:00', INTERVAL (i * 6151) % 1051200 MINUTE)
  FROM n;
UPDATE pedidos p JOIN enderecos e ON e.cliente_id = p.cliente_id AND e.tipo = 'entrega' SET p.endereco_id = e.id;
UPDATE pedidos SET status = 'aberto' WHERE id % 37 = 0;

-- Itens: 1 a 4 linhas por pedido; o trigger trg_itens_ai soma o total.
-- (Monta numa temporária: o trigger atualiza `pedidos`, que o INSERT…SELECT não pode ler junto.)
CREATE TEMPORARY TABLE tmp_itens AS
WITH RECURSIVE l(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM l WHERE n < 4)
SELECT p.id AS pedido_id, l.n AS linha, 1 + (p.id * 13 + l.n * 7) % 60 AS produto_id, 1 + (p.id + l.n) % 3 AS quantidade,
       (SELECT fn_preco_com_desconto(pr.preco, c.desconto) FROM produtos pr LEFT JOIN cupons c ON c.codigo = p.cupom
         WHERE pr.id = 1 + (p.id * 13 + l.n * 7) % 60) AS preco_unit
  FROM pedidos p JOIN l ON l.n <= 1 + p.id % 4;
INSERT INTO itens_pedido (pedido_id, linha, produto_id, quantidade, preco_unit)
SELECT pedido_id, linha, produto_id, quantidade, preco_unit FROM tmp_itens;
DROP TEMPORARY TABLE tmp_itens;

INSERT INTO pagamentos (pedido_id, metodo, valor, parcelas, dados, pago_em)
SELECT id, ELT(1 + id % 3, 'pix', 'cartao', 'boleto'), total, IF(id % 3 = 1, 1 + id % 10, 1),
       JSON_OBJECT('gateway', ELT(1 + id % 2, 'pagbr', 'paymundi'), 'nsu', LPAD(id * 104729 % 1000000, 6, '0')),
       DATE_ADD(criado_em, INTERVAL 30 + id % 600 MINUTE)
  FROM pedidos WHERE status IN ('pago', 'enviado', 'entregue');
UPDATE pedidos p JOIN pagamentos g ON g.pedido_id = p.id SET p.pago_em = g.pago_em;

INSERT INTO movimentos_estoque (produto_id, delta, motivo, pedido_id, em)
SELECT i.produto_id, -i.quantidade, 'venda', i.pedido_id, p.criado_em
  FROM itens_pedido i JOIN pedidos p ON p.id = i.pedido_id WHERE p.status <> 'cancelado' AND p.id % 5 = 0;
INSERT INTO movimentos_estoque (produto_id, delta, motivo, em)
SELECT id, 50 + id % 40, 'compra', '2026-10-01 09:00:00' FROM produtos;

-- Alguns reajustes de preço para a auditoria ter histórico (dispara trg_produtos_preco_audit).
UPDATE produtos SET preco = ROUND(preco * 1.08, 2) WHERE categoria_id = 5;
UPDATE produtos SET preco = ROUND(preco * 0.95, 2) WHERE categoria_id = 8 AND id % 2 = 0;

ANALYZE TABLE categorias, produtos, clientes, enderecos, cupons, pedidos, itens_pedido, pagamentos,
              auditoria_precos, movimentos_estoque;
