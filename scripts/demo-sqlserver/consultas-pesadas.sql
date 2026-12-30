-- Rode no belt.ran (banco demo_planos) com «Plano estimado» e «Plano real».

-- 1) Receita por região/categoria/mês, ranking e acumulado (joins largos, agregação, sort, janelas)
WITH vendas AS (
  SELECT r.nome AS regiao, cat.nome AS categoria, EOMONTH(p.criado_em) AS mes,
         SUM(i.quantidade * i.preco_unit * (1 - i.desconto/100)) AS receita, COUNT(DISTINCT p.id) AS pedidos
  FROM dbo.itens_pedido i
  JOIN dbo.pedidos p ON p.id = i.pedido_id
  JOIN dbo.clientes c ON c.id = p.cliente_id
  JOIN dbo.regioes r ON r.id = c.regiao_id
  JOIN dbo.produtos pr ON pr.id = i.produto_id
  JOIN dbo.categorias cat ON cat.id = pr.categoria_id
  WHERE p.status <> 'cancelado' AND p.criado_em >= DATEADD(YEAR,-1,SYSDATETIME())
  GROUP BY r.nome, cat.nome, EOMONTH(p.criado_em))
SELECT *, RANK() OVER (PARTITION BY mes ORDER BY receita DESC) AS rk,
       SUM(receita) OVER (PARTITION BY regiao, categoria ORDER BY mes ROWS UNBOUNDED PRECEDING) AS acumulado
FROM vendas ORDER BY mes, rk;

-- 2) Clientes que gastam acima da média do próprio segmento, com nota média e saldo de pagamentos (subconsultas correlacionadas, sem índice)
SELECT c.id, c.nome, c.segmento, t.gasto,
       (SELECT AVG(CAST(a.nota AS FLOAT)) FROM dbo.avaliacoes a WHERE a.cliente_id = c.id) AS nota_media,
       (SELECT SUM(pg.valor) FROM dbo.pagamentos pg JOIN dbo.pedidos p2 ON p2.id = pg.pedido_id WHERE p2.cliente_id = c.id) AS pago
FROM dbo.clientes c
CROSS APPLY (SELECT SUM(i.quantidade*i.preco_unit) gasto FROM dbo.pedidos p JOIN dbo.itens_pedido i ON i.pedido_id = p.id WHERE p.cliente_id = c.id) t
WHERE t.gasto > (SELECT AVG(x.g) FROM (SELECT SUM(i.quantidade*i.preco_unit) g FROM dbo.clientes c2 JOIN dbo.pedidos p ON p.cliente_id=c2.id JOIN dbo.itens_pedido i ON i.pedido_id=p.id WHERE c2.segmento=c.segmento GROUP BY c2.id) x)
ORDER BY t.gasto DESC;

-- 3) Giro de estoque vs. vendas por produto (UNION, EXISTS, filtro por data sem índice, sort grande)
SELECT pr.sku, v.vendido, m.saldo, a.nota
FROM dbo.produtos pr
LEFT JOIN (SELECT produto_id, SUM(quantidade) vendido FROM dbo.itens_pedido GROUP BY produto_id) v ON v.produto_id = pr.id
LEFT JOIN (SELECT produto_id, SUM(delta) saldo FROM dbo.movimentos_estoque WHERE ocorrido_em > DATEADD(MONTH,-6,SYSDATETIME()) GROUP BY produto_id) m ON m.produto_id = pr.id
LEFT JOIN (SELECT produto_id, AVG(nota*1.0) nota FROM dbo.avaliacoes GROUP BY produto_id) a ON a.produto_id = pr.id
WHERE EXISTS (SELECT 1 FROM dbo.pagamentos pg JOIN dbo.pedidos p ON p.id = pg.pedido_id JOIN dbo.itens_pedido i ON i.pedido_id = p.id WHERE i.produto_id = pr.id AND pg.metodo = 'pix')
ORDER BY v.vendido DESC, m.saldo;
