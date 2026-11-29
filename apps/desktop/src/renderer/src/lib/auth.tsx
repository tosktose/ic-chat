import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AuthError, Session } from '@supabase/supabase-js'
import { isWebApp, supabase } from './supabase'
import { clearAffiliateOAuthSignup, consumeAffiliateOAuthSignup, captureAffiliateCode, prepareAffiliateOAuthSignup } from './affiliate'
import { getSiteUrl } from './site-url'

interface AuthContextValue {
  session: Session | null
  loading: boolean
  isPlatformAdmin: boolean
  tenantRole: string | null
  configured: boolean
  signIn: (email: string, password: string) => Promise<AuthError | null>
  signUp: (email: string, password: string, company: string) => Promise<{ error: AuthError | null; needsEmailConfirmation: boolean }>
  signInWithGoogle: (signup?: boolean, download?: boolean) => Promise<AuthError | null>
  signOut: () => Promise<void>
  /** Envia o e-mail de redefinição (o envio usa o SMTP/Resend configurado no Supabase) */
  requestPasswordReset: (email: string) => Promise<AuthError | null>
  updatePassword: (password: string) => Promise<AuthError | null>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(Boolean(supabase))
  const [platformRole, setPlatformRole] = useState<{ userId: string; admin: boolean; tenantRole: string | null } | null>(null)
  const userId = session?.user.id
  const roleLoading = Boolean(userId && platformRole?.userId !== userId)
  const isPlatformAdmin = Boolean(userId && platformRole?.userId === userId && platformRole.admin)

  useEffect(() => {
    if (!userId || !supabase) { setPlatformRole(null); return }
    let current = true
    const db = supabase.schema('ic_chat')
    void Promise.all([
      db.rpc('is_platform_admin'),
      db.from('tenant_members').select('role').eq('user_id', userId).maybeSingle()
    ]).then(([admin, member]) => {
      if (current) setPlatformRole({ userId, admin: !admin.error && admin.data === true, tenantRole: member.error ? 'agent' : member.data?.role ?? null })
    })
    return () => { current = false }
  }, [userId])

  useEffect(() => {
    if (!supabase) { setLoading(false); return }
    const client = supabase
    let mounted = true
    const completeOAuth = async () => {
      const session = await window.icchat?.auth.takeCallback()
      if (session && mounted) {
        const { error } = await client.auth.setSession(session)
        if (error) console.error('Falha ao concluir login do Google:', error.message)
      }
    }
    const unsubscribe = window.icchat?.auth.onCallback(() => { void completeOAuth() })
    void completeOAuth()
    void client.auth.getSession().then(({ data }) => {
      if (mounted) { setSession(data.session); setLoading(false) }
    })
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, next) => {
      setSession(next)
      setLoading(false)
    })
    return () => { mounted = false; unsubscribe?.(); subscription.unsubscribe() }
  }, [])

  // O OAuth não permite anexar metadados personalizados durante a criação do usuário.
  // Após o retorno, o banco valida a data da conta e grava a indicação uma única vez.
  useEffect(() => {
    if (!isWebApp || !supabase || !session?.user) return
    const pending = consumeAffiliateOAuthSignup()
    if (!pending) return
    void supabase.schema('ic_chat').rpc('claim_affiliate_referral', {
      p_code: pending.code,
      p_started_at: pending.startedAt
    }).then(({ error }) => {
      if (!error) clearAffiliateOAuthSignup()
    })
  }, [session?.user.id])

  const value = useMemo<AuthContextValue>(() => ({
    session,
    loading: loading || roleLoading,
    isPlatformAdmin,
    tenantRole: platformRole?.userId === userId ? platformRole?.tenantRole ?? null : null,
    configured: Boolean(supabase),
    signIn: async (email, password) => {
      if (!supabase) return new Error('Supabase não configurado') as AuthError
      const { error } = await supabase.auth.signInWithPassword({ email, password })
      return error
    },
    signUp: async (email, password, company) => {
      if (!supabase) return { error: new Error('Supabase não configurado') as AuthError, needsEmailConfirmation: false }
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
      options: {
        data: { company_name: company.trim(), app: 'icchat', affiliate_referral_code: captureAffiliateCode() },
        emailRedirectTo: getSiteUrl()
      }
      })
      return { error, needsEmailConfirmation: !error && !data.session }
    },
    signInWithGoogle: async (signup = false, download = false) => {
      if (!supabase) return new Error('Supabase não configurado') as AuthError
      if (signup) prepareAffiliateOAuthSignup()
      if (!isWebApp) {
        const { data, error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: { redirectTo: `${getSiteUrl()}/desktop-auth.html`, skipBrowserRedirect: true, queryParams: { access_type: 'offline', prompt: 'select_account' } }
        })
        if (error) return error
        const opened = await window.icchat?.auth.openOAuth(data.url)
        return opened?.ok ? null : new Error(opened?.error || 'Não foi possível abrir o navegador') as AuthError
      }
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: `${getSiteUrl()}${download ? '/download' : '/dashboard'}`, queryParams: { access_type: 'offline', prompt: 'select_account' } }
      })
      return error
    },
    signOut: async () => { if (supabase) await supabase.auth.signOut() },
    requestPasswordReset: async (email) => {
      if (!supabase) return new Error('Supabase não configurado') as AuthError
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${getSiteUrl()}/redefinir-senha` })
      return error
    },
    updatePassword: async (password) => {
      if (!supabase) return new Error('Supabase não configurado') as AuthError
      const { error } = await supabase.auth.updateUser({ password })
      return error
    }
  }), [session, loading, roleLoading, isPlatformAdmin, platformRole, userId])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth fora do AuthProvider')
  return value
}
