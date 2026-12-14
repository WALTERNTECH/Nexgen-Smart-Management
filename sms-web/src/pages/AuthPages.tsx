import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Eye, EyeOff, Landmark, Lock, ShieldCheck } from 'lucide-react'
import toast from 'react-hot-toast'
import { api, errorMessage } from '../lib/api'
import { useAuth, type SessionUser } from '../lib/auth'
import { useBanks } from '../lib/queries'
import { Brand } from '../components/Brand'
import { Button, Check, Field, Input, PhoneInput, Select, phoneError } from '../components/ui'
import { cls } from '../lib/format'

function useWhitePage() {
  useEffect(() => {
    document.body.classList.add('auth-bg')
    return () => document.body.classList.remove('auth-bg')
  }, [])
}

function AuthShell({ children, wide }: { children: ReactNode; wide?: boolean }) {
  useWhitePage()
  return (
    <div className="flex min-h-dvh flex-col bg-white">
      <div className="flex flex-1 flex-col items-center px-4 py-8 sm:justify-center sm:py-12">
        <div className={cls('w-full', wide ? 'max-w-[520px]' : 'max-w-[420px]')}>
          <div className="mb-7 flex justify-center"><Brand /></div>
          <div className="rounded-2xl border border-ink-200 bg-white p-6 shadow-[0_1px_3px_rgba(17,20,24,.06),0_12px_32px_-16px_rgba(17,20,24,.18)] sm:p-8">
            {children}
          </div>
        </div>
      </div>
      <p className="pb-6 text-center text-[12px] text-ink-400">© {new Date().getFullYear()} NEXGEN Smart Management System</p>
    </div>
  )
}

function PasswordInput({ value, onChange, autoComplete, invalid, id }: {
  value: string; onChange: (v: string) => void; autoComplete: string; invalid?: boolean; id?: string
}) {
  const [show, setShow] = useState(false)
  return (
    <div className="relative">
      <Input id={id} type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} invalid={invalid} className="pr-11" />
      <button type="button" onClick={() => setShow((s) => !s)} className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-lg p-2 text-ink-500 hover:text-ink-900" aria-label={show ? 'Hide password' : 'Show password'}>
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  )
}

type AuthResult = { accessToken: string; user: SessionUser }

export function LoginPage() {
  const nav = useNavigate()
  const [params] = useSearchParams()
  const { token, setAuth } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (token) return <Navigate to="/" replace />

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    if (!email.trim() || !password) { setError('Enter your email and password'); return }
    setBusy(true)
    try {
      const res = await api.post<{ data: AuthResult }>('/api/auth/login', { email: email.trim(), password })
      const { accessToken, user } = res.data.data
      if (user.role !== 'agent' || !user.agentId) { setError('This sign-in is for agents. Admins use the admin console.'); return }
      setAuth(user, accessToken)
      nav('/', { replace: true })
    } catch (err) {
      setError(errorMessage(err, 'Could not sign in'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell>
      <h1 className="text-[22px] font-bold tracking-tight text-ink-900">Sign in</h1>
      <p className="mt-1 text-[14px] text-ink-500">Welcome back. Sign in to manage your properties.</p>
      {params.get('expired') && !error && (
        <div className="mt-5 rounded-xl border border-warn-600/20 bg-warn-50 px-3.5 py-2.5 text-[13.5px] text-warn-700">Your session ended. Sign in again.</div>
      )}
      <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
        <Field label="Email address">
          <Input type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        </Field>
        <Field label="Password">
          <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
        </Field>
        {error && <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{error}</div>}
        <Button type="submit" block loading={busy} icon={<Lock className="h-4 w-4" />}>Sign in</Button>
      </form>
      <div className="mt-6 border-t border-ink-100 pt-5 text-center text-[14px] text-ink-600">
        New agent? <Link to="/register" className="font-semibold text-ink-900 underline decoration-gold-400 decoration-2 underline-offset-4">Create an account</Link>
      </div>
    </AuthShell>
  )
}

interface RegisterForm {
  firstName: string; lastName: string; businessName: string; email: string; phone: string; password: string
  officeLocation: string; idNumber: string; kraPin: string
  payoutBank: string; payoutPaybill: string; payoutAccount: string; payoutAccountName: string
}

const EMPTY: RegisterForm = {
  firstName: '', lastName: '', businessName: '', email: '', phone: '', password: '',
  officeLocation: '', idNumber: '', kraPin: '', payoutBank: '', payoutPaybill: '', payoutAccount: '', payoutAccountName: '',
}

function validateStep1(f: RegisterForm) {
  const e: Partial<Record<keyof RegisterForm, string>> = {}
  if (f.firstName.trim().length < 2) e.firstName = 'Enter your first name'
  if (f.lastName.trim().length < 2) e.lastName = 'Enter your last name'
  if (f.businessName.trim().length < 2) e.businessName = 'Enter your agency or business name'
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) e.email = 'Enter a valid email address'
  const p = phoneError(f.phone); if (p) e.phone = p
  if (f.password.length < 8) e.password = 'Use at least 8 characters'
  return e
}

function validateStep2(f: RegisterForm) {
  const e: Partial<Record<keyof RegisterForm, string>> = {}
  if (f.officeLocation.trim().length < 2) e.officeLocation = 'Enter your office location'
  if (!/^\d{6,10}$/.test(f.idNumber.trim())) e.idNumber = 'ID number is 6 to 10 digits'
  if (f.kraPin.trim() && !/^[AP]\d{9}[A-Z]$/i.test(f.kraPin.trim())) e.kraPin = 'KRA PIN looks like A123456789B'
  if (!f.payoutBank) e.payoutBank = 'Choose your bank'
  if (f.payoutBank === 'other' && !/^\d{5,7}$/.test(f.payoutPaybill.trim())) e.payoutPaybill = "Enter your bank's paybill number"
  if (!/^[0-9A-Za-z-]{5,30}$/.test(f.payoutAccount.trim())) e.payoutAccount = 'Enter your account number'
  if (f.payoutAccountName.trim().length < 2) e.payoutAccountName = 'Enter the name on the account'
  return e
}

export function RegisterPage() {
  const nav = useNavigate()
  const { token, setAuth } = useAuth()
  const banks = useBanks()
  const [step, setStep] = useState<1 | 2>(1)
  const [f, setF] = useState<RegisterForm>(EMPTY)
  const [errors, setErrors] = useState<Partial<Record<keyof RegisterForm, string>>>({})
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  if (token) return <Navigate to="/" replace />

  const set = <K extends keyof RegisterForm>(k: K) => (v: RegisterForm[K]) => {
    setF((s) => ({ ...s, [k]: v }))
    if (errors[k]) setErrors((s) => ({ ...s, [k]: undefined }))
  }

  const next = (e: FormEvent) => {
    e.preventDefault()
    const errs = validateStep1(f)
    setErrors(errs)
    if (Object.keys(errs).length === 0) {
      if (!f.payoutAccountName) setF((s) => ({ ...s, payoutAccountName: s.businessName.trim() }))
      setStep(2)
      window.scrollTo(0, 0)
    }
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setFormError(null)
    const errs = validateStep2(f)
    setErrors(errs)
    if (Object.keys(errs).length) return
    if (!confirm) { setFormError('Confirm that the payout account is yours and the details are correct'); return }
    setBusy(true)
    try {
      const res = await api.post<{ data: AuthResult }>('/api/auth/register', {
        firstName: f.firstName.trim(), lastName: f.lastName.trim(), businessName: f.businessName.trim(),
        email: f.email.trim(), phone: `+254${f.phone}`, password: f.password,
        officeLocation: f.officeLocation.trim(), idNumber: f.idNumber.trim(), kraPin: f.kraPin.trim().toUpperCase() || null,
        payoutBank: f.payoutBank, payoutPaybill: f.payoutBank === 'other' ? f.payoutPaybill.trim() : null,
        payoutAccount: f.payoutAccount.trim(), payoutAccountName: f.payoutAccountName.trim(),
      })
      setAuth(res.data.data.user, res.data.data.accessToken)
      toast.success('Your account is ready')
      nav('/', { replace: true })
    } catch (err) {
      const msg = errorMessage(err, 'Could not create your account')
      setFormError(msg)
      if (/email/i.test(msg) || /phone/i.test(msg)) setStep(1)
    } finally {
      setBusy(false)
    }
  }

  const bank = banks.data?.find((b) => b.code === f.payoutBank)

  return (
    <AuthShell wide>
      <div className="mb-6 flex items-center gap-2">
        {[1, 2].map((n) => (
          <div key={n} className={cls('h-1.5 flex-1 rounded-full', step >= n ? 'bg-ink-900' : 'bg-ink-200')} />
        ))}
      </div>
      <p className="text-[12.5px] font-semibold uppercase tracking-wider text-gold-600">Step {step} of 2</p>
      {step === 1 ? (
        <>
          <h1 className="mt-1 text-[22px] font-bold tracking-tight text-ink-900">Create your agent account</h1>
          <p className="mt-1 text-[14px] text-ink-500">Your details as the managing agent.</p>
          <form onSubmit={next} className="mt-6 space-y-4" noValidate>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="First name" error={errors.firstName}>
                <Input value={f.firstName} onChange={(e) => set('firstName')(e.target.value)} autoComplete="given-name" invalid={!!errors.firstName} autoFocus />
              </Field>
              <Field label="Last name" error={errors.lastName}>
                <Input value={f.lastName} onChange={(e) => set('lastName')(e.target.value)} autoComplete="family-name" invalid={!!errors.lastName} />
              </Field>
            </div>
            <Field label="Agency / business name" error={errors.businessName}>
              <Input value={f.businessName} onChange={(e) => set('businessName')(e.target.value)} autoComplete="organization" invalid={!!errors.businessName} />
            </Field>
            <Field label="Business email" error={errors.email}>
              <Input type="email" inputMode="email" autoComplete="email" value={f.email} onChange={(e) => set('email')(e.target.value)} invalid={!!errors.email} />
            </Field>
            <Field label="Phone number" error={errors.phone} hint="Safaricom or Airtel number, 9 digits after +254">
              <PhoneInput value={f.phone} onChange={set('phone')} invalid={!!errors.phone} />
            </Field>
            <Field label="Password" error={errors.password} hint="At least 8 characters">
              <PasswordInput value={f.password} onChange={set('password')} autoComplete="new-password" invalid={!!errors.password} />
            </Field>
            {formError && <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{formError}</div>}
            <Button type="submit" block>Continue</Button>
          </form>
        </>
      ) : (
        <>
          <h1 className="mt-1 text-[22px] font-bold tracking-tight text-ink-900">Business & payout details</h1>
          <p className="mt-1 text-[14px] text-ink-500">Rent your tenants pay is sent to this bank account automatically.</p>
          <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
            <Field label="Office location" error={errors.officeLocation}>
              <Input value={f.officeLocation} onChange={(e) => set('officeLocation')(e.target.value)} invalid={!!errors.officeLocation} autoFocus />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="National ID number" error={errors.idNumber}>
                <Input inputMode="numeric" value={f.idNumber} onChange={(e) => set('idNumber')(e.target.value.replace(/\D/g, '').slice(0, 10))} invalid={!!errors.idNumber} />
              </Field>
              <Field label="KRA PIN" optional error={errors.kraPin}>
                <Input value={f.kraPin} onChange={(e) => set('kraPin')(e.target.value.toUpperCase().slice(0, 11))} invalid={!!errors.kraPin} />
              </Field>
            </div>

            <div className="rounded-2xl border border-ink-200 bg-ink-50/60 p-4">
              <div className="mb-3 flex items-center gap-2 text-[14px] font-semibold text-ink-900"><Landmark className="h-4 w-4 text-gold-600" />Payout bank account</div>
              <div className="space-y-4">
                <Field label="Bank" error={errors.payoutBank}>
                  <Select value={f.payoutBank} onChange={(e) => set('payoutBank')(e.target.value)} invalid={!!errors.payoutBank}>
                    <option value="">Choose your bank</option>
                    {banks.data?.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
                    <option value="other">Other bank (enter paybill)</option>
                  </Select>
                </Field>
                {f.payoutBank === 'other' && (
                  <Field label="Bank paybill number" error={errors.payoutPaybill}>
                    <Input inputMode="numeric" value={f.payoutPaybill} onChange={(e) => set('payoutPaybill')(e.target.value.replace(/\D/g, '').slice(0, 7))} invalid={!!errors.payoutPaybill} />
                  </Field>
                )}
                <Field label="Account number" error={errors.payoutAccount} hint={bank ? `Paid via ${bank.name} paybill ${bank.paybill}` : undefined}>
                  <Input value={f.payoutAccount} onChange={(e) => set('payoutAccount')(e.target.value.replace(/\s/g, '').slice(0, 30))} invalid={!!errors.payoutAccount} />
                </Field>
                <Field label="Account name" error={errors.payoutAccountName}>
                  <Input value={f.payoutAccountName} onChange={(e) => set('payoutAccountName')(e.target.value)} invalid={!!errors.payoutAccountName} />
                </Field>
              </div>
            </div>

            <div className="flex gap-2.5 rounded-xl bg-gold-50 px-3.5 py-3 text-[13px] leading-relaxed text-gold-700">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
              <span>Each payment is recorded against the tenant, a 0.5% platform fee is kept, and the rest is paid to this account.</span>
            </div>
            <Check checked={confirm} onChange={setConfirm} label="This account belongs to me or my business and the details are correct." />
            {formError && <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{formError}</div>}
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button variant="secondary" icon={<ArrowLeft className="h-4 w-4" />} onClick={() => { setStep(1); setFormError(null) }}>Back</Button>
              <Button type="submit" block loading={busy} className="sm:flex-1">Create account</Button>
            </div>
          </form>
        </>
      )}
      <div className="mt-6 border-t border-ink-100 pt-5 text-center text-[14px] text-ink-600">
        Already have an account? <Link to="/login" className="font-semibold text-ink-900 underline decoration-gold-400 decoration-2 underline-offset-4">Sign in</Link>
      </div>
    </AuthShell>
  )
}
