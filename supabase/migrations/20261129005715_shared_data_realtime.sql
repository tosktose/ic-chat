-- Permite que web e Windows recebam atualizações das tabelas do próprio tenant.
-- A autorização continua sendo aplicada pelas políticas RLS de cada tabela.
do $$
declare
  table_name text;
begin
  foreach table_name in array array['contacts', 'conversations', 'messages', 'deals', 'appointments', 'company_settings'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'ic_chat' and tablename = table_name
    ) then
      execute format('alter publication supabase_realtime add table ic_chat.%I', table_name);
    end if;
  end loop;
end $$;
