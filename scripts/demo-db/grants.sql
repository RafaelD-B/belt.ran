-- Concede leitura ao demo_ro no banco ATUAL (psql -d <banco> -f grants.sql).
do $$
declare s text;
begin
  execute format('grant connect on database %I to demo_ro', current_database());
  for s in select nspname from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema' loop
    execute format('grant usage on schema %I to demo_ro', s);
    execute format('grant select on all tables in schema %I to demo_ro', s);
    execute format('alter default privileges in schema %I grant select on tables to demo_ro', s);
  end loop;
end $$;
