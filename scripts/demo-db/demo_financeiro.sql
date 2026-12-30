-- demo_financeiro: DOIS schemas (contabil e tesouraria) — mostra navegar por schemas além do public.
select setseed(0.44);

create schema contabil;
create schema tesouraria;

create table contabil.plano_contas (
  codigo text primary key, nome text not null, tipo text not null check (tipo in ('ativo','passivo','receita','despesa'))
);
create table contabil.lancamentos (
  id bigserial primary key,
  conta text not null references contabil.plano_contas(codigo),
  data date not null,
  valor numeric(14,2) not null,
  historico text
);
create table tesouraria.contas_bancarias (
  id serial primary key, banco text not null, agencia text not null, numero text not null, saldo numeric(14,2) not null
);
create table tesouraria.movimentos (
  id bigserial primary key,
  conta_id int not null references tesouraria.contas_bancarias(id),
  data date not null,
  tipo text not null check (tipo in ('entrada','saida','tarifa','rendimento')),
  valor numeric(14,2) not null
);
create index lanc_data_idx on contabil.lancamentos (data);

insert into contabil.plano_contas values
 ('1.1','Caixa e bancos','ativo'),('1.2','Contas a receber','ativo'),('1.3','Estoques','ativo'),
 ('2.1','Fornecedores','passivo'),('2.2','Impostos a pagar','passivo'),('2.3','Salários a pagar','passivo'),
 ('3.1','Receita de vendas','receita'),('3.2','Receita de serviços','receita'),
 ('4.1','Custo das mercadorias','despesa'),('4.2','Salários','despesa'),('4.3','Aluguel','despesa'),('4.4','Marketing','despesa');

insert into contabil.lancamentos (conta, data, valor, historico)
select (select codigo from contabil.plano_contas order by random() limit 1),
       current_date - (random() * 365)::int,
       round(((random() * 9000) + 50)::numeric, 2),
       (array['Pagamento fornecedor','Recebimento cliente','Folha de pagamento','Aluguel do mês','Campanha','Imposto'])[1 + floor(random()*6)::int]
from generate_series(1, 2000);

insert into tesouraria.contas_bancarias (banco, agencia, numero, saldo) values
 ('Banco A','0001','12345-6',184200.50),('Banco B','0420','98765-4',52310.00),('Banco C','1234','55555-0',9980.75);

insert into tesouraria.movimentos (conta_id, data, tipo, valor)
select 1 + floor(random()*3)::int, current_date - (random() * 180)::int,
       (array['entrada','entrada','saida','saida','tarifa','rendimento'])[1 + floor(random()*6)::int],
       round(((random() * 5000) + 5)::numeric, 2)
from generate_series(1, 1500);

analyze;
