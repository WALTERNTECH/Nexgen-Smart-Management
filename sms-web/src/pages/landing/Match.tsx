import { useEffect, useState, type CSSProperties } from 'react'
import { calm, money, useSeen } from './parts'

const PAID = [
  { code: 'AM24', unit: 'A12', building: 'Amani Towers', who: 'Amina Otieno', sum: 45000, way: 'M-Pesa' },
  { code: 'RG07', unit: 'B05', building: 'Ruaka Gardens', who: 'Victor Wekesa', sum: 32000, way: 'Bank app' },
  { code: 'LH31', unit: 'C18', building: 'Lavington Heights', who: 'Grace Njeri', sum: 65000, way: 'M-Pesa' },
]
const LINES = [50, 150, 250]

/** Payments that have just come in, running along under the hero. */
export function Ticker() {
  const row = [...PAID, { code: 'KP12', unit: 'D07', sum: 28000 }, { code: 'RC03', unit: 'A21', sum: 52000 }, { code: 'SY13', unit: 'M04', sum: 22000 }, { code: 'AM24', unit: 'B09', sum: 65000 }, { code: 'RG07', unit: 'A16', sum: 32000 }]
  return (
    <div className="tk" aria-hidden><strong>Sample payments</strong><div>{[0, 1].map((k) => <p key={k}>{row.map((r, i) => <span key={i}>{r.code}<b>{r.unit}</b><em className="num">{money(r.sum)}</em><i>Paid</i></span>)}</p>)}</div></div>
  )
}

/** What the system is for: the account number names the building and the unit, and the rest follows. */
export function Match() {
  const [ref, seen] = useSeen<HTMLElement>('-15% 0px')
  const [at, setAt] = useState(0)
  const [step, setStep] = useState(() => (calm() ? 5 : 0))
  useEffect(() => {
    if (!seen || calm()) return
    const t = setTimeout(() => {
      if (step < 5) setStep(step + 1)
      else { setStep(0); setAt((k) => (k + 1) % PAID.length) }
    }, step === 5 ? 3400 : step === 0 ? 700 : step === 1 ? 1100 : 550)
    return () => clearTimeout(t)
  }, [seen, step])
  const p = PAID[at]
  const out = [['Unit marked paid', `${p.unit}, ${p.building}`], ['Receipt texted', p.who], ['Money sent on', 'To your bank or M-Pesa']]
  return (
    <section id="payments" ref={ref} className="mt" aria-label="Automatic payment matching">
      <div className="wrap">
        <div className="hd"><h2 className="h2">Automatic payment matching.</h2><p>One paybill. Every unit has its own account number.</p></div>
        <div className="mt-flow">
          <div className="mt-in" role="group" aria-label="Send a sample payment">
            {PAID.map((x, i) => <button key={x.code} type="button" aria-pressed={i === at} onClick={() => { setAt(i); setStep(calm() ? 5 : 0) }}><b>{x.who}</b><span>{x.way}</span><strong className="num">{money(x.sum)}</strong></button>)}
          </div>
          <svg className="mt-wire" viewBox="0 0 100 300" preserveAspectRatio="none" aria-hidden>{LINES.map((y, i) => <g key={y} data-on={i === at && step > 0}><path d={`M0 ${y} C60 ${y} 40 150 100 150`} /><path pathLength={1} d={`M0 ${y} C60 ${y} 40 150 100 150`} /></g>)}</svg>
          <i className="mt-pipe" data-on={step > 0} aria-hidden />
          <div className="mt-core" data-on={step > 1}>
            <p>Account number</p>
            <div className="mt-flap" aria-label={`${p.code}${p.unit}`}>{[...p.code, ...p.unit].map((ch, i) => <span key={i} data-unit={i > 3}><b key={`${at}-${step > 1}`} style={{ '--i': i } as CSSProperties}>{step > 1 ? ch : '·'}</b></span>)}</div>
            <div className="mt-read"><span style={{ flex: 4 }}>{step > 1 ? p.building : 'Building'}</span><span style={{ flex: 3 }}>{step > 1 ? p.who : 'Unit'}</span></div>
          </div>
          <i className="mt-pipe" data-on={step > 2} aria-hidden />
          <svg className="mt-wire" viewBox="0 0 100 300" preserveAspectRatio="none" aria-hidden>{LINES.map((y, i) => <g key={y} data-on={step > i + 2}><path d={`M0 150 C60 150 40 ${y} 100 ${y}`} /><path pathLength={1} d={`M0 150 C60 150 40 ${y} 100 ${y}`} /></g>)}</svg>
          <ul className="mt-out">{out.map(([a, b], i) => <li key={a} data-on={step > i + 2}><b>{a}</b><span>{b}</span><svg viewBox="0 0 20 20" aria-hidden><path d="m4 10.500 4 4 8-9" /></svg></li>)}</ul>
        </div>
      </div>
    </section>
  )
}
