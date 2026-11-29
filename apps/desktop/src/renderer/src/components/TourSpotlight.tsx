import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import './tour-spotlight.css'

export function TourSpotlight({ target }: { target: string }) {
  const [rect, setRect] = useState<DOMRect | null>(null)

  useEffect(() => {
    let element: Element | null = null
    let frame = 0
    setRect(null)
    const measure = () => {
      const next = document.querySelector(target)
      if (next !== element) {
        element?.removeAttribute('data-tour-focus')
        element = next
        if (!element?.hasAttribute('data-guide-workspace')) element?.setAttribute('data-tour-focus', '')
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        element?.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'center', inline: 'nearest' })
      }
      const bounds = element?.getBoundingClientRect()
      setRect(bounds && bounds.width && bounds.height && bounds.bottom > 0 && bounds.top < window.innerHeight ? bounds : null)
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    }
    const observer = new MutationObserver(schedule)
    const main = document.querySelector('main')
    if (main) observer.observe(main, { childList: true, subtree: true })
    window.addEventListener('scroll', schedule, true)
    window.addEventListener('resize', schedule)
    schedule()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      element?.removeAttribute('data-tour-focus')
      window.removeEventListener('scroll', schedule, true)
      window.removeEventListener('resize', schedule)
    }
  }, [target])

  if (!rect) return null
  return createPortal(
    <div aria-hidden="true" className="tour-spotlight" style={{
      left: Math.max(3, rect.left - 5),
      top: Math.max(3, rect.top - 5),
      width: Math.min(window.innerWidth - 6, rect.right + 5) - Math.max(3, rect.left - 5),
      height: Math.min(window.innerHeight - 3, rect.bottom + 5) - Math.max(3, rect.top - 5)
    }} />,
    document.body
  )
}
