import { supabase } from './supabase'

export type PlanId = 'start' | 'pro' | 'business'

export interface PublicPlan {
  id: PlanId
  name: string
  price: number
  summary: string
  features: string[]
  recommended?: boolean
  days?: number
  discount_type?: 'percent' | 'fixed' | null
  discount_value?: number
  discount_label?: string
  discount_ends_at?: string | null
}

export function discountedPlanPrice(plan: Pick<PublicPlan, 'price' | 'discount_type' | 'discount_value' | 'discount_ends_at'>, now = Date.now()): number {
  const endsAt = plan.discount_ends_at ? new Date(plan.discount_ends_at).getTime() : null
  if (!plan.discount_type || !plan.discount_value || (endsAt !== null && (!Number.isFinite(endsAt) || endsAt <= now))) return plan.price
  const discount = plan.discount_type === 'percent' ? plan.price * plan.discount_value / 100 : plan.discount_value
  return Math.max(0, Math.round((plan.price - discount) * 100) / 100)
}

/** Valores padrão (só usados se o banco não responder). O preço cobrado de verdade é o da tabela `plans`, lido pelo servidor. */
export const PLAN_FALLBACK: PublicPlan[] = [
  { id: 'start', name: 'Start', price: 79, summary: 'Para organizar o atendimento e não perder nenhum contato.', features: ['Até 3 usuários', 'Caixa de entrada e contatos', 'Funil de vendas', 'Agenda e relatórios essenciais', 'Sem respostas automáticas por IA'] },
  { id: 'pro', name: 'Pro', price: 149, recommended: true, summary: 'Para equipes que querem automatizar e acompanhar resultados.', features: ['Até 10 usuários', 'Tudo do Start', 'Assistente IA e automações', '1.000 créditos de IA por mês', 'Relatórios por canal e conversão'] },
  { id: 'business', name: 'Business', price: 299, summary: 'Para empresas com equipes maiores e mais volume de atendimento.', features: ['Usuários sem limite configurado', 'Tudo do Pro', '5.000 créditos de IA por mês'] }
]

const messages: Record<string, string> = {
  pagamento_nao_configurado: 'O pagamento ainda não foi ativado neste ambiente. Fale com o suporte.',
  nao_autenticado: 'Sua sessão expirou. Entre novamente.',
  apenas_gerentes_podem_assinar: 'Somente gerentes podem contratar o plano.',
  empresa_nao_encontrada: 'Não encontramos a sua empresa. Fale com o suporte.',
  plano_invalido: 'Este plano ou pacote não está disponível.',
  checkout_indisponivel: 'O pagamento está indisponível agora. Tente novamente em instantes.',
  assinatura_ja_ativa: 'Você já tem esta assinatura ativa, e ela renova automaticamente. Não há fatura em aberto agora.',
  cpf_cnpj_invalido: 'CPF ou CNPJ inválido. Confira os números e tente de novo.',
  asaas_recusou: 'O Asaas não aceitou o pedido. Tente novamente em instantes.',
  mercado_pago_recusou: 'O Mercado Pago não aceitou o pedido. Tente novamente em instantes.'
}

export interface CheckoutResult {
  url?: string
  error?: string
  /** O gateway (Asaas) precisa do CPF ou CNPJ da empresa antes de cobrar. */
  needsDocument?: 'missing' | 'invalid'
}

async function callCheckout(body: Record<string, unknown>): Promise<CheckoutResult & { data?: Record<string, unknown> }> {
  if (!supabase) return { error: 'Supabase não configurado.' }
  const { data, error } = await supabase.functions.invoke('create-checkout', { body })
  if (error) {
    let code = ''
    try { code = (await (error as { context?: Response }).context?.json())?.error ?? '' } catch { /* sem corpo */ }
    if (code === 'cpf_cnpj_obrigatorio') return { needsDocument: 'missing' }
    if (code === 'cpf_cnpj_invalido') return { needsDocument: 'invalid', error: messages[code] }
    return { error: messages[code] ?? 'Não foi possível falar com o servidor de pagamento. Tente novamente.' }
  }
  return { data: (data ?? {}) as Record<string, unknown> }
}

async function checkoutLink(body: Record<string, unknown>): Promise<CheckoutResult> {
  const r = await callCheckout(body)
  if (!r.data) return r
  if (!r.data.url) return { error: 'O servidor não devolveu o link de pagamento.' }
  return { url: String(r.data.url) }
}

/** Pede ao servidor o link de pagamento do plano escolhido (Asaas ou Mercado Pago, conforme o servidor). */
export function startCheckout(plan: PlanId, cpfCnpj?: string): Promise<CheckoutResult> {
  return checkoutLink(cpfCnpj ? { plan, cpfCnpj } : { plan })
}

/** Pede ao servidor o link de pagamento de um pacote de créditos de IA. */
export function startPackCheckout(pack: string, cpfCnpj?: string): Promise<CheckoutResult> {
  return checkoutLink(cpfCnpj ? { pack, cpfCnpj } : { pack })
}

/** Cancela a renovação automática. O período já pago continua valendo até o fim. */
export async function cancelAutoRenewal(): Promise<{ error?: string }> {
  const r = await callCheckout({ action: 'cancel_renewal' })
  return r.data ? {} : { error: r.error ?? 'Não foi possível cancelar agora.' }
}

export interface AutoRenewal { plan: string; cycle: string; value: number }

/** Assinatura recorrente ativa da empresa (Asaas), se houver. */
export async function fetchAutoRenewal(): Promise<AutoRenewal | null> {
  if (!supabase) return null
  const { data, error } = await supabase.schema('ic_chat').from('billing_subscriptions')
    .select('plan, cycle, value').eq('status', 'active').order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (error || !data) return null
  return { plan: String(data.plan), cycle: String(data.cycle), value: Number(data.value) }
}

/** Só dígitos, com a máscara de CPF (11) ou CNPJ (14) enquanto digita. */
export function formatCpfCnpj(raw: string): string {
  const d = raw.replace(/\D/g, '').slice(0, 14)
  if (d.length <= 11) return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2')
  return d.replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d)/, '$1-$2')
}
