import { useCallback, useEffect, useRef, useState } from 'react'
import { cls } from '../../lib/format'
import type { City, Mode } from './city'
import { calm, Count, Go, money, useSeen } from './parts'

const MODES: Array<{ id: Mode; name: string; short: string; line: string }> = [
  { id: 'pay', name: 'Payments', short: 'Payments', line: 'Matched to the unit' },
  { id: 'remind', name: 'Reminders', short: 'Reminders', line: 'Sent in your name' },
  { id: 'lease', name: 'Leases', short: 'Leases', line: 'Signed on a phone' },
  { id: 'meter', name: 'Water & electricity', short: 'Bills', line: 'On one rent bill' },
  { id: 'report', name: 'Owner statements', short: 'Statements', line: 'Ready every month' },
]
const NAMES = ['Amina Otieno', 'Peter Maina', 'Grace Njeri', 'Hassan Ali', 'Naomi Achieng', 'Victor Wekesa', 'Zawadi Kamau', 'Brian Kiptoo', 'Faith Mutua', 'Daniel Ouma']
const STAY = 7600
const SIGN = 'M12 44 C22 6 40 2 38 26 C36 50 26 50 32 32 C42 12 50 28 52 38 C58 24 64 18 68 38 C72 22 82 18 84 38 C90 24 102 22 100 36 C104 46 116 32 126 32 C140 32 152 30 186 24'

/** What the estate is showing, in one small card. */
function Note({ mode, rent, n }: { mode: Mode; rent: { unit: string; amount: number }; n: number }) {
  if (mode === 'pay') return (
    <div key={n} className="nt nt-pay">
      <p><span>Rent received</span><em>{n % 3 === 1 ? 'Bank app' : 'M-Pesa'}</em></p>
      <strong className="num">{money(rent.amount)}</strong>
      <div><b>AM24<mark>{rent.unit}</mark></b><span>{NAMES[n % NAMES.length]}</span><i>Paid</i></div>
    </div>
  )
  if (mode === 'remind') return (
    <div className="nt nt-sms"><p><span>Text message</span><em>09:00</em></p><q><b>Amani Homes:</b> Dear Amina, your rent for A12 is due on 5 January. Amount: KES 45,000.</q></div>
  )
  if (mode === 'lease') return (
    <div className="nt nt-lease"><p><span>Lease, unit A23</span><em>Signed</em></p><svg viewBox="0 0 200 58" aria-hidden><path d={SIGN} pathLength={1} /></svg><div>Grace Njeri</div></div>
  )
  if (mode === 'meter') return (
    <div className="nt nt-bill"><p><span>Bill, unit A12</span><em>January</em></p>{[['Rent', 45000], ['Water', 2700], ['Electricity', 3304]].map(([a, b]) => <div key={a}><span>{a}</span><b className="num">{money(b as number).slice(4)}</b></div>)}<strong><span>Total</span><b className="num">KES 51,004</b></strong></div>
  )
  return <div className="nt nt-own"><p><span>To the owner</span><em>December</em></p><strong><Count to={5934301} ms={1300} from={3121400} /></strong><div>Amani Towers, July to December</div></div>
}

export function Hero() {
  const [box, seen] = useSeen<HTMLElement>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const city = useRef<City | null>(null)
  const note = useRef<HTMLDivElement>(null), wire = useRef<SVGPathElement>(null), tag = useRef<HTMLSpanElement>(null)
  const [state, setState] = useState<'wait' | 'live' | 'flat'>('wait')
  const [at, setAt] = useState(0)
  const [auto, setAuto] = useState(() => !calm())
  const [playing, setPlaying] = useState(() => !calm())
  const [rent, setRent] = useState({ unit: 'A12', amount: 45000 })
  const [n, setN] = useState(0)
  const mode = MODES[at].id

  // The note stands beside the unit it talks about, tied to it by a line
  const anchor = useCallback((x: number, y: number) => {
    const el = note.current, w = wire.current
    if (!el || !w || !box.current) return
    const W = box.current.clientWidth
    if (W < 1024) { if (el.style.transform) { el.style.transform = ''; w.setAttribute('d', '') } return }
    const nw = el.offsetWidth, nh = el.offsetHeight, gap = W * 0.095, right = x + gap + nw < W - 24
    const nx = Math.round(right ? x + gap : x - gap - nw), ny = Math.round(Math.max(28, Math.min(y - nh * 0.62, box.current.clientHeight - nh - 150)))
    el.style.transform = `translate(${nx}px, ${ny}px)`
    const ex = right ? nx : nx + nw, ey = ny + Math.min(nh - 20, Math.max(20, y - ny))
    w.setAttribute('d', `M${x.toFixed(1)} ${y.toFixed(1)} L${(x + ex) / 2} ${y.toFixed(1)} L${(x + ex) / 2} ${ey.toFixed(1)} L${ex} ${ey.toFixed(1)}`)
  }, [box])

  useEffect(() => {
    let gone = false
    const label = (x: number, y: number, text: string | null) => {
      const t = tag.current; if (!t) return
      if (text === null) { t.dataset.on = 'false'; return }
      if (text) t.textContent = text
      if (x || y) { t.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`; t.dataset.on = 'true' }
    }
    import('./city').then(({ createCity }) => {
      if (gone || !canvas.current) return
      city.current = createCity(canvas.current, { anchor, paid: (r) => { setRent(r); setN((k) => k + 1) }, tag: label })
      if (calm()) city.current.mode('pay')
      setState('live')
    }).catch(() => { if (!gone) setState('flat') })
    return () => { gone = true; city.current?.dispose(); city.current = null }
  }, [anchor])
  useEffect(() => { if (state === 'live') city.current?.mode(mode) }, [mode, state])
  useEffect(() => {
    const set = () => city.current?.run(playing && seen && !document.hidden)
    set(); document.addEventListener('visibilitychange', set)
    return () => document.removeEventListener('visibilitychange', set)
  }, [playing, seen, state])
  const turning = auto && playing && seen && state === 'live'
  useEffect(() => {
    if (!turning) return
    const t = setTimeout(() => setAt((k) => (k + 1) % MODES.length), at === 0 ? STAY + 1800 : STAY)
    return () => clearTimeout(t)
  }, [turning, at])
  const dock = useRef<HTMLDivElement>(null)
  useEffect(() => { const d = dock.current, b = d?.children[at] as HTMLElement | undefined; if (d && b && d.scrollWidth > d.clientWidth) d.scrollTo({ left: b.offsetLeft - (d.clientWidth - b.offsetWidth) / 2, behavior: calm() ? 'auto' : 'smooth' }) }, [at])

  return (
    <section ref={box} className="hr" data-state={state} aria-label="FPESA MarketSync">
      <canvas ref={canvas} className="hr-city" role="img" aria-label="A sample estate at night. Rent travels along the streets and lights up the unit that paid." />
      <svg className="hr-wire" aria-hidden><path ref={wire} /></svg>
      <span ref={tag} className="hr-tag" data-on="false" aria-hidden />
      <div className="wrap hr-text">
        <h1>Run every estate. <span>Completely free.</span></h1>
        <p>Automated arrears and lease management for property agencies.</p>
        <div className="hr-go"><Go to="/register">Create account</Go><Go tone="line" href="#payments">See it work</Go></div>
      </div>
      <div ref={note} className="hr-note" aria-hidden><Note key={mode} mode={mode} rent={rent} n={n} /></div>
      <div className="wrap hr-foot">
        <div className="hr-hint"><span>Sample estate. Tap or drag it.</span><button type="button" onClick={() => setPlaying((p) => !p)}>{playing ? 'Pause' : 'Play'}</button></div>
        <div ref={dock} className="dk" role="group" aria-label="What the app does">
          {MODES.map((m, i) => (
            <button key={m.id} type="button" aria-pressed={i === at} onClick={() => { setAuto(false); setAt(i) }}>
              <i className={cls(i === at && turning && 'run')} style={{ animationDuration: `${i === 0 ? STAY + 1800 : STAY}ms` }} />
              <b><span className="dk-l">{m.name}</span><span className="dk-s">{m.short}</span></b><em>{m.line}</em>
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}
