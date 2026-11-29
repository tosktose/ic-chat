-- Estado privado de webhooks e fila de mensagens recebidas da Evolution API.
create table if not exists ic_chat.whatsapp_webhook_keys (
  tenant_id uuid primary key references ic_chat.tenants(id) on delete cascade,
  token uuid not null unique default gen_random_uuid(),
  created_at timestamptz not null default now()
);

create table if not exists ic_chat.whatsapp_events (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references ic_chat.tenants(id) on delete cascade,
  provider_message_id text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, provider_message_id)
);
create index if not exists whatsapp_events_tenant_id_idx on ic_chat.whatsapp_events(tenant_id, id);
alter table ic_chat.whatsapp_webhook_keys enable row level security;
alter table ic_chat.whatsapp_events enable row level security;
revoke all on ic_chat.whatsapp_webhook_keys, ic_chat.whatsapp_events from public, anon, authenticated;
grant all on ic_chat.whatsapp_webhook_keys, ic_chat.whatsapp_events to service_role;
grant usage, select on sequence ic_chat.whatsapp_events_id_seq to service_role;
