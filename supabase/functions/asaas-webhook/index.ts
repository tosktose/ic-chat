// Recebe os avisos do Asaas e libera o plano ou os créditos de IA automaticamente.
//
// Segurança:
//  1. O header asaas-access-token precisa bater com o token configurado no webhook do Asaas.
//  2. Nunca confia no corpo do aviso: consulta a cobrança direto na API do Asaas.
//  3. O id do evento trava repetição (o Asaas entrega "pelo menos uma vez"), e apply_payment é idempotente.
//
// Responde rápido e só devolve erro (500) quando vale a pena o Asaas tentar de novo: depois de 15 falhas
// seguidas o Asaas pausa a fila do webhook.
//
// Configuração (painel do Super Admin vale mais; Secrets do Supabase são o reserva):
//   asaas_api_key       / ICCHAT_ASAAS_API_KEY
//   asaas_webhook_token / ICCHAT_ASAAS_WEBHOOK_TOKEN   o mesmo "Token de autenticação" cadastrado no webhook do Asaas
// Deploy SEM verificação de JWT (o Asaas não envia login):
//   supabase functions deploy asaas-webhook --no-verify-jwt
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { asaasClient, asaasError, safeEqual, type Asaas } from '../_shared/asaas.ts'

// deno-lint-ignore no-explicit-any
type Admin = SupabaseClient<any, any, any>

interface AsaasPayment {
  id: string
  status: string
  value: number
  deleted?: boolean
  subscription?: string | null
  externalReference?: string | null
}

const text = (body: string, status = 200) => new Response(body, { status })

async function integrationConfig(admin: Admin, keys: string[]): Promise<Record<string, string>> {
  const { data } = await admin.from('platform_secrets').select('key, value').in('key', keys)
  return Object.fromEntries((data ?? []).map((r: { key: string; value: string }) => [r.key, r.value]))
}

/** Status do Asaas → status que o apply_payment entende. */
function mapStatus(p: AsaasPayment): string {
  if (p.deleted) return 'cancelled'
  switch (p.status) {
    case 'RECEIVED':
    case 'CONFIRMED':
    case 'RECEIVED_IN_CASH':
      return 'approved'
    case 'REFUNDED':
      return 'refunded'
    case 'CHARGEBACK_REQUESTED':
    case 'CHARGEBACK_DISPUTE':
    case 'AWAITING_CHARGEBACK_REVERSAL':
      return 'charged_back'
    case 'OVERDUE':
      return 'overdue'
    default:
      return String(p.status || 'pending').toLowerCase()
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return text('ok')
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { db: { schema: 'ic_chat' } })
  const cfg = await integrationConfig(admin, ['asaas_api_key', 'asaas_webhook_token'])
  const apiKey = cfg.asaas_api_key || Deno.env.get('ICCHAT_ASAAS_API_KEY')
  const token = cfg.asaas_webhook_token || Deno.env.get('ICCHAT_ASAAS_WEBHOOK_TOKEN')
  if (!apiKey || !token) return text('not configured', 503)

  // Falha fechada: sem o token certo, nada é processado
  if (!safeEqual(req.headers.get('asaas-access-token') ?? '', token)) return text('invalid token', 401)

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return text('invalid body', 400) }
  const eventId = String(body.id ?? '')
  const event = String(body.event ?? '')
  if (!eventId || !event) return text('ignored')

  const payment = body.payment as { id?: string; subscription?: string } | undefined
  const subscription = body.subscription as { id?: string } | undefined
  const paymentId = payment?.id ? String(payment.id) : null
  const subscriptionId = subscription?.id ? String(subscription.id) : payment?.subscription ? String(payment.subscription) : null

  // Trava de repetição: grava o evento; se já foi processado, não faz nada de novo
  const { error: insErr } = await admin.from('asaas_events').insert({ id: eventId, event, payment_id: paymentId, subscription_id: subscriptionId, payload: body })
  if (insErr) {
    if (insErr.code !== '23505') { console.error('Não foi possível registrar o evento do Asaas:', insErr.message); return text('db error', 500) }
    const { data: seen } = await admin.from('asaas_events').select('processed_at').eq('id', eventId).maybeSingle()
    if (seen?.processed_at) return text('duplicate')
  }

  const finish = async (result: string, error?: string) => {
    await admin.from('asaas_events').update({ processed_at: error ? null : new Date().toISOString(), error: error ?? null }).eq('id', eventId)
    return error ? text(result, 500) : text(result)
  }

  try {
    const asaas = asaasClient(apiKey)

    if (event === 'SUBSCRIPTION_DELETED' || event === 'SUBSCRIPTION_INACTIVATED') {
      if (subscriptionId) {
        await admin.from('billing_subscriptions').update({ status: 'cancelled', cancelled_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq('id', subscriptionId).neq('status', 'cancelled')
      }
      return await finish('ok')
    }

    if (!event.startsWith('PAYMENT_') || !paymentId) return await finish('ignored')

    // Fonte da verdade: o próprio Asaas
    const res = await asaas.request<AsaasPayment>('GET', `/payments/${encodeURIComponent(paymentId)}`)
    if (res.status === 404) return await finish('payment not found')
    if (!res.ok) return await finish('payment lookup failed', `asaas ${res.status}: ${asaasError(res.data)}`)
    const pay = res.data
    const status = mapStatus(pay)
    return await finish(await applyPayment(admin, asaas, pay, status))
  } catch (err) {
    console.error('Erro no asaas-webhook:', err)
    return await finish('error', (err as Error).message)
  }
})

async function applyPayment(admin: Admin, asaas: Asaas, pay: AsaasPayment, status: string): Promise<string> {
  // Cobrança de assinatura recorrente: a empresa e o plano vêm do nosso registro da assinatura
  if (pay.subscription) {
    const { data: sub } = await admin.from('billing_subscriptions')
      .select('id, tenant_id, plan, value, first_payment_id, first_amount, status').eq('id', pay.subscription).maybeSingle()
    if (!sub) return 'unknown subscription'
    const expected = pay.id === sub.first_payment_id && sub.first_amount != null ? Number(sub.first_amount) : Number(sub.value)
    if (status === 'approved' && Number(pay.value) + 0.01 < expected) {
      console.error('Valor pago menor que o plano', pay.id, pay.value, expected)
      return 'amount mismatch'
    }
    const { data: planRow } = await admin.from('plans').select('days').eq('id', sub.plan).maybeSingle()
    if (!planRow) return 'unknown plan'
    const { error } = await admin.rpc('apply_payment', {
      p_tenant: sub.tenant_id, p_plan: sub.plan, p_days: Number(planRow.days), p_provider_payment_id: pay.id,
      p_amount: Number(pay.value), p_status: status, p_provider: 'asaas'
    })
    if (error) throw new Error(`apply_payment: ${error.message}`)

    if (status === 'approved') {
      if (sub.status !== 'active') {
        await admin.from('billing_subscriptions').update({ status: 'active', updated_at: new Date().toISOString() }).eq('id', sub.id).neq('status', 'cancelled')
      }
      // Troca de plano: a assinatura antiga para de cobrar quando a nova é paga
      const { data: others } = await admin.from('billing_subscriptions').select('id').eq('tenant_id', sub.tenant_id).in('status', ['active', 'pending']).neq('id', sub.id)
      for (const o of others ?? []) {
        const del = await asaas.request('DELETE', `/subscriptions/${o.id}`)
        if (del.ok || del.status === 404) {
          await admin.from('billing_subscriptions').update({ status: 'cancelled', cancelled_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', o.id)
        } else {
          console.error('Falha ao cancelar a assinatura antiga:', o.id, del.status, asaasError(del.data))
        }
      }
    }
    return 'ok'
  }

  // Cobrança avulsa: "<empresa>|pack:<id>" ou "<empresa>|<plano>|<cotação>"
  const [tenantId, ref, quoteId] = String(pay.externalReference ?? '').split('|')
  if (!tenantId || !ref) return 'unknown reference'

  if (ref.startsWith('pack:')) {
    const { error } = await admin.rpc('apply_credit_pack', {
      p_tenant: tenantId, p_pack: ref.slice(5), p_provider_payment_id: pay.id, p_amount: Number(pay.value), p_status: status, p_provider: 'asaas'
    })
    if (error) throw new Error(`apply_credit_pack: ${error.message}`)
    return 'ok'
  }

  const { data: planRow } = await admin.from('plans').select('days').eq('id', ref).maybeSingle()
  if (!planRow) return 'unknown plan'
  const { data: quote } = quoteId ? await admin.from('checkout_quotes').select('amount, tenant_id, plan_id').eq('id', quoteId).maybeSingle() : { data: null }
  if (!quote || quote.tenant_id !== tenantId || quote.plan_id !== ref) return 'unknown checkout quote'
  if (status === 'approved' && Number(pay.value) + 0.01 < Number(quote.amount)) {
    console.error('Valor pago menor que o plano', pay.id, pay.value, quote.amount)
    return 'amount mismatch'
  }
  const { error } = await admin.rpc('apply_payment', {
    p_tenant: tenantId, p_plan: ref, p_days: Number(planRow.days), p_provider_payment_id: pay.id,
    p_amount: Number(pay.value), p_status: status, p_provider: 'asaas'
  })
  if (error) throw new Error(`apply_payment: ${error.message}`)
  return 'ok'
}
