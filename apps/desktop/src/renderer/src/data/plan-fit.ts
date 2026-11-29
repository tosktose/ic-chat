/**
 * "Para quem é cada plano": prós e contras mostrados na landing.
 * O nome, o preço e a lista de recursos vêm do banco (Super Admin → Planos); aqui fica só a orientação de escolha.
 * Plano novo sem entrada aqui aparece sem o quadro (nada quebra).
 */
export interface PlanFit {
  ideal: string
  pros: string[]
  cons: string[]
}

export const PLAN_FIT: Record<string, PlanFit> = {
  start: {
    ideal: 'Profissional autônomo ou equipe pequena, até 3 pessoas atendendo.',
    pros: [
      'Menor custo para sair do caderno e do WhatsApp no celular',
      'Agendamento online, contatos e funil sincronizados entre dispositivos',
      'Agenda, contatos e funil de vendas no mesmo lugar'
    ],
    cons: ['Sem o assistente de IA respondendo sozinho', 'Até 3 usuários']
  },
  pro: {
    ideal: 'Salões, clínicas e lojas com equipe de até 10 pessoas e muito movimento no WhatsApp.',
    pros: [
      'Assistente de IA responde pelo WhatsApp e confirma horários livres da agenda configurada',
      'Relatórios por canal: você sabe de onde vêm os clientes',
      'Tudo do Start, com mais usuários'
    ],
    cons: ['Até 10 usuários e 1.000 créditos de IA por mês']
  },
  business: {
    ideal: 'Empresas com equipes maiores e maior volume de atendimento.',
    pros: ['Usuários sem limite configurado', '5.000 créditos de IA por mês', 'Tudo do Pro'],
    cons: ['Investimento maior: indicado para equipes e volumes maiores']
  }
}

/** Novidades em todos os planos (também usadas no texto da landing) */
export const NEW_FEATURES = [
  { key: 'lembretes', title: 'Lembretes para os clientes', copy: 'No Windows, o app envia 24h e 2h antes e atualiza a agenda com a resposta. No navegador, revise a lista e envie cada lembrete com um clique.' },
  { key: 'pix', title: 'Sinal por PIX, sem taxa', copy: 'Gere o PIX copia e cola com o valor do sinal e o QR Code. O dinheiro cai direto na sua conta, sem intermediário.' },
  { key: 'agendar', title: 'Agendamento online 24h', copy: 'Um link para a bio do Instagram: o cliente escolhe serviço, profissional e horário livre sozinho.' },
  { key: 'retorno', title: 'Clientes de volta', copy: 'Mensagem de pós-atendimento e convite para quem sumiu há 60 dias. Cada cliente recebe uma vez por visita.' },
  { key: 'resumo', title: 'Resumo da semana', copy: 'Atendimentos, faturamento, faltas e clientes novos comparados com a semana anterior, com 3 sugestões práticas.' }
] as const
