-- Controla o processamento idempotente dos eventos recebidos pela Evolution API.
alter table ic_chat.whatsapp_events
  add column if not exists ai_claimed_at timestamptz,
  add column if not exists ai_processed_at timestamptz,
  add column if not exists ai_error text;

create index if not exists whatsapp_events_pending_ai_idx
  on ic_chat.whatsapp_events (tenant_id, id)
  where ai_processed_at is null;

-- O índice parcial antigo não serve como alvo de ON CONFLICT no PostgREST.
-- Uma constraint completa mantém os NULLs permitidos e deixa o ID do provedor idempotente.
create unique index if not exists messages_tenant_provider_id_uidx
  on ic_chat.messages (tenant_id, provider_message_id);
