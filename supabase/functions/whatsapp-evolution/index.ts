// Ponte web multitenant para a Evolution API. A chave global nunca sai do servidor;
// cada empresa recebe uma instância própria, derivada do tenant_id autenticado.
import { createClient } from 'npm:@supabase/supabase-js@2'

const SITE = (Deno.env.get('ICCHAT_SITE_URL') ?? 'https://www.icchat.com.br').replace(/\/$/, '')
const cors = {
  'Access-Control-Allow-Origin': SITE,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  const authorization = req.headers.get('Authorization') ?? ''
  if (!authorization.startsWith('Bearer ')) return json({ error: 'nao_autenticado' }, 401)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { db: { schema: 'ic_chat' } })
  const userClient = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authorization } }, db: { schema: 'ic_chat' }
  })
  const { data: auth } = await userClient.auth.getUser()
  if (!auth.user) return json({ error: 'nao_autenticado' }, 401)
  const { data: member } = await admin.from('tenant_members').select('tenant_id,role').eq('user_id', auth.user.id).maybeSingle()
  if (!member?.tenant_id) return json({ error: 'empresa_nao_encontrada' }, 404)

  let body: { action?: string; phone?: string; text?: string; after?: number; media?: { base64?: string; mime?: string; fileName?: string; caption?: string; kind?: string } }
  try { body = await req.json() } catch { return json({ error: 'requisicao_invalida' }, 400) }
  const action = body.action
  if (!['start', 'state', 'logout', 'sendText', 'sendMedia', 'pull'].includes(action ?? '')) return json({ error: 'acao_invalida' }, 400)

  const { data: subscription } = await admin.from('subscriptions').select('status,trial_ends_at,current_period_ends_at').eq('tenant_id', member.tenant_id).maybeSingle()
  const expiry = subscription?.status === 'trialing' ? subscription.trial_ends_at : subscription?.current_period_ends_at
  if (!subscription || !['active', 'trialing'].includes(String(subscription.status)) || (expiry && Date.parse(expiry) <= Date.now())) return json({ error: 'acesso_inativo' }, 403)
  if (['start', 'logout'].includes(String(action)) && !['owner', 'manager'].includes(String(member.role))) return json({ error: 'sem_permissao' }, 403)

  if (action === 'pull') {
    const after = Number.isSafeInteger(body.after) && Number(body.after) >= 0 ? Number(body.after) : 0
    // Analistas recebem as conversas do CRM pelas políticas de fila e responsável.
    if (member.role === 'agent') return json({ messages: [], cursor: after })
    const { data: events, error } = await admin.from('whatsapp_events').select('id, payload').eq('tenant_id', member.tenant_id).not('crm_saved_at', 'is', null).gt('id', after).order('id').limit(100)
    if (error) return json({ error: 'mensagens_indisponiveis' }, 503)
    const rows = events ?? []
    const messages = rows.map((row: { id: number; payload: Record<string, unknown> }) => {
      const outer = row.payload
      const item = (outer.data ?? outer) as Record<string, unknown>
      const key = (item.key ?? {}) as Record<string, unknown>
      const jid = String(key.remoteJid ?? '')
      const rawMessage = (item.message ?? {}) as Record<string, unknown>
      const content = (rawMessage.message ?? rawMessage) as Record<string, unknown>
      const text = String(content.conversation ?? (content.extendedTextMessage as Record<string, unknown> | undefined)?.text ?? (content.imageMessage as Record<string, unknown> | undefined)?.caption ?? (content.videoMessage as Record<string, unknown> | undefined)?.caption ?? (content.documentMessage as Record<string, unknown> | undefined)?.caption ?? '')
      const type = String(item.messageType ?? '')
      const mediaLabel = type.toLowerCase().includes('image') ? 'Imagem recebida' : type.toLowerCase().includes('audio') ? 'Áudio recebido' : type.toLowerCase().includes('document') ? 'Documento recebido' : ''
      // O webhook não transporta arquivos binários; represente a notificação sem criar player ou imagem vazios.
      const kind = 'text'
      const stamp = Number(item.messageTimestamp ?? Date.now() / 1000)
      return {
        cursor: Number(row.id),
        message: {
          id: String(key.id ?? row.id), chatJid: jid, phone: jid.split('@')[0].split(':')[0], name: String(item.pushName ?? ''),
          fromMe: Boolean(key.fromMe), kind, text: text || mediaLabel, timestamp: stamp < 10_000_000_000 ? stamp * 1000 : stamp
        }
      }
    }).filter((x: { message: { phone: string; chatJid: string; fromMe: boolean; kind: string } }) => x.message.phone && x.message.chatJid && !x.message.fromMe)
    // Avance também sobre eventos enviados pelo próprio celular ou ignorados,
    // senão a mesma página volta a ser lida indefinidamente.
    return json({ messages, cursor: rows.at(-1)?.id ?? after })
  }

  const { data: rows } = await admin.from('platform_secrets').select('key, value').in('key', ['evolution_url', 'evolution_api_key'])
  const cfg = Object.fromEntries((rows ?? []).map((r: { key: string; value: string }) => [r.key, r.value])) as Record<string, string>
  if (!cfg.evolution_url || !cfg.evolution_api_key) return json({ error: 'evolution_nao_configurada' }, 503)
  let base: URL
  try { base = new URL(cfg.evolution_url) } catch { return json({ error: 'url_evolution_invalida' }, 503) }
  if (base.protocol !== 'https:' && base.hostname !== 'localhost') return json({ error: 'url_evolution_invalida' }, 503)

  const instance = `icchat${String(member.tenant_id).replaceAll('-', '')}`
  const call = async (path: string, method = 'GET', payload?: unknown) => {
    const response = await fetch(new URL(path.replace(/^\//, ''), base.toString().replace(/\/$/, '') + '/'), {
      method, headers: { apikey: cfg.evolution_api_key, 'content-type': 'application/json' },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) })
    })
    const raw = await response.text()
    let data: Record<string, unknown> = {}
    try { data = JSON.parse(raw) as Record<string, unknown> } catch { /* resposta sem JSON */ }
    if (!response.ok) throw new Error(`evolution_${response.status}`)
    return data
  }
  const stateFrom = (data: Record<string, unknown>) => {
    const inst = (data.instance ?? data) as Record<string, unknown>
    const state = String(inst.state ?? inst.status ?? data.state ?? '').toLowerCase()
    return state === 'open' || state === 'connected' || state === 'conectado' ? 'conectado' : 'desconectado'
  }
  const qrFrom = (data: Record<string, unknown>) => {
    const q = (data.qrcode ?? data.qr ?? data) as Record<string, unknown>
    const image = String(q.base64 ?? q.qrcode ?? q.code ?? '')
    if (!image) return undefined
    return image.startsWith('data:image/') ? image : image.startsWith('iVBOR') ? `data:image/png;base64,${image}` : image
  }

  try {
    if (action === 'start') {
      let { data: hookKey } = await admin.from('whatsapp_webhook_keys').select('token').eq('tenant_id', member.tenant_id).maybeSingle()
      if (!hookKey) {
        const { data } = await admin.from('whatsapp_webhook_keys').insert({ tenant_id: member.tenant_id }).select('token').single()
        hookKey = data
      }
      if (!hookKey?.token) return json({ error: 'webhook_indisponivel' }, 503)
      const hookUrl = `${Deno.env.get('SUPABASE_URL')}/functions/v1/whatsapp-evolution-hook?tenant=${encodeURIComponent(member.tenant_id)}&token=${encodeURIComponent(hookKey.token)}`
      try {
        await call('instance/create', 'POST', {
          instanceName: instance, integration: 'WHATSAPP-BAILEYS', qrcode: true,
          webhook: { url: hookUrl, byEvents: false, base64: false, events: ['MESSAGES_UPSERT'] }
        })
      }
      catch (e) {
        // Uma instância existente é normal ao reconectar; outros erros seguem para o usuário.
        if (!(e instanceof Error) || !/evolution_(400|409|422)/.test(e.message)) throw e
      }
      try {
        await call(`webhook/set/${encodeURIComponent(instance)}`, 'POST', {
          enabled: true, url: hookUrl, webhookByEvents: false, webhookBase64: false, events: ['MESSAGES_UPSERT']
        })
      } catch (e) { console.error('Não foi possível configurar o webhook da Evolution:', e) }
      let result: Record<string, unknown>
      try { result = await call(`instance/connect/${encodeURIComponent(instance)}`) }
      catch { result = await call(`instance/connectionState/${encodeURIComponent(instance)}`) }
      const status = stateFrom(result)
      return json({ status: status === 'conectado' ? status : 'qr', qr: qrFrom(result) })
    }
    if (action === 'state') {
      const result = await call(`instance/connectionState/${encodeURIComponent(instance)}`)
      const status = stateFrom(result)
      if (status === 'conectado') return json({ status })
      let qr: string | undefined
      try { qr = qrFrom(await call(`instance/connect/${encodeURIComponent(instance)}`)) } catch { /* QR ainda não disponível */ }
      return json({ status: qr ? 'qr' : 'desconectado', qr })
    }
    if (action === 'logout') {
      await call(`instance/logout/${encodeURIComponent(instance)}`, 'DELETE')
      return json({ status: 'desconectado' })
    }
    const number = String(body.phone ?? '').replace(/\D/g, '')
    if (number.length < 10 || number.length > 15) return json({ error: 'numero_invalido' }, 400)
    if (action === 'sendText') {
      const text = String(body.text ?? '').trim()
      if (!text || text.length > 4000) return json({ error: 'mensagem_invalida' }, 400)
      const result = await call(`message/sendText/${encodeURIComponent(instance)}`, 'POST', { number, text })
      return json({ id: String(((result.key ?? {}) as Record<string, unknown>).id ?? crypto.randomUUID()), jid: `${number}@s.whatsapp.net` })
    }
    const media = body.media
    if (!media?.base64 || media.base64.length > 20_000_000 || !['image', 'video', 'document', 'audio'].includes(media.kind ?? '')) return json({ error: 'midia_invalida' }, 400)
    const result = await call(`message/sendMedia/${encodeURIComponent(instance)}`, 'POST', {
      number, mediatype: media.kind, mimetype: media.mime ?? 'application/octet-stream', media: media.base64,
      fileName: media.fileName, caption: media.caption
    })
    return json({ id: String(((result.key ?? {}) as Record<string, unknown>).id ?? crypto.randomUUID()), jid: `${number}@s.whatsapp.net` })
  } catch (e) {
    const reason = e instanceof Error ? e.message : ''
    console.error('Evolution API:', reason)
    return json({ error: reason.startsWith('evolution_') ? 'evolution_indisponivel' : 'evolution_erro' }, 502)
  }
})
