import { useEffect, useState } from 'react'
import { calm, Phone, useSeen } from './parts'

const STEPS = [
  { name: 'Before', when: '3 days early', date: 'Saturday 2 January', time: '09:00', text: 'Dear Amina, your rent for January 2027 for A12, Amani Towers is due on 5 January. Amount: KES 45,000.' },
  { name: 'Due day', when: 'On the day', date: 'Tuesday 5 January', time: '08:00', text: 'Dear Amina, we have not received your rent for January 2027 for A12, Amani Towers. Amount due: KES 45,000.' },
  { name: 'Overdue', when: 'On the days you choose', date: 'Sunday 10 January', time: '08:00', text: 'Dear Amina, thank you for your payment of KES 20,000 for A12, Amani Towers. Your remaining balance is KES 25,000.' },
] as const

/** The texts a tenant gets, with the agency's own name on them. */
export function Nudges() {
  const [ref, seen] = useSeen<HTMLElement>('-20% 0px')
  const [at, setAt] = useState(0)
  const [mine, setMine] = useState(false) // the visitor took over
  const [name, setName] = useState('')
  useEffect(() => {
    if (!seen || mine || calm()) return
    const t = setTimeout(() => setAt((k) => (k + 1) % STEPS.length), 3800)
    return () => clearTimeout(t)
  }, [seen, at, mine])
  const s = STEPS[at]
  const from = name.trim() || 'Amani Homes'
  return (
    <section id="reminders" ref={ref} className="nd" aria-label="Reminders">
      <div className="wrap">
        <div className="nd-side">
          <h2 className="h2">Reminders.</h2>
          <div className="nd-steps" role="group" aria-label="When the reminder goes out">
            {STEPS.map((x, i) => (
              <button key={x.name} type="button" aria-pressed={i === at} onClick={() => { setMine(true); setAt(i) }}>
                <b>{x.name}</b><span>{x.when}</span><i><u key={at} data-run={i === at && !mine && seen} data-full={i === at && mine} /></i>
              </button>
            ))}
          </div>
          <label className="nd-name"><span>They go out in your name. Try it.</span>
            <input value={name} maxLength={20} placeholder="Your agency name" onChange={(e) => { setMine(true); setName(e.target.value) }} /></label>
        </div>
        <div className="nd-stage">
          <div className="nd-rise" aria-hidden>{Array.from({ length: 9 }, (_, i) => <i key={i} />)}</div>
          <Phone className="nd-phone">
            <div className="nd-lock"><p>{s.date}</p><strong className="num">{s.time}</strong></div>
            <div key={at} className="nd-sms"><b>FPESA<em>now</em></b><p><strong>{from}:</strong> {s.text} Pay by M-Pesa or bank app: Paybill 123456, Account AM24A12</p></div>
          </Phone>
        </div>
      </div>
    </section>
  )
}
