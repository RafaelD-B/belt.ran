-- Dados falsos para exercitar planos de execução longos no SQL Server.
-- Índices omitidos de propósito (varreduras, key lookups, sorts, spills, paralelismo).
IF DB_ID('demo_planos') IS NOT NULL BEGIN ALTER DATABASE demo_planos SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE demo_planos; END
GO
CREATE DATABASE demo_planos;
GO
USE demo_planos;
GO
SET NOCOUNT ON;
CREATE TABLE dbo.regioes (id INT PRIMARY KEY, nome NVARCHAR(40), pais NVARCHAR(40));
CREATE TABLE dbo.categorias (id INT PRIMARY KEY, nome NVARCHAR(60), pai_id INT NULL);
CREATE TABLE dbo.clientes (id INT IDENTITY PRIMARY KEY, nome NVARCHAR(80), email NVARCHAR(120), regiao_id INT, segmento CHAR(1), criado_em DATETIME2, ativo BIT);
CREATE TABLE dbo.produtos (id INT IDENTITY PRIMARY KEY, sku VARCHAR(20), nome NVARCHAR(100), categoria_id INT, preco DECIMAL(10,2), custo DECIMAL(10,2));
CREATE TABLE dbo.pedidos (id INT IDENTITY PRIMARY KEY, cliente_id INT, criado_em DATETIME2, status VARCHAR(12), canal VARCHAR(10), frete DECIMAL(8,2));
CREATE TABLE dbo.itens_pedido (id BIGINT IDENTITY PRIMARY KEY, pedido_id INT, produto_id INT, quantidade INT, preco_unit DECIMAL(10,2), desconto DECIMAL(5,2));
CREATE TABLE dbo.pagamentos (id INT IDENTITY PRIMARY KEY, pedido_id INT, metodo VARCHAR(12), valor DECIMAL(12,2), pago_em DATETIME2);
CREATE TABLE dbo.avaliacoes (id INT IDENTITY PRIMARY KEY, produto_id INT, cliente_id INT, nota TINYINT, comentario NVARCHAR(400), criado_em DATETIME2);
CREATE TABLE dbo.movimentos_estoque (id BIGINT IDENTITY PRIMARY KEY, produto_id INT, delta INT, motivo VARCHAR(20), ocorrido_em DATETIME2);

INSERT dbo.regioes VALUES (1,N'Sudeste',N'Brasil'),(2,N'Sul',N'Brasil'),(3,N'Nordeste',N'Brasil'),(4,N'Norte',N'Brasil'),(5,N'Centro-Oeste',N'Brasil'),(6,N'Lisboa',N'Portugal'),(7,N'Porto',N'Portugal'),(8,N'Buenos Aires',N'Argentina');

;WITH n AS (SELECT TOP 60 ROW_NUMBER() OVER (ORDER BY (SELECT 1)) i FROM sys.all_objects)
INSERT dbo.categorias SELECT i, CONCAT(N'Categoria ', i), CASE WHEN i>10 THEN (i-1)%10+1 END FROM n;

;WITH n AS (SELECT TOP 100000 ROW_NUMBER() OVER (ORDER BY (SELECT 1)) i FROM sys.all_objects a CROSS JOIN sys.all_objects b)
INSERT dbo.clientes SELECT CONCAT(N'Cliente ', i), CONCAT('cliente', i, '@exemplo.com'), i%8+1, CHAR(65+i%5),
  DATEADD(MINUTE, -ABS(CHECKSUM(NEWID()))%1051200, SYSDATETIME()), IIF(i%13=0,0,1) FROM n;

;WITH n AS (SELECT TOP 20000 ROW_NUMBER() OVER (ORDER BY (SELECT 1)) i FROM sys.all_objects a CROSS JOIN sys.all_objects b)
INSERT dbo.produtos SELECT CONCAT('SKU-', RIGHT('000000'+CAST(i AS VARCHAR),6)), CONCAT(N'Produto ', i), i%60+1,
  CAST(10+ABS(CHECKSUM(NEWID()))%99000/100.0 AS DECIMAL(10,2)), CAST(5+ABS(CHECKSUM(NEWID()))%50000/100.0 AS DECIMAL(10,2)) FROM n;

;WITH n AS (SELECT TOP 1000000 ROW_NUMBER() OVER (ORDER BY (SELECT 1)) i FROM sys.all_objects a CROSS JOIN sys.all_objects b CROSS JOIN sys.all_objects c)
INSERT dbo.pedidos SELECT 1+ABS(CHECKSUM(NEWID()))%100000, DATEADD(MINUTE, -ABS(CHECKSUM(NEWID()))%1051200, SYSDATETIME()),
  CHOOSE(1+ABS(CHECKSUM(NEWID()))%5,'novo','pago','enviado','entregue','cancelado'), CHOOSE(1+ABS(CHECKSUM(NEWID()))%3,'web','app','loja'),
  CAST(ABS(CHECKSUM(NEWID()))%4000/100.0 AS DECIMAL(8,2)) FROM n;

;WITH n AS (SELECT TOP 4000000 ROW_NUMBER() OVER (ORDER BY (SELECT 1)) i FROM sys.all_objects a CROSS JOIN sys.all_objects b CROSS JOIN sys.all_objects c)
INSERT dbo.itens_pedido SELECT 1+ABS(CHECKSUM(NEWID()))%1000000, 1+ABS(CHECKSUM(NEWID()))%20000, 1+ABS(CHECKSUM(NEWID()))%5,
  CAST(10+ABS(CHECKSUM(NEWID()))%99000/100.0 AS DECIMAL(10,2)), CAST(ABS(CHECKSUM(NEWID()))%30 AS DECIMAL(5,2)) FROM n;

;WITH n AS (SELECT TOP 900000 ROW_NUMBER() OVER (ORDER BY (SELECT 1)) i FROM sys.all_objects a CROSS JOIN sys.all_objects b CROSS JOIN sys.all_objects c)
INSERT dbo.pagamentos SELECT 1+ABS(CHECKSUM(NEWID()))%1000000, CHOOSE(1+ABS(CHECKSUM(NEWID()))%4,'pix','cartao','boleto','saldo'),
  CAST(20+ABS(CHECKSUM(NEWID()))%2000000/100.0 AS DECIMAL(12,2)), DATEADD(MINUTE, -ABS(CHECKSUM(NEWID()))%1051200, SYSDATETIME()) FROM n;

;WITH n AS (SELECT TOP 500000 ROW_NUMBER() OVER (ORDER BY (SELECT 1)) i FROM sys.all_objects a CROSS JOIN sys.all_objects b CROSS JOIN sys.all_objects c)
INSERT dbo.avaliacoes SELECT 1+ABS(CHECKSUM(NEWID()))%20000, 1+ABS(CHECKSUM(NEWID()))%100000, 1+ABS(CHECKSUM(NEWID()))%5,
  REPLICATE(N'texto ', 1+ABS(CHECKSUM(NEWID()))%60), DATEADD(MINUTE, -ABS(CHECKSUM(NEWID()))%1051200, SYSDATETIME()) FROM n;

;WITH n AS (SELECT TOP 1500000 ROW_NUMBER() OVER (ORDER BY (SELECT 1)) i FROM sys.all_objects a CROSS JOIN sys.all_objects b CROSS JOIN sys.all_objects c)
INSERT dbo.movimentos_estoque SELECT 1+ABS(CHECKSUM(NEWID()))%20000, ABS(CHECKSUM(NEWID()))%200-100,
  CHOOSE(1+ABS(CHECKSUM(NEWID()))%4,'venda','compra','ajuste','devolucao'), DATEADD(MINUTE, -ABS(CHECKSUM(NEWID()))%1051200, SYSDATETIME()) FROM n;

-- Alguns índices (o resto fica sem, de propósito)
CREATE INDEX ix_pedidos_cliente ON dbo.pedidos(cliente_id);
CREATE INDEX ix_itens_produto ON dbo.itens_pedido(produto_id) INCLUDE (quantidade);
CREATE INDEX ix_clientes_regiao ON dbo.clientes(regiao_id);
GO
SELECT 'clientes' t, COUNT(*) n FROM dbo.clientes UNION ALL SELECT 'produtos',COUNT(*) FROM dbo.produtos UNION ALL SELECT 'pedidos',COUNT(*) FROM dbo.pedidos
UNION ALL SELECT 'itens_pedido',COUNT(*) FROM dbo.itens_pedido UNION ALL SELECT 'pagamentos',COUNT(*) FROM dbo.pagamentos
UNION ALL SELECT 'avaliacoes',COUNT(*) FROM dbo.avaliacoes UNION ALL SELECT 'movimentos_estoque',COUNT(*) FROM dbo.movimentos_estoque;
