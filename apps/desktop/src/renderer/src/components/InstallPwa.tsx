import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'

interface InstallPrompt extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>
}

export function InstallPwa() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null)
  const [showHelp, setShowHelp] = useState(false)
  const [installed, setInstalled] = useState(() => matchMedia('(display-mode: standalone)').matches)

  useEffect(() => {
    const capture = (event: Event) => {
      event.preventDefault()
      setPrompt(event as InstallPrompt)
    }
    const onInstalled = () => { setInstalled(true); setPrompt(null) }
    window.addEventListener('beforeinstallprompt', capture)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', capture)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [])

  if (installed) return null
  return (
    <div className="mt-3">
      <button type="button" className="lp-link inline-flex min-h-10 items-center gap-2 text-sm font-semibold" aria-expanded={!prompt ? showHelp : undefined}
        onClick={async () => {
          if (!prompt) { setShowHelp(!showHelp); return }
          setPrompt(null)
          try { if ((await prompt.prompt()).outcome === 'accepted') setInstalled(true) }
          catch { setShowHelp(true) }
        }}>
        <Plus className="size-4" aria-hidden="true" /> Instalar versão web
      </button>
      {showHelp && <p className="mt-1 text-sm text-[var(--lp-ink-2)]">No menu do navegador, escolha “Instalar aplicativo”. No Safari do iPhone, toque em Compartilhar e depois em “Adicionar à Tela de Início”.</p>}
    </div>
  )
}
