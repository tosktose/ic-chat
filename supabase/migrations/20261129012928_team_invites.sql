-- Convites de equipe entram na empresa indicada pelos metadados do convite.
-- Evita que o trigger geral crie uma empresa própria para cada analista convidado.
create or replace function ic_chat.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare created_tenant uuid; company_name text;
begin
  if nullif(new.raw_user_meta_data ->> 'icchat_invited_for_tenant', '') is not null then
    return new;
  end if;

  company_name := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'company_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    'Minha empresa'
  );
  if length(trim(company_name)) < 2 then company_name := 'Minha empresa'; end if;
  insert into ic_chat.tenants(name) values (left(company_name, 120)) returning id into created_tenant;
  insert into ic_chat.tenant_members(tenant_id, user_id, role, display_name)
    values (created_tenant, new.id, 'owner', coalesce(new.raw_user_meta_data ->> 'name', new.email));
  insert into ic_chat.subscriptions(tenant_id, plan, status, trial_started_at, trial_ends_at)
    values (created_tenant, 'trial', 'trialing', now(), now() + interval '7 days');
  return new;
end
$$;
