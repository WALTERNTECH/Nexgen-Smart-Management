import { useEffect, useState, type CSSProperties } from 'react'
import '@fontsource-variable/plus-jakarta-sans'
import '@fontsource/geist-mono/latin-500.css'
import './landing.css'
import { Hero } from './landing/Hero'
import { Nudges } from './landing/Nudges'
import { Count, money, Pill } from './landing/parts'
import { Showcase } from './landing/Showcase'
import { TryIt } from './landing/TryIt'
import { SiteFooter } from './LegalPages'

/** Even steps on a wide range: 50,000 to 10 million. */
const STEPS = [50, 100, 150, 200, 300, 400, 500, 750, 1000, 1500, 2000, 3000, 4000, 5000, 7500, 10000].map((k) => k * 1000)

function Price() {
  const [n, setN] = useState(8)
  const rent = STEPS[n]
  return (
    <section id="price" aria-label="Price" className="sec !pt-0">
      <div className="pr">
        <div><h2 className="h2 text-white">Free. Really.</h2><p className="mt-5 max-w-[30ch] text-[17px] leading-relaxed text-ink-300">You pay only when rent comes through the paybill. Everything else costs nothing.</p>
          <p className="pr-big num" aria-label="0.5 percent">0.5<span>%</span></p></div>
        <div className="pr-calc">
          <label htmlFor="rent" className="text-[14.5px] font-medium text-ink-600">Rent through the paybill each month</label>
          <b className="mt-1 block text-[clamp(30px,3.6vw,42px)] font-semibold tracking-[-.045em]"><Count to={rent} ms={350} /></b>
          <input id="rent" type="range" min={0} max={STEPS.length - 1} value={n} onChange={(e) => setN(Number(e.target.value))} aria-valuetext={money(rent)} className="rgi mt-4" style={{ '--p': `${(n / (STEPS.length - 1)) * 100}%` } as CSSProperties} />
          <dl className="mt-6">{[['Units, tenants, leases', 'Free'], ['Reminders and statements', 'Free'], ['Cash and bank payments', 'Free']].map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}<div className="pr-fee"><dt>Our fee</dt><dd><Count to={rent / 200} ms={350} /></dd></div></dl>
          <p className="mt-4 text-[13px] leading-relaxed text-ink-500">Safaricom’s own transfer charge comes out of each payout.</p>
        </div>
      </div>
    </section>
  )
}

export function LandingPage() {
  useEffect(() => {
    document.body.style.background = '#fff'
    document.documentElement.classList.add('ld-smooth')
    return () => { document.body.style.background = ''; document.documentElement.classList.remove('ld-smooth') }
  }, [])
  return (
    <div className="ld">
      <main><Hero /><Nudges /><Showcase /><TryIt /><Price />
        <section className="fin" aria-label="Get started">
          <img className="fin-l" src="/landing/b2.webp" alt="" loading="lazy" /><img className="fin-r" src="/landing/b1.webp" alt="" loading="lazy" /><img className="fin-c" src="/landing/clouds.webp" alt="" loading="lazy" />
          <div><h2>Start with one building.</h2><div className="mt-8 flex justify-center"><Pill to="/register">Get started</Pill></div></div>
        </section>
      </main>
      <SiteFooter />
    </div>
  )
}
