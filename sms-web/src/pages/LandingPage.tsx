import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import '@fontsource-variable/hanken-grotesk'
import './landing.css'
import { Brand } from '../components/Brand'
import { cls } from '../lib/format'
import { SiteFooter } from './LegalPages'

// ── The building ────────────────────────────────────────────────────────────
type Light = 'off' | 'part' | 'paid'
const COLS = 12, ROWS = 9

/** Same building every visit: which units pay, in what order, how bright. */
function plan() {
  let seed = 41
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const units = Array.from({ length: COLS * ROWS }, (_, i) => {
    const r = rnd()
    return { i, end: (r < 0.07 ? 'off' : r < 0.14 ? 'part' : 'paid') as Light, bright: 0.62 + rnd() * 0.38, at: rnd() }
  })
  return { units, order: units.filter((u) => u.end !== 'off').sort((a, b) => a.at - b.at) }
}
const RENTS = ['45,000', '65,000', '45,000', '58,000', '45,000', '70,000', '65,000']

function Building() {
  const { units, order } = useMemo(plan, [])
  const still = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
  const [lit, setLit] = useState(still ? order.length : Math.round(order.length * 0.3))
  useEffect(() => {
    if (lit >= order.length) return
    const t = setTimeout(() => setLit((n) => n + 1), lit % 9 === 0 ? 620 : 120)
    return () => clearTimeout(t)
  }, [lit, order.length])
  const on = useMemo(() => new Set(order.slice(0, lit).map((u) => u.i)), [order, lit])
  // Now and then, the payment that lit the window. Kept clear of the edges.
  const tagged = useMemo(() => {
    for (let n = lit - (lit % 9); n > 0; n -= 9) {
      const u = order.slice(Math.max(0, n - 6), n).reverse().find((x) => x.end === 'paid' && x.i % COLS > 1 && x.i % COLS < COLS - 2 && x.i >= COLS)
      if (u) return u
    }
    return null
  }, [order, lit])
  return (
    <div aria-hidden>
      <div className="fc-roof"><i /><b /></div>
      <div className="fc" style={{ gridTemplateColumns: `repeat(${COLS}, 1fr)` }}>
      {units.map((u) => (
        <div key={u.i} className="fc-u" data-s={on.has(u.i) ? u.end : 'off'} style={{ '--b': u.bright } as CSSProperties}>
          <i /><i />
          {tagged?.i === u.i && !still && (
            <span key={`t${u.i}`} className="fc-tag num absolute bottom-[108%] left-1/2 z-10 whitespace-nowrap rounded-lg bg-white px-2.5 py-1.5 text-[12.5px] font-semibold text-ink-900 shadow-pop">
              {String.fromCharCode(65 + ROWS - 1 - Math.floor(u.i / COLS))}{(u.i % COLS) + 1}<span className="ml-2 text-ok-700">KES {RENTS[u.i % RENTS.length]}</span>
            </span>
          )}
        </div>
      ))}
      </div>
      <div className="fc-base"><i /><b><u /><u /></b><i /></div>
    </div>
  )
}

// ── Devices ─────────────────────────────────────────────────────────────────
const src = (name: string, w: number) => `/landing/${name}-${w}.webp`
function Shot({ name, phone, on = true, alt, eager }: { name: string; phone?: boolean; on?: boolean; alt: string; eager?: boolean }) {
  return phone
    ? <img className="dv-shot" data-on={on} src={src(name, 390)} srcSet={`${src(name, 390)} 390w, ${src(name, 780)} 780w`} sizes="(min-width: 1024px) 300px, 60vw" width={390} height={844} alt={on ? alt : ''} aria-hidden={!on} loading={eager ? 'eager' : 'lazy'} decoding="async" />
    : <img className="dv-shot" data-on={on} src={src(name, 1200)} srcSet={`${src(name, 1200)} 1200w, ${src(name, 2400)} 2400w`} sizes="(min-width: 1280px) 1180px, (min-width: 768px) 92vw, 150vw" width={1440} height={900} alt={on ? alt : ''} aria-hidden={!on} loading={eager ? 'eager' : 'lazy'} decoding="async" />
}
const Desk = ({ children }: { children: ReactNode }) => <div className="dv-desk"><div>{children}</div></div>
const Phone = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cls('dv-phone', className)}><div>{children}</div></div>

const VIEWS = [
  { id: 'dash', tab: 'Dashboard', line: 'The whole month. One look.' },
  { id: 'board', tab: 'Rent board', line: 'Who’s paid. Who hasn’t.' },
  { id: 'pay', tab: 'Payments', line: 'Every shilling has a door number.' },
  { id: 'meters', tab: 'Water & electricity', line: 'Meters read. Bills done.' },
  { id: 'reports', tab: 'Owner statements', line: 'The landlord’s copy, ready.' },
] as const

function Showcase() {
  const [at, setAt] = useState(0)
  const [all, setAll] = useState(false) // the other screens load once this one is up
  const tabs = useRef<Array<HTMLButtonElement | null>>([])
  useEffect(() => { const t = setTimeout(() => setAll(true), 2500); return () => clearTimeout(t) }, [])
  const go = (n: number) => { setAll(true); setAt(n) }
  const keys = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const n = (at + step + VIEWS.length) % VIEWS.length
    go(n); tabs.current[n]?.focus()
  }
  const view = VIEWS[at]
  return (
    <section aria-label="The app" className="relative overflow-hidden bg-ink-950 pb-16 pt-20 sm:pt-28 lg:pb-28">
      <div className="absolute inset-x-0 bottom-0 h-[34%] bg-paper" />
      <div className="relative mx-auto max-w-[1240px] px-5 sm:px-8">
        <h2 key={view.id} className="ld-h text-[clamp(34px,5vw,68px)] text-white">{view.line}</h2>
        <div role="tablist" aria-label="Screens" onKeyDown={keys} className="ld-tabs -mx-5 mt-7 flex gap-7 overflow-x-auto border-b border-white/15 px-5 sm:mx-0 sm:mt-9 sm:gap-9 sm:px-0">
          {VIEWS.map((v, i) => (
            <button key={v.id} ref={(el) => { tabs.current[i] = el }} role="tab" id={`tab-${v.id}`} aria-selected={i === at} aria-controls="screen" tabIndex={i === at ? 0 : -1} onClick={(e) => { go(i); e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' }) }}
              className={cls('-mb-px whitespace-nowrap border-b-2 pb-4 text-[15px] font-semibold transition-colors sm:text-[16px]', i === at ? 'border-gold-400 text-white' : 'border-transparent text-ink-400 hover:text-white')}>{v.tab}</button>
          ))}
        </div>
        <div role="tabpanel" id="screen" aria-labelledby={`tab-${view.id}`} className="relative mt-9 pb-[34vw] sm:mt-12 sm:pb-16 lg:pb-12">
          <div className="w-[165vw] sm:w-auto sm:pr-[7%]">
            <Desk>{VIEWS.map((v, i) => (all || i === at) && <Shot key={v.id} name={v.id} on={i === at} eager={i === 0} alt={`${v.tab} on a computer`} />)}</Desk>
          </div>
          <Phone className="absolute bottom-0 right-1 w-[46vw] sm:right-0 sm:w-[23%] sm:min-w-[150px]">
            {VIEWS.map((v, i) => (all || i === at) && <Shot key={v.id} phone name={`${v.id}-m`} on={i === at} eager={i === 0} alt={`${v.tab} on a phone`} />)}
          </Phone>
        </div>
        <p className="mt-8 text-[13px] text-ink-500">Sample agency. Names and figures are made up.</p>
      </div>
    </section>
  )
}

function Panel({ title, shot, alt, dark }: { title: string; shot: string; alt: string; dark?: boolean }) {
  return (
    <div className={cls('flex h-full flex-col overflow-hidden rounded-[28px] px-7 pt-8 sm:px-9 sm:pt-10', dark ? 'bg-ink-900 text-white' : 'border border-ink-200 bg-white')}>
      <h3 className="ld-h text-[30px] leading-[1.02] sm:text-[34px] md:min-h-[2.04em]">{title}</h3>
      <div className="mx-auto mt-9 h-[400px] w-full max-w-[270px] sm:h-[440px]"><Phone className="ld-rise"><Shot phone name={shot} alt={alt} /></Phone></div>
    </div>
  )
}

const kes = (n: number) => `KES ${n.toLocaleString('en-KE')}`
/** Even steps on a wide range: 50,000 to 10 million. */
const STEPS = [50, 100, 150, 200, 300, 400, 500, 750, 1000, 1500, 2000, 3000, 4000, 5000, 7500, 10000].map((k) => k * 1000)

function Price() {
  const [n, setN] = useState(8)
  const rent = STEPS[n]
  return (
    <section aria-label="Price" className="mx-auto max-w-[1240px] px-5 pb-24 pt-20 sm:px-8 sm:pb-36 sm:pt-32">
      <div className="grid items-end gap-12 lg:grid-cols-[1.25fr_1fr] lg:gap-20">
        <div>
          <p className="num ld-h -ml-[0.04em] text-[clamp(120px,24vw,330px)] leading-[0.78]">0.5<span className="text-gold-400">%</span></p>
          <h2 className="ld-h mt-10 text-[clamp(28px,3.4vw,46px)]">Only on rent paid through the paybill. Everything else is free.</h2>
        </div>
        <div className="lg:pb-2">
          <label htmlFor="rent" className="block text-[15px] font-medium text-ink-600">Rent through the paybill each month</label>
          <output htmlFor="rent" className="num mt-1 block text-[34px] font-semibold tracking-tight sm:text-[40px]">{kes(rent)}</output>
          <input id="rent" type="range" min={0} max={STEPS.length - 1} value={n} onChange={(e) => setN(Number(e.target.value))} aria-valuetext={kes(rent)} className="ld-range mt-4" style={{ '--p': `${(n / (STEPS.length - 1)) * 100}%` } as CSSProperties} />
          <div className="mt-6 flex items-baseline justify-between gap-4 border-t border-ink-200 pt-5"><span className="text-[15px] font-medium text-ink-600">Our fee</span><span className="num text-[24px] font-semibold tracking-tight">{kes(rent / 200)}</span></div>
          <p className="mt-5 text-[13.5px] leading-relaxed text-ink-500">Safaricom’s own transfer charge comes out of each payout. Cash and bank payments you record cost nothing.</p>
        </div>
      </div>
    </section>
  )
}

const cta = 'inline-flex h-[52px] items-center justify-center rounded-xl px-6 text-[16px] font-semibold transition active:translate-y-px'

export function LandingPage() {
  useEffect(() => {
    document.body.style.backgroundColor = '#0B0D10' // no pale flash when a phone over-scrolls the top
    return () => { document.body.style.backgroundColor = '' }
  }, [])
  return (
    <div className="ld bg-paper text-ink-900">
      <div className="relative overflow-hidden bg-ink-950 text-white">
        <header className="relative z-10 mx-auto flex max-w-[1240px] items-center justify-between gap-3 px-5 pt-6 sm:px-8 sm:pt-8">
          <Brand dark />
          <nav className="flex items-center gap-1 sm:gap-2">
            <Link to="/login" className="whitespace-nowrap rounded-xl px-3 py-2.5 text-[15px] font-semibold text-white hover:text-gold-400 sm:px-4">Sign in</Link>
            <Link to="/register" className="hidden rounded-xl bg-white px-4 py-2.5 text-[15px] font-semibold text-ink-900 transition hover:bg-gold-100 sm:block">Create account</Link>
          </nav>
        </header>
        <main className="relative mx-auto grid max-w-[1240px] gap-x-10 px-5 pt-16 sm:px-8 sm:pt-24 lg:min-h-[640px] lg:grid-cols-[1.08fr_1fr] lg:items-end lg:pt-12">
          <div className="lg:pb-24">
            <h1 className="ld-h whitespace-nowrap text-[clamp(44px,13.4vw,96px)] sm:text-[clamp(72px,6.7vw,94px)]">Every door.<br />Every shilling.</h1>
            <p className="mt-7 max-w-[27ch] text-[19px] leading-snug text-ink-300 sm:text-[22px]">Rent and property management for Kenyan agencies.</p>
            <div className="mt-9 flex flex-wrap gap-3">
              <Link to="/register" className={cls(cta, 'bg-white text-ink-900 hover:bg-gold-100')}>Create account</Link>
              <Link to="/login" className={cls(cta, 'text-white ring-1 ring-inset ring-white/25 hover:ring-white/60')}>Sign in</Link>
            </div>
          </div>
          <div className="mt-16 lg:mt-0 lg:w-[108%]">
            <Building />
            <div className="flex gap-6 py-5 text-[13px] text-ink-400">
              <span className="flex items-center gap-2"><i className="h-2.5 w-2.5 bg-gold-400" />Paid</span>
              <span className="flex items-center gap-2"><i className="h-2.5 w-2.5" style={{ background: 'linear-gradient(90deg,#C9A227 50%,#2A2F37 50%)' }} />Part paid</span>
              <span className="flex items-center gap-2"><i className="h-2.5 w-2.5 bg-ink-700" />Owing</span>
            </div>
          </div>
        </main>
      </div>

      <Showcase />

      <section aria-label="On the phone" className="mx-auto grid max-w-[1240px] gap-4 px-5 pt-4 sm:px-8 md:grid-cols-2 lg:grid-cols-3 lg:gap-5">
        <Panel title="No signal? Keep recording." shot="record-m" alt="Recording a cash payment on a phone" />
        <Panel dark title="Leases signed by finger." shot="lease-m" alt="A tenant’s signature on a lease, on a phone" />
        <div className="md:max-lg:col-span-2"><Panel title="Landlords see it all." shot="state-m" alt="An owner’s monthly statement on a phone" /></div>
      </section>

      <Price />

      <section className="relative overflow-hidden bg-ink-950 text-white">
        <img src="/landing/night.webp" alt="" width={756} height={900} loading="lazy" className="absolute inset-y-0 right-0 h-full w-full object-cover opacity-45 lg:w-[56%] lg:opacity-100" />
        <div className="absolute inset-0 bg-gradient-to-t from-ink-950 via-ink-950/60 to-ink-950/30 lg:bg-gradient-to-r lg:from-ink-950 lg:from-45% lg:via-ink-950/70 lg:via-60% lg:to-transparent" />
        <div className="relative mx-auto max-w-[1240px] px-5 py-32 sm:px-8 sm:py-44">
          <h2 className="ld-h max-w-[9ch] text-[clamp(46px,7vw,96px)]">Start with one building.</h2>
          <Link to="/register" className={cls(cta, 'mt-10 bg-white text-ink-900 hover:bg-gold-100')}>Create account</Link>
        </div>
      </section>
      <SiteFooter />
    </div>
  )
}
