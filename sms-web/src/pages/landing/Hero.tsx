import { useEffect, useState, type CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import { Mark } from '../../components/Brand'
import { calm, Count, Go, money, useSeen } from './parts'

const LINKS = [['Payments', '#payments'], ['Reminders', '#reminders'], ['The app', '#app'], ['Owners', '#owners']] as const

/** The bar on top. It stays in reach while the page scrolls; on a phone the links open as a sheet. */
export function Top() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const shut = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    const wide = () => { if (window.innerWidth >= 1024) setOpen(false) }
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', shut); window.addEventListener('resize', wide)
    return () => { document.body.style.overflow = ''; window.removeEventListener('keydown', shut); window.removeEventListener('resize', wide) }
  }, [open])
  return (
    <header className="tp">
      <div className="wrap">
        <Link to="/" className="tp-logo" aria-label="FPESA MarketSync"><Mark /><span>FPESA <b>MarketSync</b></span></Link>
        <nav aria-label="Main" className="tp-links">{LINKS.map(([l, h]) => <a key={h} href={h}>{l}</a>)}</nav>
        <div className="tp-side">
          <Link to="/login" className="tp-in">Sign in</Link>
          <Go small to="/register" className="tp-new">Create account</Go>
          <button type="button" className="tp-menu" aria-expanded={open} aria-controls="menu" onClick={() => setOpen((v) => !v)}>{open ? 'Close' : 'Menu'}</button>
        </div>
      </div>
      <div id="menu" className="tp-sheet" data-open={open} inert={!open}>
        <nav aria-label="Menu">{LINKS.map(([l, h]) => <a key={h} href={h} onClick={() => setOpen(false)}>{l}</a>)}</nav>
        <div><p>Agents</p><Go to="/register">Create account</Go><Go tone="line" to="/login">Sign in</Go></div>
        <div><p>Owners</p><Go tone="line" to="/owner/login">Owner sign in</Go></div>
      </div>
    </header>
  )
}

const COLS = 6, FLOORS = 8, TOTAL = COLS * FLOORS
const RENT = 45000
const NAMES = ['Amina Otieno', 'Peter Maina', 'Grace Njeri', 'Hassan Ali', 'Naomi Achieng', 'Victor Wekesa', 'Zawadi Kamau', 'Brian Kiptoo', 'Faith Mutua', 'Daniel Ouma']
/** The units still owing when the picture starts, in the order they pay */
const DUE = [28, 9, 41, 16, 34, 3, 23, 46, 12, 37, 20, 30, 6, 44, 26, 1, 39, 18]
const unit = (i: number) => `A${i + 1}`

/**
 * Rent day at Amani Towers. One clock runs everything: a payment comes in, its
 * account number finds the unit, and that window lights up.
 */
function Building({ playing }: { playing: boolean }) {
  const [n, setN] = useState(0)
  const [hit, setHit] = useState(false)
  useEffect(() => {
    if (!playing) return
    const t = setTimeout(() => {
      if (!hit) setHit(true)
      else { setHit(false); setN((k) => (k + 1) % DUE.length) }
    }, hit ? 2100 : 1500)
    return () => clearTimeout(t)
  }, [playing, hit, n])
  const now = DUE[n]
  const dark = new Set(DUE.slice(hit ? n + 1 : n))
  const paid = TOTAL - dark.size
  return (
    <div className="bd" role="img" aria-label="Rent day at a sample building: each payment that comes in lights up the unit it belongs to">
      <i className="bd-far bd-far-a" /><i className="bd-far bd-far-b" />
      <div className="bd-tower">
        <i className="bd-roof" />
        <div className="bd-sign"><span>Amani Towers</span><b className="num">{paid}/{TOTAL} paid</b></div>
        <div className="bd-grid" style={{ '--cols': COLS } as CSSProperties}>
          {Array.from({ length: TOTAL }, (_, k) => {
            const i = TOTAL - COLS * (Math.floor(k / COLS) + 1) + (k % COLS)
            return <span key={i} data-lit={!dark.has(i)} data-now={i === now && hit}>{unit(i)}</span>
          })}
        </div>
        <i className="bd-door" />
      </div>
      <div className="bd-pay">
        <div key={n} className="bd-in">
          <p>Payment received</p>
          <strong className="num">{money(RENT)}</strong>
          <dl><div><dt>Account</dt><dd>AM24<mark data-on={hit}>{unit(now)}</mark></dd></div><div><dt>Paid with</dt><dd>{n % 3 === 1 ? 'Bank app' : 'M-Pesa'}</dd></div></dl>
        </div>
        <div className="bd-hit" data-on={hit}><b>{unit(now)}</b><span>{NAMES[n % NAMES.length]}</span><em>{hit ? 'Paid' : 'Matching'}</em></div>
        <div className="bd-sum"><span>Collected</span><Count to={paid * RENT} /></div>
      </div>
    </div>
  )
}

const DOES = ['Rent matched to the right unit, automatically', 'SMS reminders in your agency’s name', 'Leases signed on a phone', 'Water and electricity on the rent bill', 'Statements ready for every owner']

export function Hero() {
  const [playing, setPlaying] = useState(() => !calm())
  const [box, seen] = useSeen<HTMLElement>()
  return (
    <section ref={box} className="hr" aria-label="FPESA MarketSync">
      <div className="wrap">
        <div className="hr-text">
          <h1>Run every estate. <span>Completely free.</span></h1>
          <p className="hr-lead">Automated arrears and lease management for property agencies.</p>
          <ul>{DOES.map((d) => <li key={d}>{d}</li>)}</ul>
          <div className="hr-go"><Go to="/register">Create account</Go><Go tone="line" href="#payments">See how it works</Go></div>
          <p className="hr-foot">Free to use. Payment charges are in the <Link to="/terms">terms</Link>.</p>
        </div>
        <div className="hr-art">
          <Building playing={playing && seen} />
          <p className="hr-note">Sample building <button type="button" onClick={() => setPlaying((p) => !p)}>{playing ? 'Pause' : 'Play'}</button></p>
        </div>
      </div>
    </section>
  )
}
