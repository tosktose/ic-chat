import { useEffect, useState } from 'react'
import { Download, Monitor, X } from 'lucide-react'
import { CONSENT_EVENT, getConsent, OPEN_PREFS_EVENT } from '@/lib/consent'

interface InstallPrompt extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>
}

const dismissKey = 'icchat.pwa-invite.dismissed'

function wasDismissed() {
  try { return localStorage.getItem(dismissKey) === '1' } catch { return false }
}

export function InstallPwa() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null)
  const [showHelp, setShowHelp] = useState(false)
  const [consentChosen, setConsentChosen] = useState(() => Boolean(getConsent()))
  const [dismissed, setDismissed] = useState(wasDismissed)
  const [manualOpen, setManualOpen] = useState(false)
  const [installed, setInstalled] = useState(() =>
    matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )

  useEffect(() => {
    const capture = (event: Event) => {
      event.preventDefault()
      setPrompt(event as InstallPrompt)
    }
    const onInstalled = () => { setInstalled(true); setPrompt(null) }
    const onConsent = () => setConsentChosen(true)
    const onCookiePreferences = () => setManualOpen(false)
    window.addEventListener('beforeinstallprompt', capture)
    window.addEventListener('appinstalled', onInstalled)
    window.addEventListener(CONSENT_EVENT, onConsent)
    window.addEventListener(OPEN_PREFS_EVENT, onCookiePreferences)
    return () => {
      window.removeEventListener('beforeinstallprompt', capture)
      window.removeEventListener('appinstalled', onInstalled)
      window.removeEventListener(CONSENT_EVENT, onConsent)
      window.removeEventListener(OPEN_PREFS_EVENT, onCookiePreferences)
    }
  }, [])

  if (installed) return null
  const open = consentChosen && (!dismissed || manualOpen)

  function dismiss() {
    setDismissed(true)
    setManualOpen(false)
    setShowHelp(false)
    try { localStorage.setItem(dismissKey, '1') } catch { /* vale nesta visita */ }
  }

  async function install() {
    if (!prompt) { setShowHelp(true); return }
    setPrompt(null)
    try {
      if ((await prompt.prompt()).outcome === 'accepted') setInstalled(true)
      else dismiss()
    } catch { setShowHelp(true) }
  }

  return (
    <div className="mt-3">
      <button type="button" className="lp-link inline-flex min-h-10 items-center gap-2 text-sm font-semibold" aria-expanded={open}
        onClick={() => { setManualOpen(true); if (!prompt) setShowHelp(true) }}>
        <Download className="size-4" aria-hidden="true" /> Instalar versão web
      </button>
      {open && (
        <section role="dialog" aria-labelledby="icchat-pwa-title" aria-describedby="icchat-pwa-description"
          className="fixed inset-x-3 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-[70] mx-auto max-w-xl rounded-2xl border border-slate-200 bg-white p-4 text-slate-900 shadow-2xl sm:bottom-5 sm:p-5 [body:has([data-cookie-banner])_&]:invisible">
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-blue-700"><Monitor className="size-5" aria-hidden="true" /></span>
            <div className="min-w-0 flex-1">
              <h2 id="icchat-pwa-title" className="text-base font-semibold">Instalar o IC Chat</h2>
              <p id="icchat-pwa-description" className="mt-1 text-sm text-slate-600">Adicione o IC Chat ao seu dispositivo e abra o painel em uma janela própria.</p>
            </div>
            <button type="button" aria-label="Fechar convite de instalação" onClick={dismiss} className="grid size-9 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100"><X className="size-4" aria-hidden="true" /></button>
          </div>
          {showHelp && <p role="status" className="mt-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-700">Abra o menu do navegador e procure “Instalar aplicativo” ou “Adicionar à tela inicial”. No iPhone, abra no Safari e toque em Compartilhar → Adicionar à Tela de Início.</p>}
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button type="button" onClick={dismiss} className="min-h-10 rounded-xl px-4 text-sm font-semibold text-slate-700 hover:bg-slate-100">Agora não</button>
            <button type="button" onClick={() => void install()} className="min-h-10 rounded-xl bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800">Instalar</button>
          </div>
        </section>
      )}
    </div>
  )
}
