-- IC Chat: cobrança pelo Asaas (assinatura recorrente + pacotes de créditos de IA).
--
-- Tudo aqui é ADITIVO para o Mercado Pago continuar funcionando: as funções apply_payment e
-- apply_credit_pack ganham o parâmetro p_provider com padrão 'mercadopago', então o mp-webhook
-- (que chama sem esse parâmetro) segue igual.
--
-- Qual gateway o checkout usa é decidido pela chave 'payment_provider' do painel do Super Admin
-- ('asaas' ou 'mercadopago'). Sem ela, usa o Asaas se houver chave do Asaas configurada.

-- 1) Cliente do Asaas de cada empresa (o Asaas exige CPF ou CNPJ para cobrar)
create table if not exists ic_chat.billing_customers (
  tenant_id uuid primary key references ic_chat.tenants(id) on delete cascade,
  provider text not null default 'asaas',
  customer_id text not null,
  cpf_cnpj text not null,
  environment text not null default 'production' check (environment in ('sandbox', 'production')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table ic_chat.billing_customers enable row level security;
revoke all on ic_chat.billing_customers from public, anon, authenticated;
grant all on ic_chat.billing_customers to service_role;
comment on table ic_chat.billing_customers is 'Cliente no gateway (Asaas) de cada empresa. Só o servidor lê e grava.';

-- 2) Assinaturas recorrentes criadas no Asaas
create table if not exists ic_chat.billing_subscriptions (
  id text primary key,                      -- id da assinatura no Asaas (sub_...)
  tenant_id uuid not null references ic_chat.tenants(id) on delete cascade,
  provider text not null default 'asaas',
  plan text not null check (plan in ('start', 'pro', 'business')),
  cycle text not null,
  value numeric(12, 2) not null,            -- valor cheio das renovações
  first_payment_id text,                    -- primeira cobrança (pode ter desconto promocional)
  first_amount numeric(12, 2),              -- valor autorizado da primeira cobrança (cotação)
  status text not null default 'pending' check (status in ('pending', 'active', 'cancelled')),
  environment text not null default 'production' check (environment in ('sandbox', 'production')),
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists billing_subscriptions_tenant_idx on ic_chat.billing_subscriptions(tenant_id, created_at desc);
alter table ic_chat.billing_subscriptions enable row level security;
drop policy if exists billing_subscriptions_read on ic_chat.billing_subscriptions;
create policy billing_subscriptions_read on ic_chat.billing_subscriptions for select to authenticated
  using (ic_chat.is_platform_admin() or ic_chat.is_tenant_member(tenant_id));
revoke all on ic_chat.billing_subscriptions from public, anon, authenticated;
grant select on ic_chat.billing_subscriptions to authenticated;
grant all on ic_chat.billing_subscriptions to service_role;
comment on table ic_chat.billing_subscriptions is 'Assinaturas recorrentes no Asaas. Renovação automática enquanto status = active.';

-- 3) Eventos recebidos do webhook do Asaas (o Asaas entrega "pelo menos uma vez": o id do evento trava repetição)
create table if not exists ic_chat.asaas_events (
  id text primary key,
  event text not null,
  payment_id text,
  subscription_id text,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  error text
);
create index if not exists asaas_events_pending_idx on ic_chat.asaas_events(received_at) where processed_at is null;
alter table ic_chat.asaas_events enable row level security;
revoke all on ic_chat.asaas_events from public, anon, authenticated;
grant all on ic_chat.asaas_events to service_role;

-- 4) apply_payment com o gateway (o corpo é o mesmo de antes; só grava o provider certo)
drop function if exists ic_chat.apply_payment(uuid, text, int, text, numeric, text);
create or replace function ic_chat.apply_payment(
  p_tenant uuid, p_plan text, p_days int, p_provider_payment_id text, p_amount numeric, p_status text,
  p_provider text default 'mercadopago'
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare pay ic_chat.payments%rowtype; base timestamptz; referral ic_chat.affiliate_referrals%rowtype; rate numeric;
begin
  if not exists (select 1 from ic_chat.tenants where id = p_tenant) then raise exception 'tenant_not_found'; end if;
  insert into ic_chat.payments(tenant_id, provider, provider_payment_id, plan, amount, days, status)
    values (p_tenant, coalesce(p_provider, 'mercadopago'), p_provider_payment_id, p_plan, p_amount, p_days, p_status)
    on conflict (provider, provider_payment_id) do update set status = excluded.status, updated_at = now() returning * into pay;
  if p_status = 'approved' and pay.paid_at is null then
    update ic_chat.payments set paid_at = now() where id = pay.id;
    select greatest(now(), coalesce(s.current_period_ends_at, now())) into base from ic_chat.subscriptions s where s.tenant_id = p_tenant;
    update ic_chat.subscriptions set plan = p_plan, status = 'active', current_period_ends_at = coalesce(base, now()) + make_interval(days => p_days) where tenant_id = p_tenant;
    update ic_chat.licenses set expires_at = greatest(expires_at, now()) + make_interval(days => p_days), status = 'ativa', revoked_at = null where tenant_id = p_tenant and status in ('ativa', 'suspensa');
    select r.* into referral from ic_chat.affiliate_referrals r join ic_chat.affiliate_profiles a on a.user_id = r.affiliate_user_id where r.tenant_id = p_tenant and a.active;
    if referral.id is not null then
      select a.commission_rate into rate from ic_chat.affiliate_profiles a where a.user_id = referral.affiliate_user_id;
      insert into ic_chat.affiliate_commissions(affiliate_user_id, referral_id, tenant_id, payment_id, commission_rate, amount) values (referral.affiliate_user_id, referral.id, p_tenant, pay.id, rate, round(p_amount * rate / 100, 2)) on conflict (payment_id) do nothing;
    end if;
    return jsonb_build_object('applied', true, 'action', 'activated');
  end if;
  if p_status in ('refunded', 'charged_back') and pay.paid_at is not null then
    update ic_chat.subscriptions set status = 'past_due' where tenant_id = p_tenant;
    update ic_chat.licenses set status = 'suspensa' where tenant_id = p_tenant and status = 'ativa';
    update ic_chat.affiliate_commissions set status = 'reversed' where payment_id = pay.id and status = 'pending';
    return jsonb_build_object('applied', true, 'action', 'suspended');
  end if;
  return jsonb_build_object('applied', false);
end $$;
revoke all on function ic_chat.apply_payment(uuid, text, int, text, numeric, text, text) from public, anon, authenticated;
grant execute on function ic_chat.apply_payment(uuid, text, int, text, numeric, text, text) to service_role;

-- 5) apply_credit_pack com o gateway (a referência do extrato fica "asaas:<id>" ou "mp:<id>")
drop function if exists ic_chat.apply_credit_pack(uuid, text, text, numeric, text);
create or replace function ic_chat.apply_credit_pack(
  p_tenant uuid, p_pack text, p_provider_payment_id text, p_amount numeric, p_status text,
  p_provider text default 'mercadopago'
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare pk ic_chat.ai_credit_packs%rowtype; inserted int; prefix text;
begin
  if p_status <> 'approved' then return jsonb_build_object('applied', false, 'reason', 'not_approved'); end if;
  select * into pk from ic_chat.ai_credit_packs where id = p_pack;
  if not found then raise exception 'pack_not_found'; end if;
  if p_amount < pk.price then return jsonb_build_object('applied', false, 'reason', 'amount_mismatch'); end if;
  prefix := case when p_provider = 'asaas' then 'asaas:' else 'mp:' end;
  insert into ic_chat.ai_credit_ledger(tenant_id, kind, credits, amount, note, ref)
    values (p_tenant, 'compra', pk.credits, p_amount, pk.name, prefix || p_provider_payment_id)
    on conflict (ref) do nothing;
  get diagnostics inserted = row_count;
  return jsonb_build_object('applied', inserted > 0, 'credits', pk.credits);
end $$;
revoke all on function ic_chat.apply_credit_pack(uuid, text, text, numeric, text, text) from public, anon, authenticated;
grant execute on function ic_chat.apply_credit_pack(uuid, text, text, numeric, text, text) to service_role;

-- 6) Novas chaves aceitas no painel do Super Admin
create or replace function ic_chat.admin_set_integration(p_key text, p_value text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not ic_chat.is_platform_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_key <> all(array[
    'openrouter_api_key','openrouter_model','openrouter_base_url',
    'evolution_url','evolution_api_key','evolution_instance','n8n_url','n8n_api_key',
    'google_client_id','google_client_secret',
    'mp_access_token','mp_public_key','mp_webhook_secret',
    'asaas_api_key','asaas_webhook_token','payment_provider',
    'resend_api_key','email_from'
  ]) then raise exception 'invalid_key'; end if;
  if p_key = 'payment_provider' and coalesce(trim(p_value), '') not in ('', 'asaas', 'mercadopago') then
    raise exception 'invalid_value';
  end if;
  if coalesce(trim(p_value),'') = '' then
    delete from ic_chat.platform_secrets where key = p_key;
  else
    insert into ic_chat.platform_secrets(key, value, secret) values (p_key, left(trim(p_value),500), p_key ~ '(api_key|secret|access_token|webhook_token)$')
      on conflict (key) do update set value = excluded.value, secret = excluded.secret, updated_at = now();
  end if;
end $$;
