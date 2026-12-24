import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { calm, Phone, src, useSeen } from './parts'

const VIEWS = [
  { id: 'dash', tab: 'Dashboard', line: 'The whole month. One look.' },
  { id: 'board', tab: 'Rent board', line: 'Who’s paid. Who hasn’t.' },
  { id: 'pay', tab: 'Payments', line: 'Every shilling has a door number.' },
  { id: 'meters', tab: 'Water & electricity', line: 'Meters read. Bills done.' },
  { id: 'reports', tab: 'Owner statements', line: 'The landlord’s copy, ready.' },
] as const
const Shot = ({ name, phone, on, alt }: { name: string; phone?: boolean; on: boolean; alt: string }) => {
  const [a, b, w, h] = phone ? [390, 780, 390, 844] : [1200, 2400, 1440, 900]
  return <img className="sh-img" data-on={on} src={src(name, a)} srcSet={`${src(name, a)} ${a}w, ${src(name, b)} ${b}w`} sizes={phone ? '(min-width: 1024px) 260px, 46vw' : '(min-width: 1280px) 1080px, (min-width: 640px) 88vw, 150vw'} width={w} height={h} alt={on ? alt : ''} aria-hidden={!on} loading="lazy" decoding="async" draggable={false} />
}

/** The real screens. They turn by themselves until someone picks one, and lean towards the pointer. */
export function Showcase() {
  const [ref, seen] = useSeen<HTMLElement>('-15% 0px')
  const [at, setAt] = useState(0)
  const [auto, setAuto] = useState(() => !calm())
  const [loaded, setLoaded] = useState(false)
  const tabs = useRef<Array<HTMLButtonElement | null>>([])
  const stage = useRef<HTMLDivElement>(null)
  useEffect(() => { if (seen) setLoaded(true) }, [seen])
  useEffect(() => {
    if (!auto || !seen) return
    const t = setTimeout(() => setAt((n) => (n + 1) % VIEWS.length), 5000)
    return () => clearTimeout(t)
  }, [auto, seen, at])
  useEffect(() => { // keep the chosen tab in view on a phone, without moving the page
    const el = tabs.current[at], bar = el?.parentElement
    if (el && bar) bar.scrollTo({ left: el.offsetLeft - (bar.clientWidth - el.offsetWidth) / 2, behavior: calm() ? 'auto' : 'smooth' })
  }, [at])
  const go = (n: number) => { setAuto(false); setLoaded(true); setAt(n) }
  const keys = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const n = (at + step + VIEWS.length) % VIEWS.length
    go(n); tabs.current[n]?.focus({ preventScroll: true })
  }
  const lean = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || calm() || !stage.current) return
    const r = e.currentTarget.getBoundingClientRect()
    stage.current.style.setProperty('--x', String((e.clientX - r.left) / r.width - 0.5))
    stage.current.style.setProperty('--y', String((e.clientY - r.top) / r.height - 0.5))
  }
  const rest = () => { stage.current?.style.setProperty('--x', '0'); stage.current?.style.setProperty('--y', '0') }
  const v = VIEWS[at]
  return (
    <section id="app" ref={ref} className="sh" aria-label="The app">
      <div className="mx-auto max-w-[1180px] px-5 sm:px-10">
        <h2 key={v.id} className="h2 sh-line text-center text-white">{v.line}</h2>
        <div role="tablist" aria-label="Screens" className="sh-tabs" onKeyDown={keys}>
          {VIEWS.map((x, i) => (
            <button key={x.id} ref={(el) => { tabs.current[i] = el }} type="button" role="tab" id={`tab-${x.id}`} aria-controls="screen" aria-selected={i === at} tabIndex={i === at ? 0 : -1} onClick={() => go(i)}>
              {x.tab}{i === at && auto && seen && <i key={at} />}
            </button>
          ))}
        </div>
        <div role="tabpanel" id="screen" aria-labelledby={`tab-${v.id}`} className="sh-area" onPointerMove={lean} onPointerLeave={rest}>
          <div ref={stage} className="sh-stage">
            <div className="sh-desk"><div>{VIEWS.map((x, i) => (loaded || i === 0) && <Shot key={x.id} name={x.id} on={i === at} alt={`${x.tab} on a computer`} />)}</div></div>
            <Phone className="sh-phone">{VIEWS.map((x, i) => (loaded || i === 0) && <Shot key={x.id} phone name={`${x.id}-m`} on={i === at} alt={`${x.tab} on a phone`} />)}</Phone>
          </div>
        </div>
        <p className="mt-8 text-center text-[13px] text-white/85">Sample agency. Names and figures are made up.</p>
      </div>
    </section>
  )
}
