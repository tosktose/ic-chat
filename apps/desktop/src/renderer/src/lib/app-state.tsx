import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { appointments as seedAppointments, sessionUsers, type Appointment, type Role, type User } from '@/data/mock'
import { useAuth } from '@/lib/auth'
import { isWebApp, supabase } from '@/lib/supabase'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { clearKey, saveKey, storedKey, validateLicense, type LicenseReason, type LicenseResult } from '@/lib/license'

/** Estados da licença (seção 5.8 do documento do projeto) */
export type LicenseState = 'ativa' | 'teste' | 'vencendo' | 'carencia' | 'restrito'

export interface LicenseInfo {
  state: LicenseState
  plan: 'Start' | 'Pro' | 'Business'
  key: string
  expiresAt: string
  daysLeft: number
  pcsUsed: number
  pcsMax: number | null
  lastCheck: string
  /** Motivo do bloqueio (quando a licença não vale) */
  reason?: LicenseReason
  /** Verificando a chave no servidor ao abrir o app */
  checking?: boolean
}

interface AppState {
  /** Perfil logado: define o painel e o menu que a pessoa vê */
  role: Role
  me: User
  /** Nome que o cliente vê nas mensagens (padrão: primeiro nome) */
  myDisplayName: string
  myPhone?: string
  /** Salva nome, nome exibido e celular do usuário logado — reflete no sistema todo */
  updateMyProfile: (p: ProfileOverride) => Promise<void>
  /** Aplica as alterações de perfil a qualquer usuário (listas, conversas, painel) */
  resolveUser: <U extends User | undefined>(u: U) => U
  /** Meu status: define se a URA pode me encaminhar clientes */
  myPresence: 'online' | 'away' | 'busy'
  setMyPresence: (p: 'online' | 'away' | 'busy') => void
  signIn: (role: Role) => void
  /** Foto do usuário logado (data URL) */
  myPhoto?: string
  setMyPhoto: (url?: string) => void
  /** Agendamentos (em memória até o Core estar ligado) */
  /** Agendamentos ativos (sem os cancelados) */
  appointments: Appointment[]
  /** Todos, inclusive cancelados (relatórios e indicadores) */
  appointmentLog: Appointment[]
  addAppointment: (a: Omit<Appointment, 'id'>) => Appointment
  updateAppointment: (id: string, patch: Partial<Appointment>) => void
  /** 'cancelado' remove o horário da agenda */
  setAppointmentStatus: (id: string, status: Appointment['status'] | 'cancelado') => void
  /** Janela "Novo agendamento", abre de qualquer tela (opcionalmente já com o cliente) */
  apptDialog: { open: boolean; contactId?: string }
  openNewAppointment: (contactId?: string) => void
  closeNewAppointment: () => void
  /** Mensagens do analista saem com o nome dele em negrito (o WhatsApp é um só, da empresa) */
  signature: boolean
  setSignature: (v: boolean) => void
  license: LicenseInfo
  /** Valida a chave no servidor de licenças e, se valer, ativa neste computador */
  activateLicense: (key: string) => Promise<LicenseResult>
  /** Remove a chave deste computador */
  deactivateLicense: () => void
  sidebarCollapsed: boolean
  setSidebarCollapsed: (v: boolean) => void
  sidebarHidden: boolean
  setSidebarHidden: (v: boolean) => void
  commandOpen: boolean
  setCommandOpen: (v: boolean) => void
}

export interface ProfileOverride {
  name?: string
  displayName?: string
  phone?: string
}

const Ctx = createContext<AppState | null>(null)

const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const hhmm = (d: Date) => d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })

/** Linha do banco → agendamento da tela (data e hora no fuso do computador; profissional fica em extra) */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function rowToAppointment(row: any): Appointment {
  const start = new Date(row.starts_at)
  const end = new Date(row.ends_at)
  const extra = (row.extra ?? {}) as Partial<Appointment>
  return {
    ...extra,
    id: String(row.id),
    contactId: String(row.contact_id ?? extra.contactId ?? ''),
    professionalId: String(extra.professionalId ?? row.professional_id ?? ''),
    service: row.service_name ?? extra.service ?? '',
    start: hhmm(start),
    end: hhmm(end),
    date: localDay(start),
    status: row.status,
    origin: row.origin,
    price: Number(row.amount ?? 0)
  } as Appointment
}

function roleForSession(session: ReturnType<typeof useAuth>['session'], isPlatformAdmin: boolean, tenantRole: string | null): Role {
  if (isPlatformAdmin) return 'superadmin'
  const raw = tenantRole ?? session?.user.app_metadata?.role
  return raw === 'agent' || raw === 'analyst' || raw === 'analista' ? 'analista' : 'gerente'
}

export function AppStateProvider({ children }: { children: ReactNode }) {
  const { session, isPlatformAdmin, tenantRole, loading: authLoading } = useAuth()
  const tenantIdRef = useRef<string | undefined>(undefined)
  const [license, setLicense] = useState<LicenseInfo>(() =>
    isWebApp
      ? { state: 'ativa', plan: 'Pro', key: '', expiresAt: '', daysLeft: 0, pcsUsed: 0, pcsMax: null, lastCheck: '' }
      : { state: 'ativa', plan: 'Pro', key: storedKey(), expiresAt: '', daysLeft: 0, pcsUsed: 0, pcsMax: null, lastCheck: 'verificando…', checking: true }
  )
  const applyLicense = (key: string, r: LicenseResult) => {
    const plan = r.kind === 'anual' || r.kind === 'trimestral' ? 'Business' : 'Pro'
    setLicense((l) => {
      if (!r.valid) return { ...l, key, state: 'restrito', reason: r.reason, checking: false, lastCheck: 'agora' }
      if (!r.expiresAt) return { ...l, key, checking: false, reason: undefined } // sem rede, dentro da tolerância
      const days = r.daysLeft ?? 0
      const state: LicenseState = r.kind === 'teste' ? (days <= 3 ? 'vencendo' : 'teste') : days <= 7 ? 'vencendo' : 'ativa'
      return { ...l, key, plan, state, reason: undefined, checking: false, daysLeft: days, expiresAt: new Date(r.expiresAt).toLocaleDateString('pt-BR'), pcsMax: r.maxDevices ?? null, lastCheck: 'agora' }
    })
  }
  // Web: o plano vem da assinatura real da empresa no banco (teste de 7 dias, ativa, pendente...)
  useEffect(() => {
    if (!isWebApp || !supabase || !session || authLoading || isPlatformAdmin) return
    let alive = true
    void supabase.schema('ic_chat').from('subscriptions').select('plan, status, trial_ends_at, current_period_ends_at').maybeSingle().then(({ data }) => {
      if (!alive || !data) return
      const end = new Date(data.status === 'trialing' ? data.trial_ends_at : data.current_period_ends_at ?? data.trial_ends_at)
      const days = Math.ceil((end.getTime() - Date.now()) / 86400000)
      const state: LicenseState =
        data.status === 'trialing' ? (days >= 0 ? 'teste' : 'restrito')
        : data.status === 'active' ? (days < 0 ? 'carencia' : days <= 3 ? 'vencendo' : 'ativa')
        : 'restrito'
      const plan = data.plan === 'business' ? 'Business' : data.plan === 'start' ? 'Start' : 'Pro'
      setLicense((l) => ({ ...l, state, plan, daysLeft: days, expiresAt: end.toLocaleDateString('pt-BR'), lastCheck: 'agora' }))
    })
    return () => { alive = false }
  }, [session, authLoading, isPlatformAdmin])

  // Desktop: confere a licença ao abrir e a cada 12 horas (inadimplente é bloqueado na próxima conferência)
  useEffect(() => {
    if (isWebApp) return
    let alive = true
    const check = async () => {
      const key = storedKey()
      const r = await validateLicense(key, window.icchat?.isDesktop ? 'Computador IC Chat' : undefined)
      if (alive) applyLicense(key, r)
    }
    void check()
    const t = window.setInterval(() => void check(), 12 * 3600_000)
    return () => { alive = false; clearInterval(t) }
  }, [])
  const [sidebarCollapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('icchat.sidebar') === 'collapsed'
    } catch {
      return false
    }
  })
  const [sidebarHidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem('icchat.sidebar.hidden') === '1'
    } catch {
      return false
    }
  })
  const [commandOpen, setCommandOpen] = useState(false)
  // App instalado: agendamentos vêm do banco local; navegador: exemplos
  const appMode = Boolean(window.icchat?.db)
  const [appointments, setAppointments] = useState<Appointment[]>(appMode || isWebApp ? [] : seedAppointments)
  useEffect(() => {
    let active = true
    if (appMode) {
      void window.icchat!.db.load().then(async (r) => {
        if (!r.ok || !active) return
        const local = r.data.appointments as Appointment[]
        setAppointments(local)
        if (!session || !supabase) return
        try {
          const api = supabase.schema('ic_chat')
          const { error: provisionError } = await api.rpc('ensure_tenant_for_current_user', { requested_company: null })
          if (provisionError) throw provisionError
          const { data: member, error: memberError } = await api.from('tenant_members').select('tenant_id').eq('user_id', session.user.id).maybeSingle()
          if (memberError) throw memberError
          if (!member?.tenant_id) throw new Error('Empresa não encontrada para esta conta.')
          const tenantId = String(member.tenant_id)
          tenantIdRef.current = tenantId
          const marker = `icchat.appointments-sync.v1.${tenantId}`
          if (!localStorage.getItem(marker)) {
            const { data: existing, error } = await api.from('appointments').select('id')
            if (error) throw error
            const ids = new Set((existing ?? []).map((row) => String(row.id)))
            for (const a of local.filter((item) => !ids.has(item.id))) {
              const date = a.date ?? new Date().toISOString().slice(0, 10)
              const startsAt = new Date(`${date}T${a.start}:00`).toISOString()
              const endsAt = new Date(`${date}T${a.end}:00`).toISOString()
              const { error: saveError } = await api.from('appointments').upsert({ id: a.id, tenant_id: tenantId, contact_id: a.contactId || null, professional_id: null, service_name: a.service, starts_at: startsAt, ends_at: endsAt, status: a.status, origin: a.origin, amount: a.price, extra: { ...a, professionalId: a.professionalId } }, { onConflict: 'id' })
              if (saveError) throw saveError
            }
            localStorage.setItem(marker, '1')
          }
          const { data, error } = await api.from('appointments').select('*').order('starts_at')
          if (error) throw error
          if (!active) return
          const remote = (data ?? []).map((row) => {
            const start = new Date(row.starts_at)
            const end = new Date(row.ends_at)
            return { ...(row.extra ?? {}), id: String(row.id), contactId: String(row.contact_id ?? ''), professionalId: String(row.professional_id ?? ''), service: row.service_name ?? '', start: start.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), end: end.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), date: start.toISOString().slice(0, 10), status: row.status, origin: row.origin, price: Number(row.amount ?? 0) } as Appointment
          })
          setAppointments(remote)
          for (const appointment of remote) void window.icchat?.db.upsert('appointment', appointment.id, appointment)
        } catch (error) { console.error('IC Chat appointments sync:', error) }
      })
    } else if (isWebApp && session && supabase) {
      void (async () => {
        const { data, error } = await supabase.schema('ic_chat').from('appointments').select('*').order('starts_at')
        if (error) throw error
        if (!active) return
        setAppointments((data ?? []).map(rowToAppointment))
      })().catch((error: unknown) => console.error('IC Chat appointments:', error))
    } else if (isWebApp) setAppointments([])
    return () => { active = false }
  }, [appMode, session?.user.id])
  useEffect(() => {
    if (!supabase || !session) return
    let active = true
    let channel: RealtimeChannel | undefined
    void (async () => {
      const api = supabase!.schema('ic_chat')
      const { data: member, error } = await api.from('tenant_members').select('tenant_id').eq('user_id', session.user.id).maybeSingle()
      if (error || !member?.tenant_id || !active) return
      const tenantId = String(member.tenant_id)
      tenantIdRef.current = tenantId
      channel = supabase!.channel(`ic-chat-appointments:${tenantId}`).on(
        'postgres_changes', { event: '*', schema: 'ic_chat', table: 'appointments', filter: `tenant_id=eq.${tenantId}` },
        () => {
          void api.from('appointments').select('*').eq('tenant_id', tenantId).order('starts_at').then(({ data, error: loadError }) => {
            if (loadError || !active) return
            const rows = (data ?? []).map((row) => {
              const start = new Date(row.starts_at)
              const end = new Date(row.ends_at)
              return { ...(row.extra ?? {}), id: String(row.id), contactId: String(row.contact_id ?? ''), professionalId: String(row.professional_id ?? ''), service: row.service_name ?? '', start: start.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), end: end.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), date: start.toISOString().slice(0, 10), status: row.status, origin: row.origin, price: Number(row.amount ?? 0) } as Appointment
            })
            setAppointments(rows)
            if (appMode) for (const appointment of rows) void window.icchat?.db.upsert('appointment', appointment.id, appointment)
          })
        }
      ).subscribe()
    })()
    return () => { active = false; if (channel) void supabase!.removeChannel(channel) }
  }, [session?.user.id, appMode])
  const saveAppt = (a: Appointment) => {
    if (appMode) void window.icchat?.db.upsert('appointment', a.id, a)
    // Também grava online (quando há conta): a página pública de agendamento enxerga o horário ocupado
    if (!session || !supabase) return
    void (async () => {
      if (!tenantIdRef.current) {
        const { data, error } = await supabase.schema('ic_chat').from('tenant_members').select('tenant_id').eq('user_id', session.user.id).maybeSingle()
        if (error) throw error
        tenantIdRef.current = data?.tenant_id
      }
      if (!tenantIdRef.current) throw new Error('Empresa não encontrada para esta conta.')
      const now = new Date()
      const date = a.date ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
      const startsAt = new Date(`${date}T${a.start}:00`).toISOString()
      const endsAt = new Date(`${date}T${a.end}:00`).toISOString()
      const { error } = await supabase.schema('ic_chat').from('appointments').upsert({ id: a.id, tenant_id: tenantIdRef.current, contact_id: appMode ? null : a.contactId || null, professional_id: null, service_name: a.service, starts_at: startsAt, ends_at: endsAt, status: a.status, origin: a.origin, amount: a.price, extra: { ...a, professionalId: a.professionalId } }, { onConflict: 'id' })
      if (error) throw error
    })().catch((error: unknown) => console.error('IC Chat appointments:', error))
  }
  const activeAppointments = useMemo(() => appointments.filter((a) => a.status !== 'cancelado'), [appointments])
  const [signature, setSignature] = useState(true)
  const [photos, setPhotos] = useState<Record<string, string | undefined>>({})
  const [profiles, setProfiles] = useState<Record<string, ProfileOverride>>(() => {
    try {
      return JSON.parse(localStorage.getItem('icchat.profiles') ?? '{}')
    } catch {
      return {}
    }
  })
  const [myPresence, setPresenceState] = useState<'online' | 'away' | 'busy'>(() => {
    try {
      const p = localStorage.getItem('icchat.presence')
      return p === 'away' || p === 'busy' ? p : 'online'
    } catch {
      return 'online'
    }
  })
  const [apptDialog, setApptDialog] = useState<{ open: boolean; contactId?: string }>({ open: false })
  const [role, setRole] = useState<Role>(() => {
    if (isWebApp) return 'gerente'
    try {
      const r = localStorage.getItem('icchat.role') as Role | null
      return r && r in sessionUsers ? r : 'gerente'
    } catch {
      return 'gerente'
    }
  })

  const activeRole = session?.user ? roleForSession(session, isPlatformAdmin, tenantRole) : role
  const activeUserId = session?.user.id ?? sessionUsers[activeRole].id
  const resolveUser = <U extends User | undefined>(u: U): U => {
    if (!u) return u
    let out: User = u
    if (profiles[u.id]?.name) out = { ...out, name: profiles[u.id].name! }
    if (u.id === activeUserId) out = { ...out, presence: myPresence }
    return out as U
  }
  const sessionName = String(session?.user.user_metadata?.full_name ?? session?.user.user_metadata?.name ?? session?.user.email?.split('@')[0] ?? 'Minha conta')

  return (
    <Ctx.Provider
      value={{
        role: activeRole,
        me: session?.user ? {
          id: session.user.id,
          name: profiles[activeUserId]?.name ?? sessionName,
          role: activeRole, presence: myPresence, activeChats: 0
        } : resolveUser(sessionUsers[activeRole]),
        myPresence,
        setMyPresence: (p) => {
          setPresenceState(p)
          try {
            localStorage.setItem('icchat.presence', p)
          } catch {
            /* ignore */
          }
        },
        myDisplayName: profiles[activeUserId]?.displayName || String(session?.user.user_metadata?.display_name ?? sessionName).split(' ')[0],
        myPhone: profiles[activeUserId]?.phone ?? (session?.user.user_metadata?.phone as string | undefined),
        resolveUser,
        updateMyProfile: async (p) => {
          const id = activeUserId
          setProfiles((all) => {
            const next = { ...all, [id]: { ...all[id], ...p } }
            try {
              localStorage.setItem('icchat.profiles', JSON.stringify(next))
            } catch {
              /* ignore */
            }
            return next
          })
          if (session?.user && supabase) {
            const { error } = await supabase.auth.updateUser({ data: {
              full_name: p.name ?? sessionName,
              display_name: p.displayName ?? p.name?.split(' ')[0] ?? sessionName.split(' ')[0],
              ...(p.phone === undefined ? {} : { phone: p.phone })
            } })
            if (error) throw error
          }
        },
        myPhoto:
          photos[activeUserId] ??
          (() => {
            try {
              return localStorage.getItem(`icchat.photo.${activeUserId}`) ?? undefined
            } catch {
              return undefined
            }
          })(),
        setMyPhoto: (url) => {
          const id = activeUserId
          setPhotos((p) => ({ ...p, [id]: url }))
          try {
            if (url) localStorage.setItem(`icchat.photo.${id}`, url)
            else localStorage.removeItem(`icchat.photo.${id}`)
          } catch {
            /* sem espaço: mantém só nesta sessão */
          }
        },
        appointments: activeAppointments,
        appointmentLog: appointments,
        addAppointment: (a) => {
          const appt: Appointment = { createdAt: Date.now(), createdBy: activeUserId, ...a, id: crypto.randomUUID() }
          setAppointments((list) => [...list, appt])
          saveAppt(appt)
          return appt
        },
        updateAppointment: (id, patch) =>
          setAppointments((list) =>
            list.map((x) => {
              if (x.id !== id) return x
              const next = { ...x, ...patch }
              saveAppt(next)
              return next
            })
          ),
        setAppointmentStatus: (id, status) =>
          setAppointments((list) => {
            if (status === 'cancelado' && !appMode) return list.filter((a) => a.id !== id)
            return list.map((a) => {
              if (a.id !== id) return a
              const next = { ...a, status }
              saveAppt(next)
              return next
            })
          }),
        apptDialog,
        openNewAppointment: (contactId) => setApptDialog({ open: true, contactId }),
        closeNewAppointment: () => setApptDialog({ open: false }),
        signIn: (r) => {
          setRole(r)
          try {
            localStorage.setItem('icchat.role', r)
          } catch {
            /* ignore */
          }
        },
        signature,
        setSignature,
        license,
        activateLicense: async (key) => {
          const clean = key.trim().toUpperCase()
          const r = await validateLicense(clean, window.icchat?.isDesktop ? 'Computador IC Chat' : undefined)
          if (r.valid) saveKey(clean)
          applyLicense(r.valid ? clean : storedKey(), r)
          return r
        },
        deactivateLicense: () => {
          clearKey()
          setLicense((l) => ({ ...l, key: '', state: 'restrito', reason: 'nokey', checking: false }))
        },
        sidebarCollapsed,
        setSidebarCollapsed: (v) => {
          setCollapsed(v)
          try {
            localStorage.setItem('icchat.sidebar', v ? 'collapsed' : 'expanded')
          } catch {
            /* ignore */
          }
        },
        sidebarHidden,
        setSidebarHidden: (v) => {
          setHidden(v)
          try {
            localStorage.setItem('icchat.sidebar.hidden', v ? '1' : '0')
          } catch {
            /* ignore */
          }
        },
        commandOpen,
        setCommandOpen
      }}
    >
      {children}
    </Ctx.Provider>
  )
}

export function useAppState(): AppState {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('useAppState fora do provider')
  return ctx
}
