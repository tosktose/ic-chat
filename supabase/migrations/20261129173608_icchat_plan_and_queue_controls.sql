create or replace function ic_chat.admin_payment_totals()
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if not ic_chat.is_platform_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object(
      'received', coalesce(sum(p.amount) filter (where p.status = 'approved' and p.paid_at >= date_trunc('month', now(), 'America/Sao_Paulo')), 0),
      'approved', count(*) filter (where p.status = 'approved' and p.paid_at >= date_trunc('month', now(), 'America/Sao_Paulo')),
      'pending', count(*) filter (where p.status = 'pending')
    ) from ic_chat.payments p
  );
end;
$$;
revoke all on function ic_chat.admin_payment_totals() from public, anon;
grant execute on function ic_chat.admin_payment_totals() to authenticated;

create policy icchat_conversation_assignment_read on ic_chat.conversations
as restrictive for select to authenticated using (
  coalesce(assigned_to::text, nullif(extra->>'assignee', '')) is null
  or coalesce(assigned_to::text, nullif(extra->>'assignee', '')) = (select auth.uid())::text
  or exists (select 1 from ic_chat.tenant_members m
    where m.tenant_id = conversations.tenant_id and m.user_id = (select auth.uid()) and m.role in ('owner', 'manager'))
);
create policy icchat_message_parent_read on ic_chat.messages
as restrictive for select to authenticated using (
  exists (select 1 from ic_chat.conversations c where c.tenant_id = messages.tenant_id and c.id = messages.conversation_id)
);
create policy icchat_message_parent_insert on ic_chat.messages
as restrictive for insert to authenticated with check (
  exists (select 1 from ic_chat.conversations c where c.tenant_id = messages.tenant_id and c.id = messages.conversation_id)
);
create policy icchat_messages_parent_update on ic_chat.messages
as restrictive for update to authenticated using (
  exists (select 1 from ic_chat.conversations c where c.tenant_id = messages.tenant_id and c.id = messages.conversation_id)
) with check (
  exists (select 1 from ic_chat.conversations c where c.tenant_id = messages.tenant_id and c.id = messages.conversation_id)
);
create policy icchat_ai_settings_plan_insert on ic_chat.tenant_ai_settings
as restrictive for insert to authenticated with check (
  exists (select 1 from ic_chat.subscriptions s where s.tenant_id = tenant_ai_settings.tenant_id
    and (s.status = 'trialing' or (s.status = 'active' and s.plan in ('pro','business'))))
);
create policy icchat_ai_settings_plan_update on ic_chat.tenant_ai_settings
as restrictive for update to authenticated using (
  exists (select 1 from ic_chat.subscriptions s where s.tenant_id = tenant_ai_settings.tenant_id
    and (s.status = 'trialing' or (s.status = 'active' and s.plan in ('pro','business'))))
) with check (
  exists (select 1 from ic_chat.subscriptions s where s.tenant_id = tenant_ai_settings.tenant_id
    and (s.status = 'trialing' or (s.status = 'active' and s.plan in ('pro','business'))))
);
