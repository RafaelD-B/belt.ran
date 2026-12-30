-- Papel SÓ-LEITURA do demo: o mesmo login enxerga os três bancos demo_* (cenário de um Gate que
-- precisa trocar de banco no mesmo servidor). Senha de demonstração, não use fora do ambiente local.
do $$
begin
  if not exists (select from pg_roles where rolname = 'demo_ro') then
    create role demo_ro login password 'demo_ro' nosuperuser nocreatedb nocreaterole;
  end if;
end $$;
alter role demo_ro set default_transaction_read_only = on;
