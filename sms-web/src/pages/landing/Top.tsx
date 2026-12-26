import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Mark } from '../../components/Brand'
import { Arrow, Go } from './parts'

const PRODUCT = [
  ['Payments', 'Matched to the right unit', '#payments'],
  ['Reminders', 'Sent in your name', '#reminders'],
  ['Rent board', 'Who has paid, who owes', '#app'],
  ['Leases', 'Signed on a phone', '#try'],
  ['Water & electricity', 'On the rent bill', '#try'],
  ['Statements', 'Ready for every owner', '#owners'],
] as const

/** The bar on top: a panel under Product on a computer, a full sheet on a phone. */
export function Top() {
  const [open, setOpen] = useState(false) // the phone sheet
  const [drop, setDrop] = useState(false) // the panel
  const [solid, setSolid] = useState(false)
  const box = useRef<HTMLDivElement>(null), late = useRef(0)
  useEffect(() => {
    const go = () => setSolid(window.scrollY > 12)
    go(); window.addEventListener('scroll', go, { passive: true })
    return () => window.removeEventListener('scroll', go)
  }, [])
  useEffect(() => {
    if (!open && !drop) return
    const shut = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); setDrop(false) } }
    const out = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setDrop(false) }
    const wide = () => { if (window.innerWidth >= 1024) setOpen(false) }
    if (open) document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', shut); window.addEventListener('pointerdown', out); window.addEventListener('resize', wide)
    return () => { document.body.style.overflow = ''; window.removeEventListener('keydown', shut); window.removeEventListener('pointerdown', out); window.removeEventListener('resize', wide) }
  }, [open, drop])
  const hold = (v: boolean) => { clearTimeout(late.current); late.current = window.setTimeout(() => setDrop(v), v ? 60 : 180) }
  return (
    <header className="tp" data-solid={solid || open || drop}>
      <div className="wrap">
        <Link to="/" className="tp-logo" aria-label="FPESA MarketSync"><Mark /><span>FPESA <b>MarketSync</b></span></Link>
        <nav aria-label="Main" className="tp-links">
          <div ref={box} className="tp-drop" data-open={drop} onPointerEnter={(e) => e.pointerType === 'mouse' && hold(true)} onPointerLeave={(e) => e.pointerType === 'mouse' && hold(false)}>
            <button type="button" aria-expanded={drop} aria-controls="product" onClick={() => { clearTimeout(late.current); setDrop((v) => !v) }}>Product<svg viewBox="0 0 12 12" aria-hidden><path d="m2.500 4.500 3.500 3.500 3.500-3.500" /></svg></button>
            <div id="product" className="tp-panel" inert={!drop}>
              <div>{PRODUCT.map(([t, d, h]) => <a key={t} href={h} onClick={() => setDrop(false)}><b>{t}</b><span>{d}</span><Arrow /></a>)}</div>
            </div>
          </div>
          <a href="#app">The app</a>
          <a href="#owners">Owners</a>
        </nav>
        <div className="tp-side">
          <Link to="/login" className="tp-in">Sign in</Link>
          <Go small to="/register" className="tp-new">Create account</Go>
          <button type="button" className="tp-menu" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} aria-controls="menu" onClick={() => setOpen((v) => !v)}><i /><i /></button>
        </div>
      </div>
      <div id="menu" className="tp-sheet" data-open={open} inert={!open}>
        <nav aria-label="Menu">{PRODUCT.map(([t, d, h]) => <a key={t} href={h} onClick={() => setOpen(false)}><b>{t}</b><span>{d}</span><Arrow /></a>)}</nav>
        <div className="tp-doors">
          <div><p>For agents</p><Go to="/register">Create account</Go><Go tone="line" to="/login">Sign in</Go></div>
          <Link to="/owner/login" className="tp-own"><span><b>Owners</b>Sign in to your portal</span><Arrow /></Link>
        </div>
      </div>
    </header>
  )
}
