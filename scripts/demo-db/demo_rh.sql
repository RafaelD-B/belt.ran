-- demo_rh: recursos humanos, com colunas SENSÍVEIS (cpf, email, salário) para demonstrar a máscara do agente.
-- Dados 100% fictícios.
select setseed(0.43);

create table departamentos (id serial primary key, nome text not null unique, centro_custo text not null);
create table cargos (id serial primary key, titulo text not null unique, faixa_min numeric(10,2), faixa_max numeric(10,2));
create table funcionarios (
  id             serial primary key,
  nome           text not null,
  email          text not null unique,
  cpf            text not null unique,
  salario        numeric(10,2) not null,
  data_admissao  date not null,
  departamento_id int not null references departamentos(id),
  cargo_id        int not null references cargos(id),
  gestor_id       int references funcionarios(id),
  ativo           boolean not null default true
);
create table ferias (
  id              serial primary key,
  funcionario_id  int not null references funcionarios(id),
  inicio          date not null,
  fim             date not null,
  check (fim >= inicio)
);
comment on column funcionarios.cpf     is 'Fictício. Sensível: o agente recebe mascarado.';
comment on column funcionarios.salario is 'Sensível.';

insert into departamentos (nome, centro_custo) values
 ('Engenharia','CC-100'),('Produto','CC-110'),('Dados','CC-120'),('Comercial','CC-200'),
 ('Atendimento','CC-210'),('Financeiro','CC-300'),('Pessoas','CC-310'),('Jurídico','CC-320');
insert into cargos (titulo, faixa_min, faixa_max) values
 ('Estagiário',2000,3000),('Analista Jr',4000,6500),('Analista Pl',6500,10000),('Analista Sr',10000,15000),
 ('Coordenador',14000,20000),('Gerente',18000,28000);

insert into funcionarios (nome, email, cpf, salario, data_admissao, departamento_id, cargo_id)
select
  n.nome, 'func' || g || '@empresa.exemplo',
  lpad((100000000 + g * 7919)::text, 9, '0')::text || lpad((g % 97)::text, 2, '0'),
  round((c.faixa_min + random() * (c.faixa_max - c.faixa_min))::numeric, 2),
  current_date - (random() * 3000)::int,
  1 + floor(random()*8)::int, c.id
from generate_series(1, 80) g
cross join lateral (select
   (array['Ana','Bruno','Carla','Diego','Elena','Fábio','Gabriela','Hugo','Inês','João','Karina','Lucas'])[1 + floor(random()*12)::int] || ' ' ||
   (array['Martins','Teixeira','Barros','Moreira','Nunes','Dias','Freitas','Araújo'])[1 + floor(random()*8)::int] as nome) n
cross join lateral (select id, faixa_min, faixa_max from cargos order by random() limit 1) c;

-- gestor: alguém de cargo superior (aqui, simplificado: um dos 10 primeiros)
update funcionarios set gestor_id = 1 + (id % 10) where id > 10;

insert into ferias (funcionario_id, inicio, fim)
select f.id, d, d + (7 + floor(random()*14))::int
from funcionarios f, lateral (select current_date + (random()*300)::int - 100 as d) x
where f.id % 3 = 0;

analyze;
