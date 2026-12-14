// Cria o link de pagamento para a empresa de quem está logado, no Asaas ou no Mercado Pago.
// O preço vem DESTA função (nunca do navegador) e as chaves ficam só no servidor.
//
// Qual gateway: chave 'payment_provider' do painel do Super Admin ('asaas' ou 'mercadopago').
// Sem ela, usa o Asaas se houver chave do Asaas; senão, o Mercado Pago.
//
// Asaas: plano vira ASSINATURA RECORRENTE (o cliente escolhe Pix, boleto ou cartão na fatura; cartão e
// Pix Automático renovam sozinhos). Pacote de créditos vira cobrança avulsa. O Asaas exige CPF ou CNPJ:
// sem cliente cadastrado, a função responde 'cpf_cnpj_obrigatorio' e o site pede o documento.
// Corpo { action: 'cancel_renewal' } cancela a renovação automática (o período já pago continua valendo).
//
// Secrets (Supabase → Edge Functions → Secrets), usados só se o painel estiver vazio:
//   ICCHAT_ASAAS_API_KEY     chave de API do Asaas ($aact_hmlg_… = sandbox, $aact_prod_… = produção)
//   ICCHAT_PAYMENT_PROVIDER  opcional: 'asaas' ou 'mercadopago'
//   ICCHAT_MP_ACCESS_TOKEN   Access Token do aplicativo do Mercado Pago do IC Chat (teste ou produção)
//   ICCHAT_SITE_URL          opcional, padrão https://www.icchat.com.br
// Nomes com prefixo ICCHAT_ de propósito: o projeto Supabase é compartilhado com outros sistemas que usam MP_ACCESS_TOKEN.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { asaasClient, asaasError, cleanCpfCnpj, cycleForDays, todaySaoPaulo, type Asaas } from '../_shared/asaas.ts'


const SITE = (Deno.env.get('ICCHAT_SITE_URL') ?? 'https://www.icchat.com.br').replace(/\/$/, '')
const cors = {
  'Access-Control-Allow-Origin': SITE,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } })


// Chaves do Mercado Pago: o que o Super Admin gravou no painel vale mais; os Secrets do Supabase são o reserva
async function integrationConfig(admin: Admin, keys: string[]): Promise<Record<string, string>> {
  const { data } = await admin.from('platform_secrets').select('key, value').in('key', keys)
  return Object.fromEntries((data ?? []).map((r: { key: string; value: string }) => [r.key, r.value]))
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { db: { schema: 'ic_chat' } })
  const cfg = await integrationConfig(admin, ['mp_access_token', 'asaas_api_key', 'payment_provider'])
  const mpToken = cfg.mp_access_token || Deno.env.get('ICCHAT_MP_ACCESS_TOKEN')
  const asaasKey = cfg.asaas_api_key || Deno.env.get('ICCHAT_ASAAS_API_KEY')
  const provider = cfg.payment_provider || Deno.env.get('ICCHAT_PAYMENT_PROVIDER') || (asaasKey ? 'asaas' : 'mercadopago')
  if (provider === 'asaas' ? !asaasKey : !mpToken) return json({ error: 'pagamento_nao_configurado' }, 503)

  // Quem está pedindo? (o JWT do usuário logado)
  const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    db: { schema: 'ic_chat' }
  })
  const { data: auth } = await supa.auth.getUser()
  const user = auth?.user
  if (!user) return json({ error: 'nao_autenticado' }, 401)

  let plan = ''
  let pack = ''
  let action = ''
  let cpfCnpj: unknown = ''
  try {
    const b = await req.json()
    plan = String(b.plan ?? ''); pack = String(b.pack ?? ''); action = String(b.action ?? ''); cpfCnpj = b.cpfCnpj
  } catch { /* corpo vazio */ }

  if (action === 'cancel_renewal') {
    const { data: m } = await supa.from('tenant_members').select('tenant_id, role').eq('user_id', user.id).maybeSingle()
    if (!m?.tenant_id) return json({ error: 'empresa_nao_encontrada' }, 404)
    if (m.role === 'agent') return json({ error: 'apenas_gerentes_podem_assinar' }, 403)
    if (!asaasKey) return json({ error: 'pagamento_nao_configurado' }, 503)
    const cancelled = await cancelSubscriptions(admin, asaasClient(asaasKey), m.tenant_id, ['active', 'pending'])
    return json({ cancelled })
  }
  // Preço e prazo vêm da tabela ic_chat.plans (editada pelo Super Admin), lida com a chave de serviço
  let chosen: { title: string; price: number; days: number }
  let fullPrice = 0
  let refKey = plan
  if (pack) {
    // Pacote avulso de créditos de IA (tabela ic_chat.ai_credit_packs)
    const { data: pk } = await admin.from('ai_credit_packs').select('name, credits, price, active').eq('id', pack).maybeSingle()
    if (!pk || !pk.active) return json({ error: 'plano_invalido' }, 400)
    chosen = { title: `IC Chat · ${pk.name} (${pk.credits} créditos de IA)`, price: Number(pk.price), days: 0 }
    fullPrice = chosen.price
    refKey = `pack:${pack}`
  } else {
    const { data: row } = await admin.from('plans').select('name, price, days, active, discount_type, discount_value, discount_ends_at').eq('id', plan).maybeSingle()
    if (!row || !row.active) return json({ error: 'plano_invalido' }, 400)
    const discountActive = row.discount_type && Number(row.discount_value) > 0 && (!row.discount_ends_at || new Date(row.discount_ends_at).getTime() > Date.now())
    const discount = discountActive ? row.discount_type === 'percent' ? Number(row.price) * Number(row.discount_value) / 100 : Number(row.discount_value) : 0
    const chargedPrice = Math.max(0, Math.round((Number(row.price) - discount) * 100) / 100)
    chosen = { title: `IC Chat ${row.name} · ${row.days} dias`, price: chargedPrice, days: Number(row.days) }
    fullPrice = Number(row.price)
  }

  // A empresa vem do banco (RLS garante que é a do usuário), não do pedido
  const { data: member } = await supa.from('tenant_members').select('tenant_id, role').eq('user_id', user.id).maybeSingle()
  if (!member?.tenant_id) return json({ error: 'empresa_nao_encontrada' }, 404)
  if (member.role === 'agent') return json({ error: 'apenas_gerentes_podem_assinar' }, 403)

  const quoteId = crypto.randomUUID()
  if (!pack) {
    const { error } = await admin.from('checkout_quotes').insert({ id: quoteId, tenant_id: member.tenant_id, plan_id: refKey, amount: chosen.price })
    if (error) { console.error('Não foi possível registrar a cotação:', error.message); return json({ error: 'checkout_indisponivel' }, 503) }
  }

  if (provider === 'asaas') {
    return await asaasCheckout(admin, asaasClient(asaasKey!), {
      tenantId: member.tenant_id, email: user.email ?? '', cpfCnpj, pack, plan: refKey, quoteId, chosen, fullPrice
    })
  }

  const res = await fetch('https://api.mercadopago.com/checkout/preferences', {
    method: 'POST',
    headers: { Authorization: `Bearer ${mpToken}`, 'content-type': 'application/json', 'X-Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({
      items: [{ id: refKey, title: chosen.title, quantity: 1, currency_id: 'BRL', unit_price: chosen.price }],
      payer: { email: user.email },
      external_reference: `${member.tenant_id}|${refKey}${pack ? '' : `|${quoteId}`}`,
      metadata: { tenant_id: member.tenant_id, plan: refKey, days: chosen.days, ...(pack ? {} : { checkout_quote_id: quoteId }) },
      back_urls: { success: `${SITE}/assinar/retorno`, pending: `${SITE}/assinar/retorno`, failure: `${SITE}/assinar/retorno` },
      auto_return: 'approved',
      notification_url: `${Deno.env.get('SUPABASE_URL')}/functions/v1/mp-webhook`,
      statement_descriptor: 'ICCHAT'
    })
  })
  const pref = await res.json()
  if (!res.ok) {
    console.error('Mercado Pago recusou a preferência:', res.status, JSON.stringify(pref).slice(0, 400))
    return json({ error: 'mercado_pago_recusou' }, 502)
  }
  return json({ url: pref.init_point })
})


// deno-lint-ignore no-explicit-any
type Admin = SupabaseClient<any, any, any>

/** Garante o cliente da empresa no Asaas. Devolve o id, ou a resposta de erro para o site. */
async function ensureCustomer(admin: Admin, asaas: Asaas, tenantId: string, email: string, rawDoc: unknown): Promise<{ id?: string; error?: Response }> {
  const { data: existing } = await admin.from('billing_customers').select('customer_id, environment').eq('tenant_id', tenantId).maybeSingle()
  if (existing?.customer_id && existing.environment === asaas.env) return { id: existing.customer_id }

  const doc = cleanCpfCnpj(rawDoc)
  if (!doc) return { error: json({ error: rawDoc ? 'cpf_cnpj_invalido' : 'cpf_cnpj_obrigatorio' }, 400) }

  const { data: tenant } = await admin.from('tenants').select('name').eq('id', tenantId).maybeSingle()
  // O Asaas aceita clientes duplicados: procura pelo id da empresa antes de criar
  const found = await asaas.request<{ data?: { id: string; deleted?: boolean }[] }>('GET', `/customers?externalReference=${encodeURIComponent(tenantId)}&limit=1`)
  let customerId = found.ok ? found.data.data?.find((c) => !c.deleted)?.id : undefined
  if (customerId) {
    await asaas.request('PUT', `/customers/${customerId}`, { cpfCnpj: doc })
  } else {
    const created = await asaas.request<{ id?: string }>('POST', '/customers', {
      name: tenant?.name || email || 'Cliente IC Chat', cpfCnpj: doc, email: email || undefined, externalReference: tenantId
    })
    if (!created.ok || !created.data.id) {
      console.error('Asaas recusou o cliente:', created.status, asaasError(created.data))
      return { error: json({ error: created.status === 400 ? 'cpf_cnpj_invalido' : 'asaas_recusou' }, created.status === 400 ? 400 : 502) }
    }
    customerId = created.data.id
  }
  await admin.from('billing_customers').upsert({
    tenant_id: tenantId, provider: 'asaas', customer_id: customerId, cpf_cnpj: doc, environment: asaas.env, updated_at: new Date().toISOString()
  })
  return { id: customerId }
}

/** Cancela no Asaas as assinaturas da empresa nos status pedidos. Devolve quantas cancelou. */
async function cancelSubscriptions(admin: Admin, asaas: Asaas, tenantId: string, statuses: string[], exceptId?: string): Promise<number> {
  const { data: subs } = await admin.from('billing_subscriptions').select('id').eq('tenant_id', tenantId).in('status', statuses)
  let n = 0
  for (const s of subs ?? []) {
    if (s.id === exceptId) continue
    const res = await asaas.request('DELETE', `/subscriptions/${s.id}`)
    if (!res.ok && res.status !== 404) { console.error('Falha ao cancelar assinatura no Asaas:', s.id, res.status, asaasError(res.data)); continue }
    await admin.from('billing_subscriptions').update({ status: 'cancelled', cancelled_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', s.id)
    n++
  }
  return n
}

interface AsaasPayment { id: string; invoiceUrl?: string; status?: string; value?: number }

async function asaasCheckout(admin: Admin, asaas: Asaas, o: {
  tenantId: string; email: string; cpfCnpj: unknown; pack: string; plan: string; quoteId: string
  chosen: { title: string; price: number; days: number }; fullPrice: number
}): Promise<Response> {
  const customer = await ensureCustomer(admin, asaas, o.tenantId, o.email, o.cpfCnpj)
  if (customer.error) return customer.error
  const dueDate = todaySaoPaulo()

  const single = async (externalReference: string) => {
    const res = await asaas.request<AsaasPayment>('POST', '/payments', {
      customer: customer.id, billingType: 'UNDEFINED', value: o.chosen.price, dueDate, description: o.chosen.title, externalReference
    })
    if (!res.ok || !res.data.invoiceUrl) {
      console.error('Asaas recusou a cobrança:', res.status, asaasError(res.data))
      return json({ error: 'asaas_recusou' }, 502)
    }
    return json({ url: res.data.invoiceUrl })
  }

  // Pacote de créditos de IA: cobrança avulsa
  if (o.pack) return await single(`${o.tenantId}|pack:${o.pack}`)

  // Plano sem ciclo equivalente no Asaas: cobrança avulsa, renovada à mão como no Mercado Pago
  const cycle = cycleForDays(o.chosen.days)
  if (!cycle) return await single(`${o.tenantId}|${o.plan}|${o.quoteId}`)

  // Já tem assinatura ativa: não cria outra (cobraria em dobro). Se o mesmo plano tem fatura em aberto, devolve ela.
  const { data: current } = await admin.from('billing_subscriptions').select('id, plan').eq('tenant_id', o.tenantId).eq('status', 'active')
  const same = (current ?? []).find((s) => s.plan === o.plan)
  if (same) {
    const open = await asaas.request<{ data?: AsaasPayment[] }>('GET', `/payments?subscription=${same.id}&status=PENDING&limit=1`)
    const url = open.ok ? open.data.data?.[0]?.invoiceUrl : undefined
    if (url) return json({ url })
    const overdue = await asaas.request<{ data?: AsaasPayment[] }>('GET', `/payments?subscription=${same.id}&status=OVERDUE&limit=1`)
    const late = overdue.ok ? overdue.data.data?.[0]?.invoiceUrl : undefined
    if (late) return json({ url: late })
    return json({ error: 'assinatura_ja_ativa' }, 409)
  }

  // Tentativas anteriores que nunca foram pagas: cancela para não ficar gerando cobrança
  await cancelSubscriptions(admin, asaas, o.tenantId, ['pending'])

  const sub = await asaas.request<{ id?: string }>('POST', '/subscriptions', {
    customer: customer.id, billingType: 'UNDEFINED', value: o.fullPrice, nextDueDate: dueDate, cycle,
    description: o.chosen.title, externalReference: `${o.tenantId}|${o.plan}|sub`
  })
  if (!sub.ok || !sub.data.id) {
    console.error('Asaas recusou a assinatura:', sub.status, asaasError(sub.data))
    return json({ error: 'asaas_recusou' }, 502)
  }
  const subId = sub.data.id
  const { error: insErr } = await admin.from('billing_subscriptions').insert({
    id: subId, tenant_id: o.tenantId, provider: 'asaas', plan: o.plan, cycle, value: o.fullPrice,
    first_amount: o.chosen.price, status: 'pending', environment: asaas.env
  })
  if (insErr) {
    console.error('Não foi possível registrar a assinatura:', insErr.message)
    await asaas.request('DELETE', `/subscriptions/${subId}`)
    return json({ error: 'checkout_indisponivel' }, 503)
  }

  const list = await asaas.request<{ data?: AsaasPayment[] }>('GET', `/subscriptions/${subId}/payments`)
  let first = list.ok ? list.data.data?.[0] : undefined
  if (!first?.id) {
    console.error('Assinatura criada sem a primeira cobrança:', subId, list.status, asaasError(list.data))
    return json({ error: 'asaas_recusou' }, 502)
  }
  // Desconto promocional vale só na primeira cobrança; as renovações usam o valor cheio
  if (o.chosen.price < o.fullPrice - 0.001) {
    const upd = await asaas.request<AsaasPayment>('PUT', `/payments/${first.id}`, { value: o.chosen.price, dueDate })
    if (!upd.ok) {
      console.error('Asaas recusou o desconto da primeira cobrança:', upd.status, asaasError(upd.data))
      await asaas.request('DELETE', `/subscriptions/${subId}`)
      await admin.from('billing_subscriptions').update({ status: 'cancelled', cancelled_at: new Date().toISOString() }).eq('id', subId)
      return json({ error: 'asaas_recusou' }, 502)
    }
    first = { ...first, ...upd.data }
  }
  await admin.from('billing_subscriptions').update({ first_payment_id: first.id, updated_at: new Date().toISOString() }).eq('id', subId)
  if (!first.invoiceUrl) return json({ error: 'asaas_recusou' }, 502)
  return json({ url: first.invoiceUrl })
}
