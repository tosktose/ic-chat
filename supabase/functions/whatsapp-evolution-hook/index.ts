// Webhook privado por empresa. A URL contém um token aleatório que não é exposto ao navegador.
// As mensagens são gravadas e a IA é executada aqui para continuar atendendo com o painel fechado.
import { createClient } from 'npm:@supabase/supabase-js@2'

type Json = Record<string, unknown>
type AiConfig = {
  enabled?: boolean; name?: string; tone?: string; instructions?: string; emojis?: boolean
  schedule?: 'sempre' | 'fora' | 'fila'; monthlyLimit?: number
  tools?: { agenda?: boolean; agendar?: boolean; precos?: boolean; historico?: boolean }
  handoff?: { pedido?: boolean; reclamacao?: boolean; incerteza?: boolean; foraAssunto?: boolean }
}

const asObj = (v: unknown): Json => v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {}
const str = (v: unknown, fallback = '') => typeof v === 'string' ? v : fallback
const norm = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
const fmtTime = (d: Date) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(d)
const localParts = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d)
const localDate = (d: Date) => { const p = localParts(d); return `${p.find((x) => x.type === 'year')?.value}-${p.find((x) => x.type === 'month')?.value}-${p.find((x) => x.type === 'day')?.value}` }
const minutes = (v: unknown) => { const [h, m] = str(v, '00:00').split(':').map(Number); return h * 60 + m }
const hhmm = (v: number) => `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`
const plusDays = (iso: string, days: number) => { const [y, m, d] = iso.split('-').map(Number); const next = new Date(Date.UTC(y, m - 1, d + days)); return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}` }

async function processEvent(admin: any, tenantId: string, eventId: number, item: Json, evolutionUrl: string, evolutionKey: string) {
  const messageKey = asObj(item.key)
  const providerId = str(messageKey.id)
  const jid = str(messageKey.remoteJid)
  const fromMe = messageKey.fromMe === true
  const phone = jid.split('@')[0].split(':')[0].replace(/\D/g, '')
  const raw = asObj(item.message)
  const content = asObj(raw.message ?? raw)
  const text = str(content.conversation, str(asObj(content.extendedTextMessage).text, str(asObj(content.imageMessage).caption, str(asObj(content.documentMessage).caption, str(asObj(content.videoMessage).caption)))))
  const timestampValue = Number(item.messageTimestamp ?? Date.now() / 1000)
  const sentAt = new Date(timestampValue < 10_000_000_000 ? timestampValue * 1000 : timestampValue)

  if (!providerId || !phone || jid.endsWith('@g.us')) {
    await admin.from('whatsapp_events').update({ ai_processed_at: new Date().toISOString(), ai_claimed_at: null, ai_error: null }).eq('id', eventId)
    return
  }

  let contact: any = (await admin.from('contacts').select('id,name,phone,notes,extra').eq('tenant_id', tenantId).eq('phone', phone).limit(1).maybeSingle()).data
  if (!contact) {
    const { data, error } = await admin.from('contacts').insert({ tenant_id: tenantId, name: str(item.pushName, phone), phone, source: 'WhatsApp' }).select('id,name,phone,notes,extra').single()
    if (error) throw error
    contact = data
  } else if (item.pushName && contact.name === phone) {
    await admin.from('contacts').update({ name: str(item.pushName) }).eq('tenant_id', tenantId).eq('id', contact.id)
    contact.name = str(item.pushName)
  }
  if (!contact) throw new Error('Não foi possível carregar o contato')

  let conv: any = (await admin.from('conversations').select('id,status,ai_enabled,assigned_to,unread,extra').eq('tenant_id', tenantId).eq('contact_id', contact.id).eq('channel', 'whatsapp').maybeSingle()).data
  if (!conv) {
    const { data, error } = await admin.from('conversations').insert({ tenant_id: tenantId, contact_id: contact.id, channel: 'whatsapp', status: 'nova', unread: fromMe ? 0 : 1, last_message: text || 'Mensagem recebida', last_time: fmtTime(sentAt), extra: { waJid: jid } }).select('id,status,ai_enabled,assigned_to,unread,extra').single()
    if (error) throw error
    conv = data
  }
  if (!conv) throw new Error('Não foi possível carregar a conversa')

  const isText = Boolean(text)
  const messageExtra = { serverAiProcessed: !fromMe, waJid: jid, pushName: str(item.pushName) }
  const { error: messageError } = await admin.from('messages').upsert({
    tenant_id: tenantId, conversation_id: conv.id, sender_type: fromMe ? 'agent' : 'contact', kind: isText ? 'text' : 'text',
    content: text || (str(item.messageType).toLowerCase().includes('audio') ? 'Áudio recebido' : 'Mídia recebida'),
    provider_message_id: providerId, sent_at: sentAt.toISOString(), status: fromMe ? 'sent' : null, extra: messageExtra
  }, { onConflict: 'tenant_id,provider_message_id', ignoreDuplicates: true })
  if (messageError) throw messageError
  await admin.from('conversations').update({
    last_message: text || (fromMe ? 'Mídia enviada' : 'Mídia recebida'), last_time: fmtTime(sentAt),
    unread: fromMe ? conv.unread : Number(conv.unread ?? 0) + 1, extra: { ...asObj(conv.extra), waJid: jid }, updated_at: new Date().toISOString()
  }).eq('tenant_id', tenantId).eq('id', conv.id)
  await admin.from('whatsapp_events').update({ crm_saved_at: new Date().toISOString() }).eq('id', eventId)

  // Mensagens enviadas pelo próprio aparelho são salvas, mas nunca respondidas pela IA.
  if (fromMe || !isText || !conv.ai_enabled || conv.assigned_to || asObj(conv.extra).assignee || !['nova', 'ia'].includes(str(conv.status, 'nova'))) {
    await admin.from('whatsapp_events').update({ ai_processed_at: new Date().toISOString(), ai_claimed_at: null, ai_error: null }).eq('id', eventId)
    return
  }

  const [{ data: aiRow }, { data: companyRow }, { data: secretRows }, { data: subscription }] = await Promise.all([
    admin.from('tenant_ai_settings').select('settings').eq('tenant_id', tenantId).maybeSingle(),
    admin.from('company_settings').select('data').eq('tenant_id', tenantId).maybeSingle(),
    admin.from('platform_secrets').select('key,value').in('key', ['openrouter_api_key', 'openrouter_model', 'openrouter_base_url', 'evolution_url', 'evolution_api_key']),
    admin.from('subscriptions').select('plan,status,trial_ends_at,current_period_ends_at').eq('tenant_id', tenantId).maybeSingle()
  ])
  const settings = asObj(aiRow?.settings)
  const cfg = asObj(settings.config) as AiConfig
  const company = asObj(companyRow?.data)
  const info = asObj(company.info)
  const services = Array.isArray(company.services) ? company.services.map(asObj) : []
  const professionals = Array.isArray(company.professionals) ? company.professionals.map(asObj).filter((p) => p.active !== false) : []
  const bookingEnabled = asObj(asObj(company.automations).booking).enabled === true
  const secrets = Object.fromEntries((secretRows ?? []).map((r: { key: string; value: string }) => [r.key, r.value])) as Record<string, string>

  const expiry = subscription?.status === 'trialing' ? subscription.trial_ends_at : subscription?.current_period_ends_at
  if (!cfg.enabled || !subscription || !['active', 'trialing'].includes(subscription.status) || (expiry && Date.parse(expiry) <= Date.now()) || (subscription.status === 'active' && subscription.plan === 'start')) {
    await admin.from('whatsapp_events').update({ ai_processed_at: new Date().toISOString(), ai_claimed_at: null, ai_error: null }).eq('id', eventId)
    return
  }

  const local = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date())
  const part = (type: string) => local.find((x) => x.type === type)?.value ?? ''
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const dayIndex = weekdays.indexOf(part('weekday'))
  const currentMinutes = Number(part('hour')) * 60 + Number(part('minute'))
  const hours = Array.isArray(info.hours) ? asObj(info.hours[dayIndex]) : {}
  if (cfg.schedule === 'fora' && hours.open && currentMinutes >= Number(str(hours.start, '00:00').slice(0, 2)) * 60 + Number(str(hours.start, '00:00').slice(3, 5)) && currentMinutes < Number(str(hours.end, '00:00').slice(0, 2)) * 60 + Number(str(hours.end, '00:00').slice(3, 5))) {
    await admin.from('whatsapp_events').update({ ai_processed_at: new Date().toISOString(), ai_claimed_at: null, ai_error: null }).eq('id', eventId)
    return
  }

  const apiKey = secrets.openrouter_api_key
  if (!apiKey || !secrets.evolution_url || !secrets.evolution_api_key) throw new Error('Integração de IA ou Evolution não configurada no servidor')
  const { data: credits } = await admin.rpc('ai_summary', { p_tenant: tenantId })
  if (!credits || Number(asObj(credits).available) <= 0) {
    await admin.from('conversations').update({ status: 'humano', ai_enabled: false, extra: { ...asObj(conv.extra), handoffReason: 'créditos de IA esgotados' } }).eq('tenant_id', tenantId).eq('id', conv.id)
    await admin.from('whatsapp_events').update({ ai_processed_at: new Date().toISOString(), ai_claimed_at: null, ai_error: null }).eq('id', eventId)
    return
  }

  const monthlyLimit = Number(cfg.monthlyLimit ?? 0)
  if (monthlyLimit > 0) {
    const now = new Date()
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
    const { data: monthlyUsage, error: usageReadError } = await admin.from('ai_credit_ledger').select('tokens_in,tokens_out').eq('tenant_id', tenantId).eq('kind', 'uso').gte('created_at', monthStart)
    if (usageReadError) throw usageReadError
    const usedTokens = (monthlyUsage ?? []).reduce((total: number, row: { tokens_in: number; tokens_out: number }) => total + Number(row.tokens_in ?? 0) + Number(row.tokens_out ?? 0), 0)
    if (usedTokens >= monthlyLimit) {
      await admin.from('conversations').update({ status: 'humano', ai_enabled: false, extra: { ...asObj(conv.extra), handoffReason: 'limite mensal da IA atingido' } }).eq('tenant_id', tenantId).eq('id', conv.id)
      await admin.from('whatsapp_events').update({ ai_processed_at: new Date().toISOString(), ai_claimed_at: null, ai_error: null }).eq('id', eventId)
      return
    }
  }

  let availableSlots: { date: string; time: string; serviceId: string; service: string; professionalId: string; professional: string }[] = []
  if (cfg.tools?.agenda && bookingEnabled && services.length && professionals.length) {
    const today = localDate(new Date())
    const { data: busyRows, error: busyError } = await admin.from('appointments').select('starts_at,ends_at,professional_id,extra,status').eq('tenant_id', tenantId).gte('starts_at', new Date().toISOString()).lt('starts_at', new Date(Date.now() + 9 * 86400_000).toISOString())
    if (busyError) throw busyError
    const busy = (busyRows ?? []).map((row: any) => {
      const start = localParts(new Date(row.starts_at))
      const end = localParts(new Date(row.ends_at))
      const part = (p: Intl.DateTimeFormatPart[], type: string) => p.find((x) => x.type === type)?.value ?? ''
      return { date: `${part(start, 'year')}-${part(start, 'month')}-${part(start, 'day')}`, pro: str(asObj(row.extra).professionalId, str(row.professional_id)), from: Number(part(start, 'hour')) * 60 + Number(part(start, 'minute')), to: Number(part(end, 'hour')) * 60 + Number(part(end, 'minute')), status: str(row.status) }
    }).filter((row: { status?: string }) => row.status !== 'cancelado' && row.status !== 'faltou')
    for (let offset = 0; offset <= 7 && availableSlots.length < 8; offset++) {
      const date = plusDays(today, offset)
      const [year, month, day] = date.split('-').map(Number)
      const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
      const dayHours = asObj(Array.isArray(info.hours) ? info.hours[weekday] : undefined)
      if (dayHours.open !== true) continue
      for (const service of services) {
        const duration = Math.max(5, Number(service.minutes) || 30)
        for (const pro of professionals) {
          const serviceIds = Array.isArray(pro.serviceIds) ? pro.serviceIds.map(String) : []
          if (serviceIds.length && !serviceIds.includes(str(service.id))) continue
          const startAt = Math.max(minutes(dayHours.start), offset === 0 ? Math.ceil((Number(localParts(new Date()).find((x) => x.type === 'hour')?.value ?? 0) * 60 + Number(localParts(new Date()).find((x) => x.type === 'minute')?.value ?? 0) + 1) / 30) * 30 : minutes(dayHours.start))
          const endAt = minutes(dayHours.end)
          for (let at = startAt; at + duration <= endAt; at += 30) {
            if (dayHours.lunchStart && dayHours.lunchEnd && at < minutes(dayHours.lunchEnd) && at + duration > minutes(dayHours.lunchStart)) continue
            if (busy.some((b: { date: string; pro: string; from: number; to: number }) => b.date === date && b.pro === str(pro.id) && at < b.to && at + duration > b.from)) continue
            availableSlots.push({ date, time: hhmm(at), serviceId: str(service.id), service: str(service.name), professionalId: str(pro.id), professional: str(pro.name) })
            if (availableSlots.length >= 8) break
          }
          if (availableSlots.length >= 8) break
        }
        if (availableSlots.length >= 8) break
      }
    }
  }

  const { data: historyRows, error: historyError } = await admin.from('messages').select('sender_type,kind,content').eq('tenant_id', tenantId).eq('conversation_id', conv.id).order('sent_at', { ascending: false }).limit(24)
  if (historyError) throw historyError
  const history = (historyRows ?? []).reverse().filter((m: any) => m.sender_type === 'contact' || m.sender_type === 'ai' || m.sender_type === 'agent').map((m: any) => ({ role: m.sender_type === 'contact' ? 'user' : 'assistant', content: m.content || (m.kind === 'audio' ? '[cliente enviou áudio]' : '') })).filter((m: { content: string }) => m.content)
  const tone = cfg.tone === 'formal' ? 'formal e educado' : cfg.tone === 'descontraido' ? 'descontraído e leve' : 'amigável e acolhedor'
  const serviceLines = services.map((s) => `- ${str(s.name)} · ${Number(s.minutes) || 30} min${cfg.tools?.precos ? ` · R$ ${Number(s.price ?? 0).toFixed(2).replace('.', ',')}` : ''}`).join('\n')
  const proLines = professionals.map((p) => `- ${str(p.name)}${p.specialty ? ` (${str(p.specialty)})` : ''}`).join('\n')
  const knowledge = (Array.isArray(settings.knowledge) ? settings.knowledge : []).map((k) => `- ${str(asObj(k).title)}: ${str(asObj(k).content)}`).join('\n').slice(0, 12000)
  const handoffRules = [
    cfg.handoff?.pedido !== false && 'o cliente pedir para falar com uma pessoa',
    cfg.handoff?.reclamacao !== false && 'houver reclamação ou problema com atendimento',
    cfg.handoff?.incerteza !== false && 'a resposta não estiver nas informações fornecidas',
    cfg.handoff?.foraAssunto !== false && 'o assunto for fora dos serviços da empresa'
  ].filter(Boolean).join('; ')
  const system = [
    `Você é ${str(cfg.name, 'Assistente')}, assistente virtual de ${str(info.name, 'uma empresa')}, pelo WhatsApp.`,
    `Responda em português do Brasil, em até 3 frases, com tom ${tone}. ${cfg.emojis === false ? 'Não use emojis.' : 'Use emojis com moderação.'}`,
    'Responda apenas com informações fornecidas. Nunca invente preços, disponibilidade ou agendamentos.',
    handoffRules ? `Transfira para a equipe quando: ${handoffRules}. Avise o cliente e finalize com [[TRANSFERIR: motivo curto]].` : 'Não transfira se puder responder com segurança.',
    cfg.instructions ? `Instruções da empresa: ${str(cfg.instructions).slice(0, 5000)}` : '',
    `Empresa: ${str(info.name)}. Segmento: ${str(info.segmentCustom, str(info.segment))}. Endereço: ${str(info.address)}. Telefone: ${str(info.phone)}. Instagram: ${str(info.instagram)}.`,
    `Serviços:\n${serviceLines || 'Não há serviços cadastrados.'}`,
    `Profissionais:\n${proLines || 'Não há profissionais cadastrados.'}`,
    cfg.tools?.agenda ? (bookingEnabled && availableSlots.length
      ? `Horários disponíveis na agenda do IC Chat (use somente estes):\n${availableSlots.map((slot) => `- ${slot.date} ${slot.time} · ${slot.service} · ${slot.professional}`).join('\n')}`
      : 'Não foi possível confirmar horários livres. Não ofereça horários; transfira pedidos de agenda para a equipe.') : '',
    `Base de conhecimento:\n${knowledge || 'Sem artigos cadastrados.'}`,
    `Cliente: ${str(contact.name)}. Telefone: ${phone}.`,
    cfg.tools?.agenda && cfg.tools?.agendar && bookingEnabled
      ? 'Só marque depois que o cliente confirmar explicitamente um dos horários disponíveis. Depois da confirmação, finalize sua resposta com [[AGENDAR: AAAA-MM-DD HH:MM | Nome exato do serviço | Nome exato do profissional]].'
      : 'Você não pode marcar horários: transfira pedidos de agendamento para a equipe.',
  ].filter(Boolean).join('\n\n')
  const base = (secrets.openrouter_base_url || 'https://openrouter.ai/api/v1').replace(/\/$/, '')
  const configuredModel = secrets.openrouter_model?.trim()
  const models = [...new Set([...(configuredModel && (configuredModel === 'openrouter/free' || configuredModel.endsWith(':free')) ? [configuredModel] : []), 'openrouter/free', 'meta-llama/llama-3.3-70b-instruct:free', 'google/gemma-3-27b-it:free'])].slice(0, 3)
  const aiResponse = await fetch(`${base}/chat/completions`, {
    method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ models, max_tokens: 400, messages: [{ role: 'system', content: system }, ...history] })
  })
  const aiOut = await aiResponse.json().catch(() => ({}))
  if (!aiResponse.ok) throw new Error(`Provedor de IA recusou (${aiResponse.status})`)
  let answer = str(asObj(asObj(asObj(aiOut).choices instanceof Array ? (asObj(aiOut).choices as unknown[])[0] : {}).message).content).trim()
  const transfer = /\[\[\s*TRANSFERIR\s*:?\s*([^\]]*)\]\]/i.exec(answer)
  const bookingCommand = /\[\[\s*AGENDAR\s*:\s*(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})\s*\|\s*([^|\]]+)\|\s*([^\]]+)\]\]/i.exec(answer)
  let shouldHandoff = Boolean(transfer || (/\[\[\s*AGENDAR/i.test(answer) && !bookingCommand))
  answer = answer.replace(/\[\[[^\]]*\]\]/g, '').trim()
  if (bookingCommand) {
    const slotDate = bookingCommand[1]
    const slotTime = bookingCommand[2].padStart(5, '0')
    const slotService = services.find((s) => norm(str(s.name)) === norm(bookingCommand[3].trim()))
    const slotPro = professionals.find((p) => norm(str(p.name)) === norm(bookingCommand[4].trim()))
    const latestUser = [...history].reverse().find((m: { role: string }) => m.role === 'user') as { content: string } | undefined
    const previousAssistant = [...history].reverse().find((m: { role: string }) => m.role === 'assistant') as { content: string } | undefined
    const confirmed = Boolean(latestUser && /\b(sim|confirmo|pode marcar|pode agendar|quero esse|fechado|combinado)\b/i.test(latestUser.content) && previousAssistant && previousAssistant.content.includes(slotTime))
    const listed = availableSlots.some((slot) => slot.date === slotDate && slot.time === slotTime && slot.serviceId === str(slotService?.id) && slot.professionalId === str(slotPro?.id))
    if (cfg.tools?.agenda && cfg.tools?.agendar && bookingEnabled && slotService && slotPro && confirmed && listed) {
      const { data: booking, error: bookingError } = await admin.rpc('book_appointment', {
        p_tenant: tenantId, p_service_id: str(slotService.id), p_professional_id: str(slotPro.id),
        p_date: slotDate, p_start: slotTime, p_name: str(contact.name), p_phone: phone
      })
      if (bookingError) throw bookingError
      if (asObj(booking).ok === true) {
        const [y, m, d] = slotDate.split('-')
        answer = `Agendamento confirmado: ${str(slotService.name)} em ${d}/${m}/${y} às ${slotTime} com ${str(slotPro.name)}.${answer ? ` ${answer}` : ''}`
      } else {
        answer = 'Esse horário acabou de ficar indisponível. Vou chamar alguém da equipe para encontrar outra opção.'
        shouldHandoff = true
      }
    } else {
      answer = 'Vou chamar alguém da equipe para confirmar esse horário com você.'
      shouldHandoff = true
    }
  }
  if (shouldHandoff) {
    if (!answer) answer = 'Vou chamar alguém da equipe para te ajudar, só um instante!'
    await admin.from('conversations').update({ status: 'humano', ai_enabled: false, extra: { ...asObj(conv.extra), handoffReason: transfer?.[1]?.trim() || 'agendamento solicitado' } }).eq('tenant_id', tenantId).eq('id', conv.id)
  }

  const usage = asObj(asObj(aiOut).usage)
  const { error: usageError } = await admin.rpc('ai_record_usage', { p_tenant: tenantId, p_tokens_in: Number(usage.prompt_tokens ?? 0), p_tokens_out: Number(usage.completion_tokens ?? 0), p_note: 'Atendimento WhatsApp em nuvem' })
  if (usageError) console.error('Não foi possível registrar o consumo de IA:', usageError.message)

  let baseUrl: URL
  try { baseUrl = new URL(secrets.evolution_url) } catch { throw new Error('URL da Evolution inválida') }
  const instance = `icchat${tenantId.replaceAll('-', '')}`
  const send = await fetch(new URL(`message/sendText/${encodeURIComponent(instance)}`, baseUrl.toString().replace(/\/$/, '') + '/'), {
    method: 'POST', headers: { apikey: secrets.evolution_api_key, 'content-type': 'application/json' }, body: JSON.stringify({ number: phone, text: answer })
  })
  const sent = asObj(await send.json().catch(() => ({})))
  if (!send.ok) throw new Error(`Evolution não enviou resposta (${send.status})`)
  const sentId = str(asObj(sent.key).id, crypto.randomUUID())
  const replyAt = new Date().toISOString()
  await admin.from('messages').upsert({ tenant_id: tenantId, conversation_id: conv.id, sender_type: 'ai', kind: 'text', content: answer, status: 'sent', provider_message_id: sentId, sent_at: replyAt, extra: { serverAiReply: true } }, { onConflict: 'tenant_id,provider_message_id', ignoreDuplicates: true })
  await admin.from('conversations').update({ last_message: `IA: ${answer}`, last_time: fmtTime(new Date(replyAt)), status: shouldHandoff ? 'humano' : 'ia', ai_enabled: !shouldHandoff, updated_at: replyAt }).eq('tenant_id', tenantId).eq('id', conv.id)
  await admin.from('whatsapp_events').update({ ai_processed_at: replyAt, ai_claimed_at: null, ai_error: null }).eq('id', eventId)
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method_not_allowed', { status: 405 })
  const url = new URL(req.url)
  const tenant = url.searchParams.get('tenant') ?? ''
  const token = url.searchParams.get('token') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(tenant) || !/^[0-9a-f-]{36}$/i.test(token)) return new Response('unauthorized', { status: 401 })

  const admin: any = (createClient as any)(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { db: { schema: 'ic_chat' } })
  const { data: key } = await admin.from('whatsapp_webhook_keys').select('tenant_id').eq('tenant_id', tenant).eq('token', token).maybeSingle()
  if (!key) return new Response('unauthorized', { status: 401 })

  let payload: Json
  try { payload = asObj(await req.json()) } catch { return new Response('bad_request', { status: 400 }) }
  if (!str(payload.event).toUpperCase().includes('MESSAGES_UPSERT')) return Response.json({ ok: true })
  const data = Array.isArray(payload.data) ? payload.data.map(asObj) : [asObj(payload.data ?? payload)]
  const rows = data.flatMap((item) => {
    const id = str(asObj(item.key).id)
    return id ? [{ tenant_id: tenant, provider_message_id: id, payload: { event: payload.event, data: item } }] : []
  })
  if (!rows.length) return Response.json({ ok: true })
  const { error } = await admin.from('whatsapp_events').upsert(rows, { onConflict: 'tenant_id,provider_message_id', ignoreDuplicates: true })
  if (error) {
    console.error('Não foi possível salvar mensagem Evolution:', error.message)
    return new Response('storage_error', { status: 500 })
  }

  const { data: secrets } = await admin.from('platform_secrets').select('key,value').in('key', ['evolution_url', 'evolution_api_key'])
  const cfg = Object.fromEntries((secrets ?? []).map((r: { key: string; value: string }) => [r.key, r.value])) as Record<string, string>
  try {
    for (const row of rows) {
      const item = asObj(row.payload.data)
      const providerId = str(asObj(item.key).id)
      const { data: event } = await admin.from('whatsapp_events').select('id,ai_processed_at,ai_claimed_at').eq('tenant_id', tenant).eq('provider_message_id', providerId).maybeSingle()
      if (!event || event.ai_processed_at) continue
      const now = new Date().toISOString()
      const { data: claimed } = await admin.from('whatsapp_events').update({ ai_claimed_at: now, ai_error: null }).eq('id', event.id).is('ai_processed_at', null).is('ai_claimed_at', null).select('id').maybeSingle()
      if (!claimed) continue
      try {
        await processEvent(admin, tenant, Number(event.id), item, cfg.evolution_url ?? '', cfg.evolution_api_key ?? '')
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : 'Falha no processamento'
        console.error('Falha ao processar evento do WhatsApp:', message)
        await admin.from('whatsapp_events').update({ ai_claimed_at: null, ai_error: message.slice(0, 300) }).eq('id', event.id)
        return new Response('processing_error', { status: 500 })
      }
    }
  } catch (cause) {
    console.error('Falha no processamento do webhook:', cause instanceof Error ? cause.message : cause)
    return new Response('processing_error', { status: 500 })
  }
  return Response.json({ ok: true })
})
