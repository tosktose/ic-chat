-- Mantém a lista da equipe atualizada entre web e Windows.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'ic_chat' and tablename = 'tenant_members'
  ) then
    alter publication supabase_realtime add table ic_chat.tenant_members;
  end if;
end $$;
