import { useEffect, useRef, useState, type FormEvent, type Ref } from 'react'
import { AxiosError } from 'axios'
import toast from 'react-hot-toast'
import { api, errorMessage } from '../lib/api'
import type { SessionUser } from '../lib/auth'
import { Button } from './ui'

/** The server's answer when a code must be entered before going on. */
export interface CodeRequired { codeRequired: true; ticket: string; sentTo: string; via: 'email' | 'sms'; canText: boolean; expiresInMinutes: number; devCode?: string }
export interface AuthResult { accessToken: string; user: SessionUser }
export const needsCode = (d: AuthResult | CodeRequired): d is CodeRequired => 'codeRequired' in d

const WAIT = 45

/** Six big boxes over one real field, so typing, pasting and the phone's own code fill all work. */
export function CodeBoxes({ value, onChange, bad, field }: { value: string; onChange: (v: string) => void; bad?: boolean; field?: Ref<HTMLInputElement> }) {
  const [here, setHere] = useState(false)
  return (
    <div className="code-boxes" data-bad={bad}>
      {Array.from({ length: 6 }, (_, i) => <span key={i} aria-hidden data-on={here && i === Math.min(value.length, 5)}>{value[i] ?? ''}</span>)}
      <input ref={field} aria-label="6-digit code" aria-invalid={bad} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={value} autoFocus
        onFocus={() => setHere(true)} onBlur={() => setHere(false)} onSelect={(e) => { const n = e.currentTarget.value.length; if (e.currentTarget.selectionStart !== n) e.currentTarget.setSelectionRange(n, n) }}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))} />
    </div>
  )
}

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

  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); void check(code) }} className="code" noValidate>
      <h1>Enter the code</h1>
      <p className="auth-lead">Sent to <b>{step.sentTo}</b></p>
      <CodeBoxes field={input} value={code} bad={!!error} onChange={(v) => { setCode(v); if (v.length === 6 && v !== code) void check(v) }} />
      {error && <div role="alert" className="auth-bad mt-4">{error}</div>}
      <Button type="submit" block loading={busy} className="mt-6">{action}</Button>
      <div className="auth-foot space-y-3">
        {wait > 0 ? <p>New code in {wait}s</p> : <p><button type="button" disabled={sending} onClick={() => void resend(false)}>Send a new code</button></p>}
        {step.via === 'email' && step.canText && wait <= 0 && <p><button type="button" disabled={sending} onClick={() => void resend(true)}>Text it to me</button></p>}
        <p><button type="button" onClick={onBack}>{backLabel}</button></p>
      </div>
    </form>
  )
}
