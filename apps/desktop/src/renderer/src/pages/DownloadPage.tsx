import { Navigate } from 'react-router'
import { ArrowDownToLine } from 'lucide-react'
import { useState } from 'react'
import { IcLogo } from '@/components/brand'
import { useAuth } from '@/lib/auth'
import { useSeo } from '@/lib/seo'
import { supabase } from '@/lib/supabase'

const installer = 'IC-Chat-Setup-0.6.3.exe'

export function DownloadPage() {
  const { session, loading } = useAuth()
  const [busy, setBusy] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  useSeo({ title: 'Baixar IC Chat', description: 'Baixe o aplicativo IC Chat para Windows.', path: '/download', noindex: true })

  if (loading) return <main className="grid min-h-screen place-items-center text-sm text-muted">Verificando seu acesso…</main>
  if (!session) return <Navigate to="/login" replace state={{ from: '/download' }} />

  async function download() {
    if (!supabase) return
    setBusy(true)
    setUnavailable(false)
    try {
      const { data, error } = await supabase.storage.from('icchat-installers').createSignedUrl(installer, 60, { download: installer })
      if (error || !data?.signedUrl) { setUnavailable(true); return }
      window.location.assign(data.signedUrl)
    } catch {
      setUnavailable(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-background px-5 py-10">
      <section className="w-full max-w-lg rounded-3xl border border-border bg-surface p-8 text-center shadow-sm sm:p-10">
        <IcLogo className="mx-auto mb-8" />
        <h1 className="text-2xl font-bold">Aplicativo IC Chat</h1>
        <p className="mt-3 text-sm leading-6 text-muted">Conectado como <b className="break-all text-foreground">{session.user.email}</b>.</p>
        <button type="button" onClick={() => void download()} disabled={busy} className="mt-7 inline-flex h-12 items-center gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-60">
          <ArrowDownToLine className="size-4" /> {busy ? 'Preparando download…' : 'Baixar para Windows'}
        </button>
        {unavailable && <p role="status" className="mt-4 rounded-xl bg-surface-2 p-4 text-sm text-muted">O instalador está indisponível no momento. Você pode continuar usando a versão web.</p>}
        <p className="mt-4 text-xs text-muted">Windows 10 ou superior · versão 0.6.3</p>
      </section>
    </main>
  )
}
