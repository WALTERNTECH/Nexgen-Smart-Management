import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { calm, useSeen } from './parts'

/** The pictures on the sliding cards. Sample names and figures throughout. */
const Board = () => <div className="c-board">{'pppppopppppppoppupppppppppoppppuppp'.split('').map((x, i) => <i key={i} data-s={x}>{`A${i + 1}`}</i>)}</div>
const Payout = () => <div className="c-pay"><strong className="num">KES 2,184,000</strong>{[['Tue 5 Jan', '945,000'], ['Wed 6 Jan', '765,000'], ['Thu 7 Jan', '474,000']].map(([a, b]) => <div key={a}><span>{a}</span><b className="num">{b}</b></div>)}</div>
const Owing = () => <div className="c-owe">{([['A14', 'Brian Kiptoo', '90,000', 100], ['B22', 'Hassan Ali', '45,000', 52], ['C3', 'Faith Mutua', '20,000', 26]] as const).map(([u, n, a, w]) => <div key={u}><p><b>{u}</b>{n}<em className="num">{a}</em></p><i><u style={{ width: `${w}%` }} /></i></div>)}</div>
const Lease = () => <div className="c-lease"><p>Lease agreement</p><i /><i /><i /><i /><svg viewBox="0 0 200 62" aria-hidden><path d="M12 44 C22 6 40 2 38 26 C36 50 26 50 32 32 C42 12 50 28 52 38 C58 24 64 18 68 38 C72 22 82 18 84 38 C90 24 102 22 100 36 C104 46 116 32 126 32 C140 32 152 30 186 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" /></svg><b>Signed</b></div>
const Sums = ({ rows, end }: { rows: Array<[string, string]>; end: [string, string] }) => <div className="c-bill">{rows.map(([a, b]) => <div key={a}><span>{a}</span><b className="num">{b}</b></div>)}<strong><span>{end[0]}</span><b className="num">{end[1]}</b></strong></div>
const Year = () => <div className="c-year">{([['Jul', 56], ['Aug', 68], ['Sep', 64], ['Oct', 80], ['Nov', 88], ['Dec', 100]] as const).map(([m, h]) => <div key={m}><p><i style={{ height: `${h}%` }} /></p><span>{m}</span></div>)}</div>
const Off = () => <div className="c-off">{[['A4', 'On this phone'], ['A9', 'On this phone'], ['B2', 'Synced']].map(([u, t]) => <div key={u}><b>{u}</b><span className="num">KES 45,000</span><em data-ok={t === 'Synced'}>{t}</em></div>)}</div>

const CARDS: Array<{ t: string; tone?: 'ink' | 'gold'; el: ReactNode }> = [
  { t: 'See who has paid', el: <Board /> },
  { t: 'Rent sent to your bank', tone: 'ink', el: <Payout /> },
  { t: 'Arrears by tenant', el: <Owing /> },
  { t: 'Leases signed on a phone', tone: 'gold', el: <Lease /> },
  { t: 'Water and electricity billed', el: <Sums rows={[['Rent', '45,000'], ['Water, 18 units', '2,700'], ['Electricity, 118 units', '3,304']]} end={['One bill', 'KES 51,004']} /> },
  { t: 'Owner statements', tone: 'ink', el: <Sums rows={[['Collected', '6,291,000'], ['Fees', '− 660,551'], ['Repairs', '− 59,500']]} end={['To the owner', 'KES 5,570,949']} /> },
  { t: 'Every month, side by side', el: <Year /> },
  { t: 'Works without internet', tone: 'gold', el: <Off /> },
]
const LAST = CARDS.length - 1

/** Cards that slide by themselves until someone takes over: by hand, by the arrows or by the keys. */
export function Slides() {
  const [box, seen] = useSeen<HTMLElement>('-20% 0px')
  const track = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; left: number; moved: boolean } | null>(null)
  const [at, setAt] = useState(0)
  const [auto, setAuto] = useState(() => !calm())
  const [end, setEnd] = useState(false)
  const pitch = () => { const [a, b] = Array.from(track.current?.children ?? []) as HTMLElement[]; return a && b ? b.offsetLeft - a.offsetLeft : 1 }
  const read = () => {
    const el = track.current
    if (!el) return
    setAt(Math.min(LAST, Math.round(el.scrollLeft / pitch())))
    setEnd(el.scrollLeft > el.scrollWidth - el.clientWidth - 4)
  }
  const go = (i: number) => track.current?.scrollTo({ left: Math.max(0, Math.min(LAST, i)) * pitch(), behavior: calm() ? 'auto' : 'smooth' })
  const step = (d: number) => { setAuto(false); go(at + d) }
  useEffect(() => {
    if (!auto || !seen) return
    const t = setTimeout(() => go(end ? 0 : at + 1), 3200)
    return () => clearTimeout(t)
  }, [auto, seen, at, end])
  useEffect(() => { read(); window.addEventListener('resize', read); return () => window.removeEventListener('resize', read) }, [])

  const down = (e: PointerEvent) => { setAuto(false); if (e.pointerType === 'mouse' && !e.button) drag.current = { x: e.clientX, left: track.current!.scrollLeft, moved: false } }
  const move = (e: PointerEvent) => {
    const d = drag.current, el = track.current
    if (!d || !el) return
    if (!d.moved && Math.abs(e.clientX - d.x) > 4) { d.moved = true; el.dataset.drag = 'true'; el.setPointerCapture(e.pointerId) }
    if (d.moved) el.scrollLeft = d.left - (e.clientX - d.x)
  }
  const up = (e: PointerEvent) => {
    const d = drag.current, el = track.current
    drag.current = null
    if (!d?.moved || !el) return
    const gone = d.x - e.clientX, to = (d.left + gone) / pitch()
    go(Math.abs(gone) < 40 ? Math.round(d.left / pitch()) : gone > 0 ? Math.ceil(to) : Math.floor(to))
    setTimeout(() => { delete el.dataset.drag }, 500)
  }
  const keys = (e: KeyboardEvent) => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { e.preventDefault(); step(d) } }
  return (
    <section ref={box} className="cs" aria-label="What the app does">
      <div className="wrap cs-head">
        <h2 className="h2">The whole agency, in one place.</h2>
        <div className="cs-nav">
          <button type="button" aria-label="Previous card" disabled={at === 0} onClick={() => step(-1)}><svg viewBox="0 0 24 24" aria-hidden><path d="M15 4 7 12l8 8" /></svg></button>
          <button type="button" aria-label="Next card" disabled={end} onClick={() => step(1)}><svg viewBox="0 0 24 24" aria-hidden><path d="m9 4 8 8-8 8" /></svg></button>
        </div>
      </div>
      <div ref={track} className="cs-track" tabIndex={0} role="group" aria-roledescription="carousel" aria-label="Use the arrow keys to look around" onScroll={read} onKeyDown={keys} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        onWheel={(e) => { if (Math.abs(e.deltaX) > 6) setAuto(false) }}>
        {CARDS.map((c) => <article key={c.t} className="cd" data-tone={c.tone}><h3>{c.t}</h3><div aria-hidden>{c.el}</div></article>)}
      </div>
    </section>
  )
}
