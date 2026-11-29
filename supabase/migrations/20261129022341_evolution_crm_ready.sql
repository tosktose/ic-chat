-- O cliente web só avança sobre um evento depois da sincronização no CRM.
alter table ic_chat.whatsapp_events add column if not exists crm_saved_at timestamptz;

-- Eventos da versão anterior já eram exibidos no navegador; preserve o cursor histórico.
update ic_chat.whatsapp_events set crm_saved_at = created_at where crm_saved_at is null;
