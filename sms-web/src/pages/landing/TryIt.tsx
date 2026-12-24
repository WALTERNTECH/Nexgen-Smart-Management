import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { Check, CloudOff, Send, Wifi } from 'lucide-react'
import { cls } from '../../lib/format'
import { Count, money } from './parts'

/** Four small working pieces of the app. */
function Sign() {
  const c = useRef<HTMLCanvasElement>(null)
  const last = useRef<{ x: number; y: number } | null>(null)
  const [ink, setInk] = useState(0)
  const [signed, setSigned] = useState(false)
  useEffect(() => {
    const size = () => {
      const el = c.current!, r = el.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2)
      if (Math.abs(el.width - r.width * d) < 2) return
      el.width = r.width * d; el.height = r.height * d
      const x = el.getContext('2d')!
      x.scale(d, d); x.lineWidth = 2.6; x.lineCap = 'round'; x.lineJoin = 'round'; x.strokeStyle = '#111418'
      setInk(0); setSigned(false)
    }
    size(); window.addEventListener('resize', size)
    return () => window.removeEventListener('resize', size)
  }, [])
  const at = (e: PointerEvent) => { const r = c.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
  const move = (e: PointerEvent) => {
    if (!last.current) return
    const p = at(e), x = c.current!.getContext('2d')!, q = last.current
    x.beginPath(); x.moveTo(q.x, q.y); x.lineTo(p.x, p.y); x.stroke()
    last.current = p; setInk((n) => n + Math.hypot(p.x - q.x, p.y - q.y))
  }
  const clear = () => { const el = c.current!; el.getContext('2d')!.clearRect(0, 0, el.width, el.height); setInk(0); setSigned(false) }
  return (
    <div className="ty ty-sign">
      <h3 className="h3">Leases, signed by finger.</h3>
      <div className="ty-pad" data-signed={signed}>
        <canvas ref={c} aria-label="Draw a signature here to try it" role="img" onPointerDown={(e) => { if (signed) return; last.current = at(e); e.currentTarget.setPointerCapture(e.pointerId) }} onPointerMove={move} onPointerUp={() => { last.current = null }} onPointerCancel={() => { last.current = null }} />
        {ink === 0 && <span>Sign here</span>}
        {signed && <b><Check className="h-4 w-4" />Signed</b>}
      </div>
      <div className="mt-4 flex gap-2"><button type="button" className="bt bt-ink" disabled={ink < 60 || signed} onClick={() => setSigned(true)}>{signed ? 'Copy saved' : 'Sign the lease'}</button><button type="button" className="bt" disabled={ink === 0} onClick={clear}>Clear</button></div>
    </div>
  )
}

function Meter() {
  const [n, setN] = useState(118)
  const digits = String(1840 + n).padStart(5, '0').split('')
  return (
    <div className="ty ty-meter">
      <h3 className="h3">Read the meter. That’s the bill.</h3>
      <div className="ty-digits" aria-hidden>{digits.map((d, i) => <span key={i}><i style={{ transform: `translateY(${-Number(d) * 10}%)` }}>{'0123456789'.split('').map((x) => <b key={x}>{x}</b>)}</i></span>)}<em>kWh</em></div>
      <input type="range" min={0} max={400} value={n} aria-label="Units used" aria-valuetext={`${n} units, ${money(n * 28)}`} onChange={(e) => setN(Number(e.target.value))} className="rgi" style={{ '--p': `${n / 4}%` } as CSSProperties} />
      <div className="mt-auto flex items-end justify-between pt-6"><span className="text-[14px] text-ink-600">{n} units at KES 28</span><b className="num text-[28px] font-semibold leading-none tracking-[-.04em]">{money(n * 28)}</b></div>
    </div>
  )
}

const YEAR = [['Jul', 3121400], ['Aug', 3894200], ['Sep', 3642750], ['Oct', 4480300], ['Nov', 4912600], ['Dec', 5570949]] as const
function Report() {
  const [at, setAt] = useState(5)
  const [sent, setSent] = useState(false)
  const [m, net] = YEAR[at]
  return (
    <div className="ty ty-report">
      <div className="flex flex-wrap items-start justify-between gap-4"><h3 className="h3">Reports the landlord gets.</h3>
        <button type="button" className={cls('bt', sent ? 'bt-ok' : 'bt-gold')} onClick={() => { setSent(true); setTimeout(() => setSent(false), 2600) }}>{sent ? <Check className="h-4 w-4" /> : <Send className="h-4 w-4" />}{sent ? 'Sent by SMS' : 'Send'}</button></div>
      <p className="mt-6 text-[14px] text-ink-400">Net to the landlord, {m}</p>
      <b className="mt-1 block text-[clamp(34px,4.4vw,52px)] font-semibold leading-none tracking-[-.045em]"><Count to={net} /></b>
      <div className="ty-bars" role="group" aria-label="Pick a month">{YEAR.map(([k, v], i) => <button key={k} type="button" aria-pressed={i === at} aria-label={`${k}, ${money(v)}`} onClick={() => setAt(i)} onPointerEnter={(e) => { if (e.pointerType === 'mouse') setAt(i) }}><i style={{ height: `${(v / 5570949) * 86}%` }} /><span>{k}</span></button>)}</div>
    </div>
  )
}

function Offline() {
  const [on, setOn] = useState(false)
  const [rows, setRows] = useState([{ id: 1, u: 'A4', saved: false }])
  useEffect(() => { if (!on) return; const t = setTimeout(() => setRows((r) => r.map((x) => ({ ...x, saved: true }))), 900); return () => clearTimeout(t) }, [on, rows.length])
  const add = () => setRows((r) => [{ id: r[0] ? r[0].id + 1 : 1, u: `A${5 + ((r[0]?.id ?? 0) % 20)}`, saved: false }, ...r].slice(0, 3))
  return (
    <div className="ty ty-off">
      <div className="flex items-start justify-between gap-4"><h3 className="h3">No signal? Keep going.</h3>
        <button type="button" role="switch" aria-checked={on} aria-label="Internet" className="sw" onClick={() => setOn((v) => !v)}><i>{on ? <Wifi /> : <CloudOff />}</i></button></div>
      <div className="mt-6 min-h-[150px] space-y-2" aria-live="polite">{rows.map((r) => <div key={r.id} className="ty-row"><b>{r.u}</b><span className="num">KES 45,000 cash</span><em data-ok={r.saved}>{r.saved ? 'Synced' : on ? 'Sending' : 'On this phone'}</em></div>)}</div>
      <button type="button" className="bt bt-white mt-4 w-full" onClick={add}>Record a payment</button>
    </div>
  )
}

export function TryIt() {
  return (
    <section id="try" className="sec" aria-label="Try it">
      <h2 className="h2">Go on, touch it.</h2>
      <div className="mt-10 grid gap-4 md:grid-cols-2 lg:mt-14 lg:grid-cols-12 lg:gap-5"><Sign /><Report /><Offline /><Meter /></div>
    </section>
  )
}
