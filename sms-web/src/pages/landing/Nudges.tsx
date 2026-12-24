import { useEffect, useRef, useState } from 'react'
import { Check, ChevronLeft, RotateCcw } from 'lucide-react'
import { cls } from '../../lib/format'
import { calm, Phone, useSeen } from './parts'

const STEPS = [
  { name: 'Before', when: '3 days early', date: 'Sat 2 January', time: '09:00', text: 'Dear Amina, your rent for January 2027 for A1, Amani Towers is due on 5 January. Amount: KES 45,000. Pay via M-Pesa, or tap' },
  { name: 'Due day', when: 'On the day', date: 'Tue 5 January', time: '08:00', text: 'Dear Amina, we have not received your rent for January 2027 for A1, Amani Towers. Amount due: KES 45,000. Pay via M-Pesa, or tap' },
  { name: 'Overdue', when: 'Days you choose', date: 'Sun 10 January', time: '08:00', text: 'Dear Amina, thank you for your payment of KES 20,000 for A1, Amani Towers. Your remaining balance is KES 25,000. Pay via M-Pesa, or tap' },
] as const
type Phase = 'text' | 'pay' | 'wait' | 'paid'

/** Rent day, played through: the text, the tap, the prompt, the receipt. */
export function Nudges() {
  const [ref, seen] = useSeen<HTMLElement>('-20% 0px')
  const [at, setAt] = useState(0)
  const [phase, setPhase] = useState<Phase>('text')
  const [mine, setMine] = useState(false) // the visitor took over
  const timer = useRef(0)
  const due = at === 2 ? '25,000' : '45,000'
  const s = STEPS[at]
  useEffect(() => {
    if (!seen) return
    if (phase === 'wait') { timer.current = window.setTimeout(() => setPhase('paid'), 2200); return () => clearTimeout(timer.current) }
    if (mine || calm()) return
    timer.current = window.setTimeout(() => {
      if (phase === 'text' && at < 2) setAt(at + 1)
      else if (phase === 'text') setPhase('pay')
      else if (phase === 'pay') setPhase('wait')
      else { setAt(0); setPhase('text') }
    }, phase === 'paid' ? 4200 : phase === 'pay' ? 2400 : 3800)
    return () => clearTimeout(timer.current)
  }, [seen, at, phase, mine])
  const pick = (i: number) => { setMine(true); setAt(i); setPhase('text') }
  const go = (p: Phase) => { setMine(true); setPhase(p) }
  return (
    <section id="reminders" ref={ref} className="sec grid items-center gap-10 lg:grid-cols-[1fr_1.12fr] lg:gap-16">
      <div>
        <h2 className="h2"><span>Polite.</span> <span>On time.</span> <span>Automatic.</span></h2>
        <div className="mt-9 lg:mt-12" role="group" aria-label="When the reminder goes out">
          {STEPS.map((x, i) => (
            <button key={x.name} type="button" aria-pressed={i === at} onClick={() => pick(i)} className="nd-step" data-on={i === at}>
              <span>{x.name}</span><em>{x.when}</em><i><u key={`${at}-${phase === 'text'}`} data-run={i === at && phase === 'text' && !mine && seen} data-full={i === at && (mine || phase !== 'text')} /></i>
            </button>
          ))}
        </div>
      </div>
      <div className="nd-stage">
        <div className="nd-board" aria-hidden>
          <span>A1</span><b>Amina Otieno</b><em data-paid={phase === 'paid'}>{phase === 'paid' ? 'Paid' : at === 0 ? 'Due 5 Jan' : at === 1 ? 'Due' : 'Part paid'}</em>
        </div>
        <Phone className="nd-phone">
          <div className="nd-lock"><p>{s.date}</p><strong className="num">{s.time}</strong></div>
          <div key={at} className="nd-sms">
            <b>FPESA<em>now</em></b><p>{s.text} <button type="button" onClick={() => go('pay')} tabIndex={phase === 'text' ? 0 : -1}>ineac.co/pay/AM24A1</button></p>
          </div>
          <div className="nd-pay" data-up={phase !== 'text'} inert={phase === 'text'}>
            <button type="button" className="flex items-center text-[13px] font-medium text-ink-500" onClick={() => go('text')}><ChevronLeft className="h-4 w-4" />Messages</button>
            {phase === 'paid' ? (
              <div className="nd-done"><span><Check /></span><b className="num">KES {due}</b><p>Received. Thank you, Amina.</p><button type="button" onClick={() => pick(0)}><RotateCcw className="h-3.5 w-3.5" />Again</button></div>
            ) : (
              <>
                <p className="mt-6 text-[14px] text-ink-500">Hello Amina. You owe</p>
                <b className="num mt-0.5 block text-[34px] font-semibold tracking-[-.04em]">KES {due}</b>
                <p className="text-[13px] text-ink-500">A1, Amani Towers</p>
                <button type="button" disabled={phase === 'wait'} onClick={() => go('wait')} className="nd-btn">{phase === 'wait' ? 'Check your phone…' : 'Pay with M-Pesa'}</button>
                <div className={cls('nd-prompt', phase === 'wait' && 'nd-prompt-on')} aria-hidden={phase !== 'wait'}><p>Pay KES {due} to FPESA, account AM24A1?</p><span><i /><i /><i /><i /></span></div>
              </>
            )}
          </div>
        </Phone>
        <p className="nd-tip">Tap the link in the message</p>
      </div>
    </section>
  )
}
