import { ArrowLeft, ArrowRight, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import mascotSprites from '@/assets/icchat-mascot.webp'
import { HOME_FAQ, type FaqItem } from '@/seo/pages'
import './landing-mascot.css'

const tour = [
  { id: 'funcionalidades', title: 'Conheça os recursos', text: 'Veja como a caixa de entrada, o CRM e a agenda ajudam a organizar o atendimento.' },
  { id: 'como-funciona', title: 'Veja como funciona', text: 'Acompanhe o caminho da primeira conversa até o retorno ao cliente.' },
  { id: 'planos', title: 'Compare os planos', text: 'Confira os recursos de cada plano e comece com 7 dias grátis.' }
]

type View = { kind: 'home' } | { kind: 'answer'; faq: FaqItem } | { kind: 'tour'; step: number }

const action = 'flex min-h-11 w-full items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-left text-sm font-medium text-slate-800 hover:border-sky-300 hover:bg-sky-50 focus-visible:outline-2 focus-visible:outline-sky-600'
const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600'

function Mascot({ waving = false }: { waving?: boolean }) {
  return <span aria-hidden="true" className={`landing-mascot-sprite ${waving ? 'landing-mascot-wave' : 'landing-mascot-idle'}`} style={{ backgroundImage: `url(${mascotSprites})` }} />
}

export function LandingMascot({ supportEmail }: { supportEmail?: string | null }) {
  const [view, setView] = useState<View | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const launcher = useRef<HTMLButtonElement>(null)
  const step = view?.kind === 'tour' ? tour[view.step] : null

  useEffect(() => {
    if (view) heading.current?.focus({ preventScroll: true })
  }, [view])

  function close() {
    setView(null)
    launcher.current?.focus({ preventScroll: true })
  }

  function goToStep(index: number) {
    setView({ kind: 'tour', step: index })
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    document.getElementById(tour[index].id)?.scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth' })
  }

  return (
    <div className="landing-mascot-dock fixed z-50 flex flex-col items-start gap-2.5 text-slate-900">
      {view && (
        <section id="icchat-assistant" role="dialog" aria-labelledby="icchat-assistant-title"
          onKeyDown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); close() } }}
          className="flex max-h-[calc(100dvh-7rem)] w-[min(23rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_16px_50px_-12px_rgb(15_23_42/.28)]">
          <header className="flex shrink-0 items-center gap-3 border-b border-slate-200 p-3">
            <div className="grid size-12 shrink-0 place-items-center rounded-xl bg-sky-50"><Mascot key={step?.id ?? 'assistant'} waving /></div>
            <h2 ref={heading} tabIndex={-1} id="icchat-assistant-title" className="min-w-0 flex-1 text-sm font-semibold outline-none">{step ? 'Tour do IC Chat' : 'Assistente do IC Chat'}</h2>
            <button type="button" aria-label="Fechar assistente" onClick={close} className="grid size-10 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-sky-600"><X className="size-4" aria-hidden="true" /></button>
          </header>
          <div key={view.kind} className="min-h-0 overflow-y-auto overscroll-contain p-4">
            {view.kind === 'home' && (
              <>
                <p className="mb-3 text-sm leading-6 text-slate-600">Oi! Quer conhecer o IC Chat ou tirar uma dúvida?</p>
                <button type="button" onClick={() => goToStep(0)} className={`${primary} mb-4 w-full`}>Iniciar tour guiado <ArrowRight className="size-4" aria-hidden="true" /></button>
                <div className="grid gap-2">
                  {HOME_FAQ.map((faq) => <button key={faq.q} type="button" className={action} onClick={() => setView({ kind: 'answer', faq })}>{faq.q}</button>)}
                  {supportEmail && <a className={action} href={`mailto:${supportEmail}`}>Falar com a equipe por e-mail</a>}
                </div>
              </>
            )}
            {view.kind === 'answer' && (
              <>
                <h3 className="text-sm font-semibold">{view.faq.q}</h3>
                <p className="mt-2 text-sm leading-6 text-slate-700">{view.faq.a}</p>
                <button type="button" onClick={() => setView({ kind: 'home' })} className={`${action} mt-4`}><ArrowLeft className="size-4" aria-hidden="true" /> Voltar às perguntas</button>
              </>
            )}
            {view.kind === 'tour' && step && (
              <>
                <p className="text-xs font-medium text-slate-600">Etapa {view.step + 1} de {tour.length}</p>
                <h3 className="mt-1 text-sm font-semibold">{step.title}</h3>
                <p className="mt-2 text-sm leading-6 text-slate-700">{step.text}</p>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                  <button type="button" onClick={() => view.step > 0 ? goToStep(view.step - 1) : setView({ kind: 'home' })} className="inline-flex min-h-11 items-center gap-2 rounded-xl px-2 text-sm font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-sky-600"><ArrowLeft className="size-4" aria-hidden="true" /> Voltar</button>
                  {view.step < tour.length - 1
                    ? <button type="button" onClick={() => goToStep(view.step + 1)} className={primary}>Próxima etapa <ArrowRight className="size-4" aria-hidden="true" /></button>
                    : <Link to="/cadastro" className={primary}>Começar teste grátis <ArrowRight className="size-4" aria-hidden="true" /></Link>}
                </div>
              </>
            )}
          </div>
        </section>
      )}
      <button ref={launcher} type="button" aria-label={view ? 'Recolher assistente' : 'Abrir assistente do IC Chat'} aria-expanded={Boolean(view)} aria-controls={view ? 'icchat-assistant' : undefined}
        onClick={() => view ? close() : setView({ kind: 'home' })}
        className="landing-mascot-launcher grid size-16 place-items-center rounded-2xl border border-sky-200 bg-sky-50 shadow-[0_7px_20px_-7px_rgb(15_23_42/.36)] hover:border-sky-400 hover:bg-sky-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700">
        <Mascot />
      </button>
    </div>
  )
}
