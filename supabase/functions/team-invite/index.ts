import { createClient } from 'npm:@supabase/supabase-js@2'

const allowedOrigin = (Deno.env.get('ICCHAT_SITE_URL') ?? 'https://www.icchat.com.br').replace(/\/$/, '')
const cors = {
  'Access-Control-Allow-Origin': allowedOrigin,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  const authorization = req.headers.get('Authorization') ?? ''
  if (!authorization.startsWith('Bearer ')) return json({ error: 'nao_autenticado' }, 401)
  const url = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const admin = createClient(url, serviceKey, { db: { schema: 'ic_chat' } })
  const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authorization } }, db: { schema: 'ic_chat' }
  })
  const { data: auth, error: authError } = await userClient.auth.getUser()
  if (authError || !auth.user) return json({ error: 'nao_autenticado' }, 401)

  const { data: member, error: memberError } = await admin.from('tenant_members')
    .select('tenant_id, role').eq('user_id', auth.user.id).maybeSingle()
  if (memberError || !member?.tenant_id) return json({ error: 'empresa_nao_encontrada' }, 404)
  if (!['owner', 'manager'].includes(String(member.role))) return json({ error: 'sem_permissao' }, 403)
  const { data: subscription, error: subscriptionError } = await admin.from('subscriptions').select('status,plan,trial_ends_at,current_period_ends_at').eq('tenant_id', member.tenant_id).maybeSingle()
  if (subscriptionError || !subscription || !['active', 'trialing'].includes(String(subscription.status))) return json({ error: 'acesso_inativo' }, 403)
  const expiry = subscription.status === 'trialing' ? subscription.trial_ends_at : subscription.current_period_ends_at
  if (expiry && Date.parse(expiry) <= Date.now()) return json({ error: 'acesso_inativo' }, 403)

  let body: { email?: string; name?: string; displayName?: string }
  try { body = await req.json() } catch { return json({ error: 'requisicao_invalida' }, 400) }
  const email = String(body.email ?? '').trim().toLowerCase()
  const name = String(body.name ?? '').trim().slice(0, 120)
  const displayName = String(body.displayName ?? name.split(/\s+/)[0] ?? '').trim().slice(0, 60)
  if (!/^\S+@\S+\.\S+$/.test(email) || !name || !displayName) return json({ error: 'dados_invalidos' }, 400)

  // Trial users can evaluate the Pro team features; paid limits include the account owner.
  const planId = String(subscription.status === 'trialing' || subscription.plan === 'trial' ? 'pro' : subscription.plan)
  const [{ data: plan, error: planError }, { count, error: countError }] = await Promise.all([
    admin.from('plans').select('max_users').eq('id', planId).maybeSingle(),
    admin.from('tenant_members').select('user_id', { count: 'exact', head: true }).eq('tenant_id', member.tenant_id)
  ])
  if (planError || !plan || countError || count === null) return json({ error: 'limite_indisponivel' }, 503)
  const maxUsers = plan?.max_users == null ? null : Number(plan.max_users)
  if (maxUsers !== null && count >= maxUsers) return json({ error: 'limite_de_usuarios', max_users: maxUsers, current_users: count }, 409)

  // Invite only creates analyst accounts; tenant managers cannot grant manager privileges.
  const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { full_name: name, display_name: displayName, icchat_invited_for_tenant: member.tenant_id },
    redirectTo: `${allowedOrigin}/login`
  })
  if (inviteError || !invited.user) {
    const duplicate = /already|registered|exists/i.test(inviteError?.message ?? '')
    return json({ error: duplicate ? 'email_ja_cadastrado' : 'convite_nao_enviado' }, duplicate ? 409 : 502)
  }

  const { error: insertError } = await admin.from('tenant_members').insert({
    tenant_id: member.tenant_id,
    user_id: invited.user.id,
    role: 'agent',
    display_name: displayName
  })
  if (insertError) {
    // Do not leave a valid invite without its intended tenant membership.
    await admin.auth.admin.deleteUser(invited.user.id)
    return json({ error: 'membro_nao_criado' }, 500)
  }
  return json({ ok: true })
})
