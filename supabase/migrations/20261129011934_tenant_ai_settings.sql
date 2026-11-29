-- Preferências do assistente pertencem à empresa e sincronizam entre web e Windows.
create table if not exists ic_chat.tenant_ai_settings (
  tenant_id uuid primary key references ic_chat.tenants(id) on delete cascade,
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  updated_at timestamptz not null default now()
);

alter table ic_chat.tenant_ai_settings enable row level security;
revoke all on ic_chat.tenant_ai_settings from public, anon;
grant select, insert, update on ic_chat.tenant_ai_settings to authenticated;
grant all on ic_chat.tenant_ai_settings to service_role;

create policy tenant_ai_settings_member_read on ic_chat.tenant_ai_settings
  for select to authenticated
  using (ic_chat.is_tenant_member(tenant_id) and ic_chat.has_active_access(tenant_id));

create policy tenant_ai_settings_manager_insert on ic_chat.tenant_ai_settings
  for insert to authenticated
  with check (ic_chat.has_active_access(tenant_id) and exists (
    select 1 from ic_chat.tenant_members m
    where m.tenant_id = tenant_ai_settings.tenant_id and m.user_id = (select auth.uid()) and m.role in ('owner', 'manager')
  ));

create policy tenant_ai_settings_manager_update on ic_chat.tenant_ai_settings
  for update to authenticated
  using (ic_chat.has_active_access(tenant_id) and exists (
    select 1 from ic_chat.tenant_members m
    where m.tenant_id = tenant_ai_settings.tenant_id and m.user_id = (select auth.uid()) and m.role in ('owner', 'manager')
  ))
  with check (ic_chat.has_active_access(tenant_id) and exists (
    select 1 from ic_chat.tenant_members m
    where m.tenant_id = tenant_ai_settings.tenant_id and m.user_id = (select auth.uid()) and m.role in ('owner', 'manager')
  ));

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'ic_chat' and tablename = 'tenant_ai_settings'
  ) then
    alter publication supabase_realtime add table ic_chat.tenant_ai_settings;
  end if;
end $$;
