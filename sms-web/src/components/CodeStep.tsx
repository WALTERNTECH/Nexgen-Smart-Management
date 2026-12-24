import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AxiosError } from 'axios'
import toast from 'react-hot-toast'
import { ShieldCheck } from 'lucide-react'
import { api, errorMessage } from '../lib/api'
import type { SessionUser } from '../lib/auth'
import { Button, Field, Input } from './ui'

/** The server's answer when a code must be entered before going on. */
export interface CodeRequired { codeRequired: true; ticket: string; sentTo: string; via: 'email' | 'sms'; canText: boolean; expiresInMinutes: number; devCode?: string }
export interface AuthResult { accessToken: string; user: SessionUser }
export const needsCode = (d: AuthResult | CodeRequired): d is CodeRequired => 'codeRequired' in d

const WAIT = 45

/**
 * The 6-digit code we emailed (or texted). Used for sign-in, sign-up and a
 * change of email. `onRestart` is called when the code can no longer be used
 * and the form before it has to be sent again.
 */
export function CodeStep({ start, action, onDone, onRestart, onBack, backLabel = 'Back' }: {
  start: CodeRequired; action: string
  onDone: (r: AuthResult) => void | Promise<void>; onRestart: (message: string) => void; onBack: () => void; backLabel?: string
}) {
  const [step, setStep] = useState(start)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const [wait, setWait] = useState(WAIT)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (wait <= 0) return
    const t = setTimeout(() => setWait((w) => w - 1), 1000)
    return () => clearTimeout(t)
  }, [wait])

  const failed = (err: unknown, fallback: string) => {
    const message = errorMessage(err, fallback)
    if ((err as AxiosError<{ code?: string }>)?.response?.data?.code === 'CODE_RESTART') return onRestart(message)
    setError(message)
  }

  const check = async (value: string) => {
    if (busy) return
    setError(null)
    if (!/^\d{6}$/.test(value)) { setError('Enter the 6-digit code'); return }
    setBusy(true)
    try {
      const r = await api.post<{ data: AuthResult }>('/api/auth/verify-code', { ticket: step.ticket, code: value })
      await onDone(r.data.data)
    } catch (err) {
      setCode('')
      failed(err, 'Could not check the code')
      setTimeout(() => input.current?.focus(), 0)
    } finally { setBusy(false) }
  }

  const resend = async (text: boolean) => {
    setError(null); setSending(true)
    try {
      const r = await api.post<{ data: CodeRequired }>('/api/auth/resend-code', { ticket: step.ticket, text })
      setStep(r.data.data); setCode(''); setWait(WAIT)
      toast.success(`New code sent to ${r.data.data.sentTo}`)
    } catch (err) { failed(err, 'Could not send the code') } finally { setSending(false) }
  }

  const link = 'font-semibold text-ink-900 underline decoration-gold-400 decoration-2 underline-offset-4 disabled:opacity-50'
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); void check(code) }} className="space-y-4" noValidate>
      <p className="text-[14px] text-ink-600">We sent a code to <span className="font-semibold text-ink-900">{step.sentTo}</span>. It works for {step.expiresInMinutes} minutes.</p>
      <Field label="6-digit code">
        <Input ref={input} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} autoFocus placeholder="••••••" invalid={!!error}
          className="text-center text-[20px] font-bold tracking-[0.5em]"
          onChange={(e) => {
            const v = e.target.value.replace(/\D/g, '').slice(0, 6)
            setCode(v)
            if (v.length === 6 && v !== code) void check(v)
          }} />
      </Field>
      {error && <div role="alert" className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{error}</div>}
      <Button type="submit" block loading={busy} icon={<ShieldCheck className="h-4 w-4" />}>{action}</Button>
      <div className="space-y-1.5 text-center text-[13.5px] text-ink-500">
        <p>
          {step.via === 'email' ? 'Not there? Check your spam folder. ' : 'No SMS yet? '}
          {wait > 0 ? <>You can ask again in {wait}s.</> : <button type="button" disabled={sending} onClick={() => void resend(false)} className={link}>Send a new code</button>}
        </p>
        {step.via === 'email' && step.canText && wait <= 0 && <p><button type="button" disabled={sending} onClick={() => void resend(true)} className={link}>Text it to my phone instead</button></p>}
        <p><button type="button" onClick={onBack} className="font-semibold text-ink-600 hover:text-ink-900">{backLabel}</button></p>
      </div>
    </form>
  )
}
