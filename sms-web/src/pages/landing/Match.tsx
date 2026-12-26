import { useEffect, useState } from 'react'
import { cls } from '../../lib/format'
import { calm, money, useSeen } from './parts'

const PAID = [
  { code: 'AM24', unit: 'A12', building: 'Amani Towers', who: 'Amina Otieno', sum: 45000 },
  { code: 'RG07', unit: 'B5', building: 'Ruaka Gardens', who: 'Victor Wekesa', sum: 32000 },
  { code: 'LH31', unit: 'C18', building: 'Lavington Heights', who: 'Grace Njeri', sum: 65000 },
]
const WAYS = ['M-Pesa', 'Bank app'] as const

/** What the system is for: the account number names the building and the unit, and the rest follows. */
export function Match() {
  const [ref, seen] = useSeen<HTMLElement>('-20% 0px')
  const [at, setAt] = useState(0)
  const [step, setStep] = useState(() => (calm() ? 4 : 0))
  const [way, setWay] = useState(0)
  useEffect(() => {
    if (!seen || calm()) return
    const t = setTimeout(() => {
      if (step < 4) setStep(step + 1)
      else { setStep(0); setAt((k) => (k + 1) % PAID.length) }
    }, step === 4 ? 3200 : step === 0 ? 900 : 800)
    return () => clearTimeout(t)
  }, [seen, step])
  const p = PAID[at]
  const steps = [
    ['Tenant pays', `${money(p.sum)} by ${WAYS[way] === 'M-Pesa' ? 'M-Pesa' : 'bank app'}`],
    ['Unit found', `${p.unit}, ${p.building}`],
    ['Receipt sent', `SMS to ${p.who.split(' ')[0]}`],
    ['Money sent', 'To your bank or M-Pesa'],
  ]
  const pick = (i: number) => { setWay(i); setStep(calm() ? 4 : 0) }
  return (
    <section id="payments" ref={ref} className="mt" aria-label="Automatic payment matching">
      <div className="wrap">
        <div className="mt-head">
          <h2 className="h2">Automatic payment matching.</h2>
          <div className="seg" role="group" aria-label="Paid with">{WAYS.map((w, i) => <button key={w} type="button" aria-pressed={i === way} onClick={() => pick(i)}>{w}</button>)}</div>
        </div>
        <div key={at} className="mt-code" aria-label={`Account number ${p.code}${p.unit}: ${p.building}, unit ${p.unit}`}>
          <div data-on={step > 0}><b>{p.code}</b><span>{p.building}</span></div>
          <div data-on={step > 1} data-gold><b>{p.unit}</b><span>{p.who}</span></div>
        </div>
        <ol className="mt-steps">{steps.map(([a, b], i) => <li key={a} className={cls(step > i && 'is-on')}><b>{a}</b><span>{b}</span></li>)}</ol>
        <p className="mt-line">One paybill. Every unit has its own account number. Nobody types anything in.</p>
      </div>
    </section>
  )
}
