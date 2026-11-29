import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { toast } from 'sonner'
import { useData } from '@/lib/data'
import { useNotifications } from '@/lib/notifications'
import { formatPhone } from '@/lib/utils'
import { isWebApp, supabase } from '@/lib/supabase'
import { useAuth } from '@/lib/auth'
import type { WaIncomingDTO, WaStateDTO } from '../../../preload/index.d'
import type { Conversation } from '@/data/mock'

/**
 * Ponte entre o serviço de WhatsApp (processo principal) e as telas.
 * Mensagens recebidas viram conversas no Atendimento; as enviadas saem pelo número da empresa.
 * Na web, usa a Evolution API através de uma Edge Function autenticada por empresa.
 */
interface Ctx {
  /** true quando há uma integração real disponível (Electron ou Evolution na web) */
  available: boolean
  state: WaStateDTO
  start: () => Promise<void>
  logout: () => Promise<void>
  /** Envia texto numa conversa. Devolve o id no WhatsApp ou lança erro. */
  sendText: (conv: Conversation, phone: string, text: string) => Promise<string>
  sendMedia: (conv: Conversation, phone: string, media: { blob: Blob; mime: string; fileName?: string; caption?: string; kind: 'image' | 'video' | 'document' | 'audio' }) => Promise<string>
}

const WaCtx = createContext<Ctx | null>(null)

const blobToBase64 = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.onerror = () => reject(r.error)
    r.readAsDataURL(b)
  })

const edgeMessages: Record<string, string> = {
  evolution_nao_configurada: 'A Evolution API ainda não foi configurada pelo Super Admin.',
  url_evolution_invalida: 'O endereço da Evolution API está inválido. Avise o suporte.',
  evolution_indisponivel: 'Não foi possível falar com a Evolution API. Tente novamente em instantes.',
  evolution_erro: 'A Evolution API não conseguiu concluir a conexão. Tente novamente.',
  empresa_nao_encontrada: 'Esta conta ainda não está vinculada a uma empresa.',
  sem_permissao: 'Somente o gerente da empresa pode conectar ou desconectar o WhatsApp.',
  acesso_inativo: 'A assinatura da empresa não está ativa.',
  nao_autenticado: 'Sua sessão expirou. Entre novamente para conectar o WhatsApp.'
}

async function evolutionError(error: unknown): Promise<Error> {
  let code = ''
  try { code = (await (error as { context?: Response }).context?.clone().json())?.error ?? '' } catch { /* resposta sem corpo JSON */ }
  return new Error(edgeMessages[code] ?? (error instanceof Error ? error.message : 'Falha na integração com a Evolution API.'))
}

export function WhatsAppProvider({ children }: { children: ReactNode }) {
  const api = window.icchat?.wa
  const { session, isPlatformAdmin, tenantRole, loading: authLoading } = useAuth()
  const webAvailable = isWebApp && Boolean(supabase)
  const [state, setState] = useState<WaStateDTO>({ status: 'desconectado' })
  const data = useData()
  const { notify } = useNotifications()
  const eventCursor = useRef(0)
  const { pathname, search } = useLocation()
  const dataRef = useRef(data)
  dataRef.current = data
  const openConvRef = useRef<string | null>(null)
  openConvRef.current = pathname.startsWith('/inbox') ? new URLSearchParams(search).get('c') : null

  // Mensagem recebida (ou enviada pelo celular) → contato + conversa + mensagem
  const onIncoming = useCallback(
    (m: WaIncomingDTO) => {
      const d = dataRef.current
      let contact = d.findContactByPhone(m.phone)
      if (!contact) {
        contact = d.addContact({ name: m.name || formatPhone(m.phone), phone: m.phone.startsWith('55') ? m.phone : m.phone, tags: [] })
      }
      const convId = d.openConversation(contact.id, 'whatsapp')
      const conv = d.conversations.find((c) => c.id === convId)!
      const patch: Partial<Conversation> = { waJid: m.chatJid }
      const time = new Date(m.timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      d.appendMessage(convId, {
        from: m.fromMe ? 'agent' : 'contact',
        author: m.fromMe ? 'Celular' : undefined,
        kind: m.kind,
        text: m.text,
        src: m.src,
        mime: m.mime,
        fileName: m.fileName,
        fileSize: m.fileSize,
        duration: m.seconds ? `${Math.floor(m.seconds / 60)}:${String(m.seconds % 60).padStart(2, '0')}` : undefined,
        time,
        at: m.timestamp,
        waId: m.id,
        status: m.fromMe ? 'sent' : undefined
      })
      if (!m.fromMe) {
        const isOpen = openConvRef.current === convId
        Object.assign(patch, { unread: isOpen ? 0 : conv.unread + 1 })
        // Cliente voltou depois de resolvida: novo atendimento, começa pela IA/URA
        if (conv.status === 'resolvida')
          Object.assign(patch, { status: 'nova', assignee: undefined, aiEnabled: true, queuedAt: undefined, handoffReason: undefined, assignedAt: undefined })
        if (!isOpen) {
          const preview = m.kind === 'text' ? m.text : m.kind === 'audio' ? '🎤 Áudio' : m.kind === 'image' ? '📷 Foto' : `📄 ${m.fileName}`
          notify({ kind: 'mensagem', title: contact.name, body: preview ?? '', link: `/inbox?c=${convId}` })
        }
      }
      d.updateConversation(convId, patch)
      // Automações (ex.: resposta "1"/"2" ao lembrete) escutam este evento
      if (!m.fromMe && m.kind === 'text')
        window.dispatchEvent(new CustomEvent('icchat:wa-incoming', { detail: { contactId: contact.id, conversationId: convId, text: m.text } }))
    },
    [notify]
  )

  useEffect(() => {
    if (!api) {
      if (!webAvailable || !session || authLoading || isPlatformAdmin) return
      let alive = true
      let refreshing = false
      const cursorKey = `icchat.wa.cursor.${session.user.id}`
      eventCursor.current = Number(localStorage.getItem(cursorKey) ?? 0) || 0
      const refresh = async () => {
        if (refreshing) return
        refreshing = true
        try {
          const [status, batch] = await Promise.all([
            supabase!.functions.invoke('whatsapp-evolution', { body: { action: 'state' } }),
            tenantRole === 'agent'
              ? Promise.resolve({ error: null, data: null })
              : supabase!.functions.invoke('whatsapp-evolution', { body: { action: 'pull', after: eventCursor.current } })
          ])
          if (!alive) return
          if (!status.error && status.data) setState(status.data as WaStateDTO)
          if (!batch.error && batch.data?.messages) {
            for (const entry of batch.data.messages as { cursor: number; message: WaIncomingDTO }[]) {
              // O webhook salva no banco antes de responder. Não replique a mesma
              // mensagem ao avançar o cursor do navegador.
              if (entry.message.id) {
                const { data: alreadySaved } = await supabase!.schema('ic_chat').from('messages')
                  .select('id').eq('provider_message_id', entry.message.id).maybeSingle()
                if (!alreadySaved) onIncoming(entry.message)
              } else onIncoming(entry.message)
              eventCursor.current = Math.max(eventCursor.current, entry.cursor)
            }
            localStorage.setItem(cursorKey, String(eventCursor.current))
          }
        } finally { refreshing = false }
      }
      void refresh()
      const timer = window.setInterval(() => void refresh(), 5000)
      return () => { alive = false; window.clearInterval(timer) }
    }
    void api.state().then((r) => r.ok && setState(r.data))
    return api.on((e) => {
      if (e.type === 'state') {
        const s = e.payload as WaStateDTO
        setState((prev) => {
          if (prev.status !== 'conectado' && s.status === 'conectado') toast.success('WhatsApp conectado', { description: s.me ? formatPhone(s.me.phone) : undefined })
          if (prev.status === 'conectado' && s.status === 'desconectado' && s.error) toast.error('WhatsApp desconectado', { description: s.error })
          return s
        })
      } else if (e.type === 'message') onIncoming(e.payload as WaIncomingDTO)
      else if (e.type === 'ack') {
        const a = e.payload as { id: string; status: 'delivered' | 'read' }
        dataRef.current.updateMessageByWaId(a.id, { status: a.status })
      }
    })
  }, [api, onIncoming, session, webAvailable, authLoading, isPlatformAdmin, tenantRole])

  const value = useMemo<Ctx>(
    () => ({
      available: Boolean(api || (webAvailable && session)),
      state,
      start: async () => {
        if (!api) {
          if (!webAvailable || !session) throw new Error('Entre na sua conta para conectar o WhatsApp pela web')
          const { data, error } = await supabase!.functions.invoke('whatsapp-evolution', { body: { action: 'start' } })
          if (error) throw await evolutionError(error)
          setState(data as WaStateDTO)
          return
        }
        const r = await api.start()
        if (!r.ok) toast.error('Não foi possível iniciar o WhatsApp', { description: r.error })
      },
      logout: async () => {
        if (!api) {
          const { data, error } = await supabase!.functions.invoke('whatsapp-evolution', { body: { action: 'logout' } })
          if (error) throw await evolutionError(error)
          setState(data as WaStateDTO)
          return
        }
        await api.logout()
      },
      sendText: async (conv, phone, text) => {
        if (!api) {
          if (!webAvailable || !session) throw new Error('WhatsApp indisponível: entre na sua conta')
          const { data, error } = await supabase!.functions.invoke('whatsapp-evolution', { body: { action: 'sendText', phone, text } })
          if (error) throw await evolutionError(error)
          return String(data.id)
        }
        const r = await api.sendText(conv.waJid ?? phone, text)
        if (!r.ok) throw new Error(r.error)
        if (!conv.waJid) dataRef.current.updateConversation(conv.id, { waJid: r.data.jid })
        return r.data.id
      },
      sendMedia: async (conv, phone, media) => {
        if (!api) {
          if (!webAvailable || !session) throw new Error('WhatsApp indisponível: entre na sua conta')
          const { data, error } = await supabase!.functions.invoke('whatsapp-evolution', {
            body: { action: 'sendMedia', phone, media: {
              base64: await blobToBase64(media.blob), mime: media.mime, fileName: media.fileName,
              caption: media.caption, kind: media.kind
            } }
          })
          if (error) throw await evolutionError(error)
          return String(data.id)
        }
        const r = await api.sendMedia(conv.waJid ?? phone, {
          base64: await blobToBase64(media.blob),
          mime: media.mime,
          fileName: media.fileName,
          caption: media.caption,
          kind: media.kind
        })
        if (!r.ok) throw new Error(r.error)
        if (!conv.waJid) dataRef.current.updateConversation(conv.id, { waJid: r.data.jid })
        return r.data.id
      }
    }),
    [api, state, session, webAvailable]
  )

  return <WaCtx.Provider value={value}>{children}</WaCtx.Provider>
}

export function useWhatsApp(): Ctx {
  const ctx = useContext(WaCtx)
  if (!ctx) throw new Error('useWhatsApp fora do WhatsAppProvider')
  return ctx
}
