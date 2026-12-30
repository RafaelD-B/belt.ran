-- demo_loja: pequena loja (clientes, produtos, pedidos, itens) + view de receita mensal.
select setseed(0.42);

create table clientes (
  id         serial primary key,
  nome       text not null,
  email      text not null unique,
  cidade     text,
  estado     char(2),
  criado_em  timestamptz not null default now()
);
create table produtos (
  id         serial primary key,
  nome       text not null,
  categoria  text not null,
  preco      numeric(10,2) not null check (preco > 0),
  ativo      boolean not null default true
);
create table pedidos (
  id          serial primary key,
  cliente_id  int not null references clientes(id),
  status      text not null check (status in ('pendente','pago','enviado','entregue','cancelado')),
  canal       text not null,
  criado_em   timestamptz not null,
  total       numeric(12,2) not null default 0
);
create table itens_pedido (
  pedido_id   int not null references pedidos(id) on delete cascade,
  produto_id  int not null references produtos(id),
  quantidade  int not null check (quantidade > 0),
  preco_unit  numeric(10,2) not null,
  primary key (pedido_id, produto_id)
);
create index pedidos_cliente_idx on pedidos (cliente_id);
create index pedidos_criado_idx  on pedidos (criado_em);
comment on table pedidos is 'Pedidos da loja; total = soma dos itens.';

insert into clientes (nome, email, cidade, estado, criado_em)
select
  (array['Ana','Bruno','Carla','Diego','Elena','Fábio','Gabriela','Hugo','Inês','João','Karina','Lucas','Mariana','Nuno','Olívia','Paulo','Rita','Sérgio','Tânia','Vítor'])[1 + floor(random()*20)::int]
  || ' ' ||
  (array['Silva','Souza','Lima','Costa','Rocha','Alves','Pereira','Ribeiro','Carvalho','Gomes'])[1 + floor(random()*10)::int],
  'cliente' || g || '@exemplo.com',
  split_part(c, '|', 1), split_part(c, '|', 2),
  now() - (random() * 700 || ' days')::interval
from generate_series(1, 300) g,
     lateral (select (array['São Paulo|SP','Rio de Janeiro|RJ','Belo Horizonte|MG','Curitiba|PR','Porto Alegre|RS','Salvador|BA','Recife|PE','Brasília|DF'])[1 + floor(random()*8)::int] c) x;

insert into produtos (nome, categoria, preco)
select cat || ' ' || n, cat, round((10 + random() * 490)::numeric, 2)
from unnest(array['Camiseta','Caneca','Mochila','Fone','Teclado','Caderno','Garrafa','Mouse']) cat,
     generate_series(1, 5) n;

insert into pedidos (cliente_id, status, canal, criado_em)
select 1 + floor(random()*300)::int,
       (array['pago','pago','pago','enviado','entregue','entregue','cancelado','pendente'])[1 + floor(random()*8)::int],
       (array['site','app','loja','marketplace'])[1 + floor(random()*4)::int],
       now() - (random() * 365 || ' days')::interval
from generate_series(1, 1500);

insert into itens_pedido (pedido_id, produto_id, quantidade, preco_unit)
select p.id, pr.id, 1 + floor(random()*3)::int, pr.preco
from pedidos p
cross join lateral (select id, preco from produtos order by random() limit (1 + (p.id % 4))) pr;

update pedidos p set total = coalesce((select sum(quantidade * preco_unit) from itens_pedido i where i.pedido_id = p.id), 0);

create view vw_receita_mensal as
select date_trunc('month', criado_em)::date as mes, count(*) as pedidos, sum(total) as receita
from pedidos where status <> 'cancelado' group by 1 order by 1;

analyze;
