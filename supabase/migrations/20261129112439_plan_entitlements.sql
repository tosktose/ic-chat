-- Keep live plan copy and AI entitlements aligned with the public offer.
-- Existing subscription prices and user/device limits are unchanged.
update ic_chat.plans
set ai_credits_month = case id
      when 'start' then 0
      when 'pro' then 1000
      when 'business' then 5000
      else ai_credits_month
    end,
    summary = case id
      when 'start' then 'Para organizar o atendimento e não perder nenhum contato.'
      when 'pro' then 'Para equipes que querem automatizar e acompanhar resultados.'
      when 'business' then 'Para empresas com equipes maiores e mais volume de atendimento.'
      else summary
    end,
    features = case id
      when 'start' then '["Até 3 usuários","Caixa de entrada e contatos","Funil de vendas","Agenda e relatórios essenciais","Sem respostas automáticas por IA"]'::jsonb
      when 'pro' then '["Até 10 usuários","Tudo do Start","Assistente IA e automações","1.000 créditos de IA por mês","Relatórios por canal e conversão"]'::jsonb
      when 'business' then '["Usuários sem limite configurado","Tudo do Pro","5.000 créditos de IA por mês"]'::jsonb
      else features
    end,
    updated_at = now()
where id in ('start', 'pro', 'business');
