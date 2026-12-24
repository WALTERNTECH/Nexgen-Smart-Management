import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Link } from 'react-router-dom'
import { Pause, Play } from 'lucide-react'
import { Mark } from '../../components/Brand'
import { CARDS, STRIP } from './cards'
import { calm, Pill, useSeen } from './parts'

const N = CARDS.length
/** How far round the globe a card stays in view, in radians */
const EDGE = 1.3

/** Cards riding round a globe: they slide by themselves, and can be dragged. */
function Ring({ playing }: { playing: boolean }) {
  const [box, seen] = useSeen<HTMLDivElement>()
  const cards = useRef<Array<HTMLDivElement | null>>([])
  const s = useRef({ at: 0, speed: 0, goal: null as number | null, drag: null as null | { x: number; at: number; last: number; t: number; moved: boolean }, hover: false, focus: false })
  const place = () => {
    const w = box.current?.clientWidth ?? 1200
    const size = cards.current[0]?.offsetWidth ?? 214
    const R = Math.max(w * 0.62, size * 2.6), step = (size + (w < 640 ? 14 : 34)) / R
    cards.current.forEach((el, i) => {
      if (!el) return
      let d = (((i - s.current.at) % N) + N) % N
      if (d > N / 2) d -= N
      const a = d * step, on = Math.abs(a) < EDGE
      el.style.visibility = on ? 'visible' : 'hidden'
      if (!on) return
      el.style.transform = `translate(-50%, 0) translate3d(${Math.sin(a) * R}px, ${(1 - Math.cos(a)) * R * 0.17}px, ${(Math.cos(a) - 1) * R * 0.72}px) rotateY(${a * 50}deg) rotateZ(${a * 5}deg)`
      el.style.opacity = String(Math.min(1, (EDGE - Math.abs(a)) * 5))
      el.style.zIndex = String(100 - Math.round(Math.abs(d) * 10))
    })
    return size
  }
  useEffect(() => {
    place()
    const onSize = () => place()
    window.addEventListener('resize', onSize)
    if (!seen) return () => window.removeEventListener('resize', onSize)
    let id = 0, last = performance.now()
    const tick = (t: number) => {
      const dt = Math.min((t - last) / 1000, 0.05); last = t
      const c = s.current
      if (c.goal !== null) { const gap = c.goal - c.at; c.at += gap * Math.min(1, dt * 7); if (Math.abs(gap) < 0.002) { c.at = c.goal; c.goal = null; c.speed = 0 } }
      else if (!c.drag) {
        const cruise = playing && !c.hover && !c.focus && !calm() ? 0.34 : 0
        c.speed += (cruise - c.speed) * Math.min(1, dt * 2.6)
        c.at += c.speed * dt
      }
      place(); id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(id); window.removeEventListener('resize', onSize) }
  }, [seen, playing]) // eslint-disable-line react-hooks/exhaustive-deps

  const down = (e: PointerEvent) => { if (e.button) return; s.current.goal = null; s.current.drag = { x: e.clientX, at: s.current.at, last: e.clientX, t: performance.now(), moved: false } }
  const move = (e: PointerEvent) => {
    const c = s.current, d = c.drag
    if (!d) return
    if (!d.moved && Math.abs(e.clientX - d.x) > 5) { d.moved = true; box.current?.setPointerCapture(e.pointerId) }
    if (!d.moved) return
    const size = (cards.current[0]?.offsetWidth ?? 214) + 14, now = performance.now()
    c.at = d.at - (e.clientX - d.x) / size
    c.speed = Math.max(-9, Math.min(9, -(e.clientX - d.last) / size / Math.max((now - d.t) / 1000, 0.008)))
    d.last = e.clientX; d.t = now
  }
  const up = (e: PointerEvent) => {
    const c = s.current, d = c.drag
    c.drag = null
    if (d && !d.moved && e.type === 'pointerup') {
      const i = cards.current.findIndex((el) => el?.contains(e.target as Node))
      if (i >= 0) { let g = (((i - c.at) % N) + N) % N; if (g > N / 2) g -= N; c.goal = c.at + g }
    }
  }
  const keys = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault(); s.current.goal = Math.round(s.current.goal ?? s.current.at) + step
  }
  return (
    <div ref={box} className="rg" tabIndex={0} role="group" aria-roledescription="carousel" aria-label="What the app does. Use the arrow keys to look around." onKeyDown={keys}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') s.current.hover = true }} onPointerLeave={(e) => { s.current.hover = false; if (!s.current.drag?.moved) up(e) }}
      onFocus={(e) => { s.current.focus = e.currentTarget.matches(':focus-visible') }} onBlur={() => { s.current.focus = false }}>
      {CARDS.map((c, i) => <div key={c.id} ref={(el) => { cards.current[i] = el }} className="rg-c" role="img" aria-label={c.label}>{c.el}</div>)}
    </div>
  )
}

const LINKS = [['Reminders', '#reminders'], ['The app', '#app'], ['Try it', '#try'], ['Price', '#price']]

export function Hero() {
  const [playing, setPlaying] = useState(() => !calm())
  const [clip, setClip] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const video = useRef<HTMLVideoElement>(null)
  const [box, seen] = useSeen<HTMLElement>()
  useEffect(() => {
    const save = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
    if (calm() || save) { if (save) setPlaying(false); return }
    setClip(matchMedia('(max-width: 700px)').matches ? '/landing/hero-tall.mp4' : '/landing/hero-wide.mp4')
  }, [])
  useEffect(() => {
    const v = video.current
    if (!v) return
    if (playing && seen) void v.play().catch(() => undefined); else v.pause()
  }, [playing, seen, clip])
  return (
    <>
      <section ref={box} className="hr" aria-label="FPESA MarketSync">
        <picture><source media="(max-width: 700px)" srcSet="/landing/hero-tall.webp" /><img className="hr-bg" src="/landing/hero-wide.webp" alt="" fetchPriority="high" /></picture>
        {clip && <video ref={video} className="hr-bg" data-on={ready} src={clip} muted loop playsInline autoPlay preload="auto" aria-hidden onPlaying={() => setReady(true)} />}
        <header className="hr-nav">
          <Link to="/" className="flex items-center gap-2.5" aria-label="FPESA MarketSync"><Mark className="h-9 w-9" /><span className="whitespace-nowrap text-[17px] font-semibold tracking-[-.02em] text-white">FPESA MarketSync</span></Link>
          <nav aria-label="Main" className="mono hidden items-center gap-9 lg:flex">{LINKS.map(([l, h]) => <a key={h} href={h}>{l}</a>)}</nav>
          <div className="flex items-center gap-5"><Link to="/login" className="mono hidden text-white sm:block">Sign in</Link><span className="hidden sm:block"><Pill small to="/register">Create account</Pill></span><span className="sm:hidden"><Pill small to="/login">Sign in</Pill></span></div>
        </header>
        <div className="hr-text">
          <h1><span>Run every estate.</span> <span>Completely free.</span></h1>
          <p className="hr-sub"><b>Automated Arrears &amp; Lease Management</b>Schedule polite pre-due, due-date, and overdue nudges with one‑tap payment links, alongside digital lease records, Utility Billing, and ready Reports.</p>
          <div className="mt-7 flex flex-wrap justify-center gap-2.5"><Pill tone="glass" href="#reminders">See it work</Pill><Pill to="/register">Get started</Pill></div>
        </div>
        <Ring playing={playing} />
        <p className="hr-foot">Free to use. 0.5% only on rent paid through the paybill.</p>
        <button type="button" className="hr-stop" onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Pause the moving background' : 'Play the moving background'}>{playing ? <Pause /> : <Play />}</button>
      </section>
      <div className="mq" aria-label="Rent reminders, payment links, digital leases, utility billing, owner statements, works offline" role="img"><div>{[0, 1, 2, 3].map((k) => STRIP.map(([I, t]) => <span key={k + t}><I />{t}</span>))}</div></div>
    </>
  )
}
