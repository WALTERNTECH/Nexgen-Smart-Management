import { useEffect, useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { AlertTriangle, ArrowRight, CheckCircle2, ChevronDown, Copy, KeyRound, Lock, Power, RotateCcw, ShieldCheck, Smartphone, Trash2, UserX, Users } from 'lucide-react'
import { api, errorMessage, get, post } from '../lib/api'
import { useAuth } from '../lib/auth'
import { CodeStep, needsCode, type AuthResult, type CodeRequired } from '../components/CodeStep'
import { cls, date, dateTime, kes, MONTHS, plural, prettyPhone } from '../lib/format'
import { Brand } from '../components/Brand'
import { Badge, Button, Card, Check, Confirm, Empty, ErrorBox, Field, Input, Loading, Modal, PageHeader, PhoneInput, SearchInput, Select, Stat, Tabs, phoneError } from '../components/ui'

// ── Types ─────────────────────────────────────────────────────────────────

interface Summary {
  period: { month: number; year: number }
  agents: { total: number; active: number }; properties: { total: number }
  units: { total: number; occupied: number; vacant: number }; tenants: { total: number }
  financials: { monthly_gross: number; monthly_commission: number; all_time_commission: number; transaction_count: number; paid_out: number }
  payouts: { attention: number; in_flight: number; unmatched: number }
}
interface MpesaStatus {
  environment: 'production' | 'sandbox'; shortcode: string; consumerKey: string; initiatorName: string
  has: { consumerSecret: boolean; passkey: boolean; securityCredential: boolean }
  live: boolean; source: 'console' | 'env'; registeredAt: string | null
  lastCheck: { ok: boolean; at: string; message: string; warning?: boolean } | null; payoutsReady: boolean; confirmationUrl: string
  balance: { status: 'asked' | 'ok' | 'failed'; at: string; message?: string; accounts?: Array<{ name: string; available: number }> } | null
  mode?: 'direct' | 'gateway'
  gateway?: {
    url: string; connectedAt: string; checkedAt: string | null; lastError: string | null
    status: { shortcode?: string; environment?: string; prompts?: boolean; payouts?: boolean; enabled?: boolean; paybillRegisteredAt?: string | null; paybillResult?: string | null
      lastNoticeAt?: string | null; pull?: { on: boolean; lastAt?: string | null; lastResult?: string | null }
      totals?: { received: number; available: number; paidOut: number; inFlight: number } } | null
  } | null
}

/** Reminders, receipts and codes are not leaving: said on the first page, not found out from a tenant. */
function SmsDown() {
  const q = useQuery({ queryKey: ['sms-settings'], queryFn: () => get<{ health?: { state: string; reason: string | null } }>('/api/admin/platform/sms'), staleTime: 60_000, retry: false })
  const h = q.data?.health
  if (!h || h.state === 'ok') return null
  return (
    <div className="mb-4 rounded-2xl border border-bad-600/20 bg-bad-50 p-4 text-[14px] text-bad-700">
      <div className="font-bold">No SMS is going out</div>
      <p className="mt-1">{h.reason}. Reminders, receipts and codes by SMS wait until this is fixed.</p>
      <Link to="/messaging" className="mt-2 inline-flex items-center gap-1 font-semibold underline underline-offset-2">Open Email & SMS</Link>
    </div>
  )
}

/** Safaricom has never sent a paybill notice, and the backup that asks for them is off. */
const paybillSilent = (m?: MpesaStatus) => {
  const s = m?.mode === 'gateway' ? m.gateway?.status : null
  return !!s?.pull && !s.pull.on && !s.lastNoticeAt
}

function PaybillSilent() {
  return (
    <div className="mb-4 rounded-2xl border border-warn-600/25 bg-warn-50 p-4 text-[14px] text-warn-700">
      <div className="font-bold">Paybill rent is not arriving by itself</div>
      <p className="mt-1">Safaricom has not sent a single paybill notice. In the FPESA Markets console, open Payments → Real estate and turn on the backup (Pull): it asks Safaricom every minute. Until then, add each payment with its M-Pesa code.</p>
      <Link to="/statement" className="mt-2 inline-flex items-center gap-1 font-semibold underline underline-offset-2">Add a payment by its code</Link>
    </div>
  )
}

/**
 * The paybill's Daraja app belongs to FPESA Markets, and Safaricom gives a
 * paybill's payment addresses to one app only. Connected here, every prompt,
 * payout and fee transfer goes through FPESA Markets, and rent sits on its own
 * ledger there, apart from trading money.
 */
function GatewayCard({ m, canEdit }: { m?: MpesaStatus; canEdit: boolean }) {
  const qc = useQueryClient()
  const g = m?.gateway
  const [f, setF] = useState({ url: '', key: '' })
  const [off, setOff] = useState(false)
  useEffect(() => { if (g?.url) setF((s) => ({ ...s, url: s.url || g.url })) }, [g?.url])
  const connect = useMutation({
    mutationFn: () => api.put('/api/admin/platform/mpesa/gateway', f),
    onSuccess: () => { toast.success('Connected to FPESA Markets'); setF((s) => ({ ...s, key: '' })); qc.invalidateQueries({ queryKey: ['mpesa'] }); qc.invalidateQueries({ queryKey: ['admin-summary'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const disconnect = useMutation({
    mutationFn: () => post('/api/admin/platform/mpesa/gateway/disconnect'),
    onSuccess: () => { toast.success('Disconnected from FPESA Markets'); setOff(false); qc.invalidateQueries({ queryKey: ['mpesa'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const st = g?.status
  const row = (label: string, on?: boolean, offText = 'Off') => (
    <li className="flex items-center justify-between"><span className="text-ink-600">{label}</span>{on ? <Badge status="paid">On</Badge> : <Badge status="vacant">{offText}</Badge>}</li>
  )
  return (
    <Card title="Through FPESA Markets" className="mb-5">
      <p className="mb-4 text-[13.5px] text-ink-600">
        The paybill and its Safaricom keys stay with FPESA Markets. Tenants pay the same paybill; rent is matched and paid out here,
        and kept on its own ledger there, apart from trading money. Paste the two values from the FPESA Markets console (Payments → Real estate).
      </p>
      {g && (
        <div className="mb-4 grid gap-4 sm:grid-cols-2">
          <ul className="space-y-2 text-[13.5px]">
            <li className="flex items-center justify-between"><span className="text-ink-600">Paybill</span><span className="num font-semibold">{st?.shortcode || '—'}</span></li>
            {row('Gateway', st?.enabled !== false && !!st, st?.enabled === false ? 'Switched off there' : 'No answer')}
            {row('Payment prompts', st?.prompts, 'Not set up there')}
            {row('Payouts to agents', st?.payouts, 'Not set up there')}
            {row('Paybill payments arrive by themselves', !paybillSilent(m), 'Not yet')}
          </ul>
          <div className="rounded-xl bg-ink-50 p-3.5 text-[13px]">
            <div className="mb-1 font-semibold text-ink-800">Rent ledger at FPESA Markets</div>
            {st?.totals ? (
              <ul className="space-y-1">
                <li className="flex justify-between"><span className="text-ink-600">On hand</span><span className="num font-semibold">{kes(st.totals.available)}</span></li>
                <li className="flex justify-between"><span className="text-ink-600">Received</span><span className="num">{kes(st.totals.received)}</span></li>
                <li className="flex justify-between"><span className="text-ink-600">Paid out</span><span className="num">{kes(st.totals.paidOut)}</span></li>
              </ul>
            ) : <div className="text-ink-500">No figures yet.</div>}
            <div className="mt-1.5 text-[11.5px] text-ink-500">Connected {dateTime(g.connectedAt)}{g.checkedAt ? ` · checked ${dateTime(g.checkedAt)}` : ''}</div>
          </div>
        </div>
      )}
      {g?.lastError && <div className="mb-4 rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13px] text-bad-700">{g.lastError}</div>}
      {paybillSilent(m) && <PaybillSilent />}
      {st && !st.paybillRegisteredAt && <div className="mb-4 rounded-xl bg-warn-50 px-3.5 py-2.5 text-[13px] text-warn-700">{st.paybillResult ?? 'Payment prompts and payouts work now. For tenants paying through the paybill menu, register the paybill addresses in the FPESA Markets console; until then, add those payments with Statement check.'}</div>}
      {canEdit && (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Gateway address" hint="Ends in /api/gateway/estate"><Input value={f.url} onChange={(e) => setF((s) => ({ ...s, url: e.target.value.trim() }))} placeholder="https://…/api/gateway/estate" autoComplete="off" /></Field>
            <Field label="Connect key" hint={g ? 'Saved — leave blank to keep it' : 'Starts with fpk_'}><Input type="password" value={f.key} onChange={(e) => setF((s) => ({ ...s, key: e.target.value.trim() }))} autoComplete="new-password" /></Field>
          </div>
          <div className="flex flex-col-reverse gap-2 border-t border-ink-100 pt-4 sm:flex-row sm:justify-end">
            {g && <Button variant="secondary" icon={<Power className="h-4 w-4" />} onClick={() => setOff(true)}>Disconnect</Button>}
            <Button loading={connect.isPending} disabled={!f.url || (!g && !f.key)} onClick={() => connect.mutate()}>{g ? 'Check & save' : 'Connect'}</Button>
          </div>
        </div>
      )}
      <Confirm open={off} onClose={() => setOff(false)} onConfirm={() => disconnect.mutate()} loading={disconnect.isPending} danger confirmLabel="Disconnect"
        title="Disconnect from FPESA Markets?" text="Prompts and payouts then use the paybill keys saved below on this page. Rent already at FPESA Markets stays on its ledger there." />
    </Card>
  )
}
interface AdminPayment {
  id: string; gross_amount: number; platform_fee: number; agent_amount: number; payment_method: string; mpesa_receipt: string | null
  payout_status: string; payout_error: string | null; payout_receipt: string | null; created_at: string; payer_name?: string | null
  payout_charge?: number; payout_done?: number
  agent?: { id: string; business_name: string | null; payout_bank?: string | null; payout_account?: string | null }
  property?: { id: string; name: string }; unit?: { id: string; unit_number: string }; tenant?: { id: string; full_name: string } | null
}
interface AgentRow {
  userId: string; agentId: string; fullName: string; email: string; phone: string | null; businessName: string | null
  payoutBank: string | null; payoutReady: boolean; isActive: boolean; joinedAt: string
  stats: { properties: number; transactions: number; monthly_gross: number; monthly_commission: number }
}
interface AgentDetail {
  agent: {
    id: string; fullName: string; email: string; phone: string | null; businessName: string | null
    officeLocation: string | null; idNumber: string | null; kraPin: string | null
    payout: { bank: string | null; paybill: string | null; account: string | null; accountName: string | null }
    platformFeePercent: number; isActive: boolean; joinedAt: string; lastLoginAt: string | null
    deactivationReason: string | null
  }
  stats: { totalProperties: number; totalUnits: number; occupiedUnits: number; totalTransactions: number; allTimeCommission: number }
}
interface Unmatched { id: string; trans_id: string; amount: number; bill_ref: string | null; msisdn: string | null; payer_name: string | null; trans_time: string | null; created_at: string
  suggestions?: Array<{ account: string; unit: string; property: string }> }

const METHOD: Record<string, string> = { paybill: 'M-Pesa', mpesa_stk: 'M-Pesa prompt', cash: 'Cash', bank: 'Bank', kopokopo: 'M-Pesa' }

// ── Sign in ───────────────────────────────────────────────────────────────

export function LoginPage() {
  const nav = useNavigate()
  const { token, setAuth } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [code, setCode] = useState<CodeRequired | null>(null)
  useEffect(() => { document.body.classList.add('auth-bg'); return () => document.body.classList.remove('auth-bg') }, [])
  if (token) return <Navigate to="/" replace />
  const enter = ({ user, accessToken }: AuthResult) => {
    if (user.role !== 'admin' && user.role !== 'super_admin') { setCode(null); setError('This account is not an admin.'); return }
    setAuth(user, accessToken)
    nav(user.mustChangePassword ? '/account' : '/', { replace: true })
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const res = await api.post<{ data: AuthResult | CodeRequired }>('/api/auth/login', { email: email.trim(), password })
      if (needsCode(res.data.data)) setCode(res.data.data)
      else enter(res.data.data)
    } catch (err) {
      setError(errorMessage(err, 'Could not sign in'))
    } finally { setBusy(false) }
  }
  return (
    <div className="flex min-h-dvh flex-col items-center bg-white px-4 py-10 sm:justify-center">
      <div className="w-full max-w-[400px]">
        <div className="mb-7 flex justify-center"><Brand /></div>
        <div className="rounded-2xl border border-ink-200 bg-white p-6 shadow-[0_1px_3px_rgba(17,20,24,.06),0_12px_32px_-16px_rgba(17,20,24,.18)] sm:p-8">
          {code ? <>
            <h1 className="mb-1 text-[22px] font-bold tracking-tight">Check your {code.via === 'sms' ? 'phone' : 'email'}</h1>
            <CodeStep key={code.ticket} start={code} action="Sign in" onDone={enter} backLabel="Use another account"
              onBack={() => { setCode(null); setPassword('') }} onRestart={(m) => { setCode(null); setPassword(''); setError(m) }} />
          </> : resetting ? <ResetPassword email={email} onDone={(e) => { setResetting(false); setEmail(e); setPassword('') }} /> : <>
          <h1 className="text-[22px] font-bold tracking-tight">Admin sign in</h1>
          <p className="mt-1 text-[14px] text-ink-500">Platform administration.</p>
          <form onSubmit={submit} className="mt-6 space-y-4">
            <Field label="Email address"><Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></Field>
            <Field label="Password"><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
            <div className="-mt-1 text-right"><button type="button" onClick={() => setResetting(true)} className="text-[13.5px] font-semibold text-ink-700 hover:text-ink-900 hover:underline">Forgot password?</button></div>
            {error && <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{error}</div>}
            <Button type="submit" block loading={busy} icon={<Lock className="h-4 w-4" />}>Sign in</Button>
          </form>
          </>}
        </div>
      </div>
    </div>
  )
}

/** Forgotten password: a 6-digit code by SMS to the phone on the account. */
function ResetPassword({ email, onDone }: { email: string; onDone: (email: string) => void }) {
  const [identifier, setIdentifier] = useState(email)
  const [sent, setSent] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const ask = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setBusy(true)
    try {
      const r = await api.post<{ data: { phoneHint: string; emailHint?: string } }>('/api/auth/forgot-password', { identifier: identifier.trim() })
      const { phoneHint, emailHint } = r.data.data
      setSent([phoneHint && `the phone ending ${phoneHint.replace(/[^0-9]/g, '')}`, emailHint].filter(Boolean).join(' and ') || 'your phone')
    } catch (err) { setError(errorMessage(err, 'Could not send the code')) } finally { setBusy(false) }
  }
  const reset = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    if (!/^\d{6}$/.test(code)) return setError('Enter the 6-digit code we sent')
    if (password.length < 8) return setError('The new password must be at least 8 characters')
    setBusy(true)
    try {
      await api.post('/api/auth/reset-password', { identifier: identifier.trim(), code, newPassword: password })
      toast.success('Password changed — sign in with the new one')
      onDone(identifier.includes('@') ? identifier.trim() : '')
    } catch (err) { setError(errorMessage(err, 'Could not change the password')) } finally { setBusy(false) }
  }
  return (
    <>
      <h1 className="text-[22px] font-bold tracking-tight">Reset your password</h1>
      <p className="mt-1 text-[14px] text-ink-500">{sent ? `Code sent to ${sent}. It expires in 15 minutes.` : 'We send a code to the phone and email on your account.'}</p>
      {!sent ? (
        <form onSubmit={ask} className="mt-6 space-y-4">
          <Field label="Email or phone number"><Input value={identifier} onChange={(e) => setIdentifier(e.target.value)} autoFocus /></Field>
          {error && <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{error}</div>}
          <Button type="submit" block loading={busy}>Send me a code</Button>
        </form>
      ) : (
        <form onSubmit={reset} className="mt-6 space-y-4">
          <Field label="6-digit code"><Input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} autoFocus /></Field>
          <Field label="New password"><Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          {error && <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{error}</div>}
          <Button type="submit" block loading={busy} icon={<KeyRound className="h-4 w-4" />}>Change password</Button>
        </form>
      )}
      <button type="button" onClick={() => onDone(identifier.includes('@') ? identifier.trim() : email)} className="mt-4 text-[13.5px] font-semibold text-ink-600 hover:text-ink-900">Back to sign in</button>
    </>
  )
}

// ── Dashboard ─────────────────────────────────────────────────────────────

export function DashboardPage() {
  const summary = useQuery({ queryKey: ['admin-summary'], queryFn: () => get<Summary>('/api/admin/summary'), refetchInterval: 60_000 })
  const mpesa = useQuery({ queryKey: ['mpesa'], queryFn: () => get<MpesaStatus>('/api/admin/platform/mpesa') })
  const recent = useQuery({ queryKey: ['admin-payments', 6], queryFn: () => get<AdminPayment[]>('/api/admin/payments/recent', { limit: 6 }) })
  if (summary.isLoading) return <Loading />
  if (!summary.data) {
    if ((summary.error as { response?: { data?: { code?: string } } } | null)?.response?.data?.code === 'PASSWORD_CHANGE_REQUIRED') return <Navigate to="/account" replace />
    return <ErrorBox message={errorMessage(summary.error, 'Could not load the dashboard.')} onRetry={() => summary.refetch()} />
  }
  const s = summary.data
  const m = mpesa.data
  return (
    <div className="space-y-5">
      <PageHeader title="Dashboard" subtitle={`${MONTHS[s.period.month - 1]} ${s.period.year}`} />

      {m && !m.live ? (
        <Link to="/mpesa" className="flex flex-col gap-3 rounded-2xl bg-ink-900 p-5 text-white shadow-pop sm:flex-row sm:items-center sm:justify-between">
          <div className="flex gap-3"><Smartphone className="mt-0.5 h-6 w-6 text-gold-400" /><div><div className="text-[16px] font-bold">Live payments are off</div><div className="text-[13.5px] text-ink-400">Enter the paybill shortcode to start receiving tenant payments.</div></div></div>
          <Button variant="gold">Set up payments <ArrowRight className="h-4 w-4" /></Button>
        </Link>
      ) : m && (
        <div className="flex items-center gap-3 rounded-2xl border border-ok-600/20 bg-ok-50 px-4 py-3 text-[14px] text-ok-700">
          <CheckCircle2 className="h-5 w-5" /><span>Live on paybill <b className="num">{m.shortcode}</b>{m.environment === 'sandbox' ? ' (sandbox)' : ''}. {m.payoutsReady ? 'Payouts to agents are on.' : 'Payouts to agents need the initiator details.'}</span>
        </div>
      )}

      {paybillSilent(m) && <PaybillSilent />}
      <SmsDown />

      {(s.payouts.attention > 0 || s.payouts.unmatched > 0) && (
        <div className="grid gap-3 sm:grid-cols-2">
          {s.payouts.attention > 0 && <Link to="/payouts" className="flex items-center justify-between rounded-2xl border border-warn-600/25 bg-warn-50 p-4 text-[14px] text-warn-700"><span><b>{s.payouts.attention}</b> payout{s.payouts.attention > 1 ? 's' : ''} need attention</span><ArrowRight className="h-4 w-4" /></Link>}
          {s.payouts.unmatched > 0 && <Link to="/unmatched" className="flex items-center justify-between rounded-2xl border border-bad-600/20 bg-bad-50 p-4 text-[14px] text-bad-700"><span><b>{s.payouts.unmatched}</b> unmatched payment{s.payouts.unmatched > 1 ? 's' : ''}</span><ArrowRight className="h-4 w-4" /></Link>}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Platform fees this month" value={kes(s.financials.monthly_commission)} tone="gold" hint={`All time ${kes(s.financials.all_time_commission)}`} />
        <Stat label="Rent collected" value={kes(s.financials.monthly_gross)} hint={plural(s.financials.transaction_count, 'payment', 'payments')} />
        <Stat label="Paid out to agents" value={kes(s.financials.paid_out)} tone="ok" hint={s.payouts.in_flight ? `${s.payouts.in_flight} in progress` : undefined} />
        <Stat label="Agents" value={s.agents.active} hint={`${plural(s.properties.total, 'property', 'properties')} · ${plural(s.tenants.total, 'tenant', 'tenants')}`} />
      </div>

      <Card title="Latest payments" pad={false} action={<Link to="/payments" className="text-[13px] font-semibold">View all</Link>}>
        {!recent.data?.length ? <Empty title="No payments yet" /> : (
          <ul className="divide-y divide-ink-100">
            {recent.data.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                <div className="min-w-0"><div className="truncate font-semibold">{p.agent?.business_name}</div><div className="truncate text-[12.5px] text-ink-500">{p.property?.name} · {p.unit?.unit_number} · {dateTime(p.created_at)}</div></div>
                <div className="shrink-0 text-right"><div className="num font-bold">{kes(p.gross_amount)}</div><div className="num text-[12px] text-gold-700">fee {kes(p.platform_fee)}</div></div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}

// ── M-Pesa setup ──────────────────────────────────────────────────────────

export function MpesaPage() {
  const qc = useQueryClient()
  const role = useAuth((s) => s.user?.role)
  const q = useQuery({ queryKey: ['mpesa'], queryFn: () => get<MpesaStatus>('/api/admin/platform/mpesa') })
  const [f, setF] = useState({ shortcode: '', environment: 'production', consumerKey: '', consumerSecret: '', passkey: '', initiatorName: '', securityCredential: '' })
  const [advanced, setAdvanced] = useState(false)
  const [off, setOff] = useState(false)
  const balance = useMutation({
    mutationFn: () => post('/api/admin/platform/mpesa/balance'),
    onSuccess: () => { toast.success('Asked Safaricom — the answer takes a few seconds'); setTimeout(() => qc.invalidateQueries({ queryKey: ['mpesa'] }), 4000); setTimeout(() => qc.invalidateQueries({ queryKey: ['mpesa'] }), 10000) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  useEffect(() => {
    if (q.data) setF((s) => ({ ...s, shortcode: q.data.shortcode || s.shortcode, environment: q.data.environment, consumerKey: q.data.consumerKey || s.consumerKey, initiatorName: q.data.initiatorName || s.initiatorName }))
  }, [q.data])
  const save = useMutation({
    mutationFn: () => api.put('/api/admin/platform/mpesa', f),
    onSuccess: (r: { data?: { data?: { lastCheck?: { warning?: boolean } } } }) => { if (r?.data?.data?.lastCheck?.warning) toast('Keys saved — read the note on this page to finish', { icon: '⚠️' }); else toast.success('Payments are live'); setF((s) => ({ ...s, consumerSecret: '', passkey: '', securityCredential: '' })); qc.invalidateQueries({ queryKey: ['mpesa'] }); qc.invalidateQueries({ queryKey: ['admin-summary'] }) },
    onError: (e) => { toast.error(errorMessage(e)); qc.invalidateQueries({ queryKey: ['mpesa'] }) },
  })
  const disable = useMutation({
    mutationFn: () => post('/api/admin/platform/mpesa/disable'),
    onSuccess: () => { toast.success('Live payments switched off'); setOff(false); qc.invalidateQueries({ queryKey: ['mpesa'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  if (q.isLoading) return <Loading />
  const m = q.data
  const canEdit = role === 'super_admin'
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }))
  const secretHint = (has?: boolean) => (has ? 'Saved — leave blank to keep it' : undefined)

  return (
    <div>
      <PageHeader title="M-Pesa payments" subtitle="One paybill for the whole platform. Tenants pay to it; each payment is matched to its unit, the 0.5% fee kept and the rest sent to the agent's bank." />
      <GatewayCard m={m} canEdit={canEdit} />
      {m?.mode === 'gateway' && <p className="mb-4 rounded-xl bg-ink-100 px-3.5 py-2.5 text-[13px] text-ink-700">While FPESA Markets is connected, the paybill keys below are not used.</p>}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <Card title="Paybill">
          {!canEdit && <p className="mb-4 rounded-xl bg-ink-100 px-3.5 py-2.5 text-[13.5px] text-ink-700">Only a super admin can change payment settings.</p>}
          <div className="space-y-4">
            <Field label="Paybill shortcode" hint="The business number tenants pay to">
              <Input inputMode="numeric" className="num h-14 text-[22px] font-bold tracking-wider" value={f.shortcode} onChange={(e) => set('shortcode')(e.target.value.replace(/\D/g, '').slice(0, 7))} disabled={!canEdit} autoFocus />
            </Field>
            <div className="rounded-xl border border-ink-200 p-4">
              <div className="mb-1 flex items-center gap-2 text-[14px] font-semibold"><KeyRound className="h-4 w-4 text-gold-600" />Daraja API keys for this paybill</div>
              <p className="mb-4 text-[12.5px] text-ink-500">Safaricom issues these on the Daraja portal (Go-Live app for the paybill). They are stored encrypted and never shown again.</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Consumer key"><Input value={f.consumerKey} onChange={(e) => set('consumerKey')(e.target.value.trim())} disabled={!canEdit} autoComplete="off" /></Field>
                <Field label="Consumer secret" hint={secretHint(m?.has.consumerSecret)}><Input type="password" value={f.consumerSecret} onChange={(e) => set('consumerSecret')(e.target.value.trim())} disabled={!canEdit} autoComplete="new-password" /></Field>
              </div>
            </div>
            <button type="button" onClick={() => setAdvanced((a) => !a)} className="flex items-center gap-1.5 text-[13.5px] font-semibold text-ink-700">
              <ChevronDown className={cls('h-4 w-4 transition', !advanced && '-rotate-90')} />Payment prompts & payouts to agents
            </button>
            {advanced && (
              <div className="space-y-4 rounded-xl border border-ink-200 p-4">
                <Field label="Lipa na M-Pesa passkey" hint={secretHint(m?.has.passkey) ?? 'Lets agents send a payment prompt to a tenant’s phone'}><Input type="password" value={f.passkey} onChange={(e) => set('passkey')(e.target.value.trim())} disabled={!canEdit} autoComplete="new-password" /></Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Initiator name" hint="API operator username on the M-Pesa org portal"><Input value={f.initiatorName} onChange={(e) => set('initiatorName')(e.target.value.trim())} disabled={!canEdit} autoComplete="off" /></Field>
                  <Field label="Security credential" hint={secretHint(m?.has.securityCredential) ?? 'Encrypted initiator password from Daraja'}><Input type="password" value={f.securityCredential} onChange={(e) => set('securityCredential')(e.target.value.trim())} disabled={!canEdit} autoComplete="new-password" /></Field>
                </div>
                <Field label="Environment">
                  <Select value={f.environment} onChange={(e) => set('environment')(e.target.value)} disabled={!canEdit}><option value="production">Live (production)</option><option value="sandbox">Sandbox (testing)</option></Select>
                </Field>
              </div>
            )}
            {canEdit && (
              <div className="flex flex-col-reverse gap-2 border-t border-ink-100 pt-4 sm:flex-row sm:justify-end">
                {m?.live && <Button variant="secondary" icon={<Power className="h-4 w-4" />} onClick={() => setOff(true)}>Switch off</Button>}
                <Button loading={save.isPending} disabled={!/^\d{5,7}$/.test(f.shortcode)} onClick={() => save.mutate()}>{m?.live ? 'Save changes' : 'Save & go live'}</Button>
              </div>
            )}
          </div>
        </Card>

        <div className="space-y-5">
          <Card title="Status">
            {m?.live ? (
              <div className="flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-full bg-ok-50"><CheckCircle2 className="h-5 w-5 text-ok-600" /></span><div><div className="font-bold">Live</div><div className="text-[13px] text-ink-500">Paybill {m.shortcode}{m.registeredAt ? ` · since ${date(m.registeredAt)}` : ''}</div></div></div>
            ) : (
              <div className="flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-full bg-ink-100"><Power className="h-5 w-5 text-ink-500" /></span><div><div className="font-bold">Not live</div><div className="text-[13px] text-ink-500">{m?.source === 'env' ? 'Using the built-in test settings' : 'Enter the paybill details to go live'}</div></div></div>
            )}
            {m?.lastCheck && (
              <div className={cls('mt-4 rounded-xl px-3.5 py-2.5 text-[13px]', m.lastCheck.ok ? (m.lastCheck.warning ? 'bg-warn-50 text-warn-700' : 'bg-ok-50 text-ok-700') : 'bg-bad-50 text-bad-700')}>{m.lastCheck.message}<div className="text-[11.5px] opacity-75">{dateTime(m.lastCheck.at)}</div></div>
            )}
            <ul className="mt-4 space-y-2 text-[13.5px]">
              <li className="flex items-center justify-between"><span className="text-ink-600">Receive payments</span>{m?.live ? <Badge status="paid">On</Badge> : <Badge status="vacant">Off</Badge>}</li>
              <li className="flex items-center justify-between"><span className="text-ink-600">Payment prompts</span>{(m?.mode === 'gateway' ? m.gateway?.status?.prompts : m?.has.passkey) ? <Badge status="paid">On</Badge> : <Badge status="vacant">Needs passkey</Badge>}</li>
              <li className="flex items-center justify-between"><span className="text-ink-600">Payouts to agents</span>{m?.balance?.status === 'failed' && /initiator/i.test(m.balance.message ?? '') ? <Badge status="failed">Login refused</Badge> : m?.payoutsReady ? <Badge status="paid">On</Badge> : <Badge status="vacant">Needs initiator</Badge>}</li>
            </ul>
            {m?.live && m.payoutsReady && (
              <div className="mt-4 rounded-xl bg-ink-50 p-3.5 text-[13px]">
                <div className="mb-1.5 flex items-center justify-between gap-2"><span className="font-semibold text-ink-800">Paybill balance</span><Button size="sm" variant="secondary" loading={balance.isPending} onClick={() => balance.mutate()}>Check</Button></div>
                {!m.balance ? <div className="text-ink-500">Not checked yet.</div>
                  : m.balance.status === 'asked' ? <div className="text-ink-500">Waiting for Safaricom… ({dateTime(m.balance.at)})</div>
                  : m.balance.status === 'failed' ? <div className="text-bad-700">{m.balance.message}</div>
                  : (
                    <ul className="space-y-1">
                      {m.balance.accounts?.map((a) => <li key={a.name} className="flex justify-between"><span className="text-ink-600">{a.name}</span><span className="num font-semibold">{kes(a.available)}</span></li>)}
                      <li className="text-[11.5px] text-ink-500">{dateTime(m.balance.at)} · this answer also confirms the payout login works</li>
                    </ul>
                  )}
              </div>
            )}
          </Card>
          <Card title="How it works">
            <ol className="list-decimal space-y-2 pl-5 text-[13.5px] text-ink-700">
              <li>Saving checks the keys with Safaricom and registers this system to be told of every payment to the paybill.</li>
              <li>Tenants pay with account = the property's pay code + unit, e.g. <span className="font-mono">KA27A20</span> for unit A20. The tenant is marked paid at once. A pay code with a unit that does not exist is turned away before the tenant pays.</li>
              <li>Payments with any other account belong to another business on the same paybill. They are kept apart on <Link to="/other-payments" className="font-semibold underline">Other businesses</Link> and can be passed on to that system.</li>
              <li>The rest, after 0.5%, is sent to the agent's bank as soon as the payment arrives. Your 0.5% is sent to your own bank once a day (set it on <Link to="/money" className="font-semibold underline">Money</Link>).</li>
              <li>If Safaricom's message about a payment is ever lost, upload the paybill statement on <Link to="/statement" className="font-semibold underline">Statement check</Link> and the missing payments are added to the right units.</li>
            </ol>
            {m?.confirmationUrl && (
              <div className="mt-4">
                <div className="mb-1 text-[12px] text-ink-500">Confirmation URL registered with Safaricom</div>
                <div className="flex items-center gap-2 rounded-lg bg-ink-50 px-2.5 py-2"><code className="min-w-0 flex-1 truncate text-[11.5px]">{m.confirmationUrl.replace(/\/hooks\/pay\/[^/]+/, '/hooks/pay/••••')}</code>
                  <button className="text-ink-500 hover:text-ink-900" onClick={() => { navigator.clipboard?.writeText(m.confirmationUrl); toast.success('Copied') }} aria-label="Copy"><Copy className="h-4 w-4" /></button></div>
              </div>
            )}
          </Card>
        </div>
      </div>
      <Confirm open={off} onClose={() => setOff(false)} onConfirm={() => disable.mutate()} loading={disable.isPending} danger confirmLabel="Switch off"
        title="Switch off live payments?" text="Payments that still arrive at the paybill are recorded, but payouts and payment prompts stop until you save the settings again." />
    </div>
  )
}

// ── Payouts ───────────────────────────────────────────────────────────────

export function PayoutsPage() {
  const qc = useQueryClient()
  const [status, setStatus] = useState<'attention' | 'sent' | 'failed' | 'held' | 'unconfirmed'>('attention')
  const [check, setCheck] = useState<AdminPayment | null>(null)
  const [receipt, setReceipt] = useState('')
  const done = () => { setCheck(null); qc.invalidateQueries({ queryKey: ['payouts'] }); qc.invalidateQueries({ queryKey: ['admin-summary'] }); qc.invalidateQueries({ queryKey: ['money'] }) }
  const markSent = useMutation({
    mutationFn: () => post(`/api/admin/platform/payouts/${check!.id}/mark-sent`, { receipt }),
    onSuccess: () => { toast.success('Marked as paid out'); done() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const resend = useMutation({
    mutationFn: () => post(`/api/admin/platform/payouts/${check!.id}/resend`),
    onSuccess: () => { toast.success('Sent to Safaricom again'); done() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const q = useQuery({ queryKey: ['payouts', status], queryFn: () => get<AdminPayment[]>('/api/admin/platform/payouts', { status }), refetchInterval: 30_000 })
  const retry = useMutation({
    mutationFn: (id: string) => post(`/api/admin/platform/payouts/${id}/retry`),
    onSuccess: () => { toast.success('Payout sent to Safaricom'); qc.invalidateQueries({ queryKey: ['payouts'] }); qc.invalidateQueries({ queryKey: ['admin-summary'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  return (
    <div>
      <PageHeader title="Payouts to agents" subtitle="Each paybill payment, less the 0.5%, is sent to the agent's bank as soon as it arrives. Held ones go out the moment the agent adds a bank account; failed ones retry on their own, waiting longer each time." />
      <div className="mb-4"><Tabs value={status} onChange={setStatus} items={[{ value: 'attention', label: 'In progress & issues' }, { value: 'held', label: 'On hold' }, { value: 'failed', label: 'Failed' }, { value: 'unconfirmed', label: 'No answer' }, { value: 'sent', label: 'Sent' }]} /></div>
      {q.isLoading ? <Loading /> : !q.data?.length ? <div className="card"><Empty icon={<CheckCircle2 className="h-5 w-5" />} title="Nothing here" text={status === 'attention' ? 'Every payout has gone through.' : undefined} /></div> : (
        <div className="card divide-y divide-ink-100 p-0">
          {q.data.map((p) => (
            <div key={p.id} className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <div className="min-w-0">
                <div className="flex items-center gap-2"><span className="font-semibold">{p.agent?.business_name}</span><Badge status={p.payout_status} /></div>
                <div className="text-[12.5px] text-ink-500">{p.property?.name} · {p.unit?.unit_number} · {dateTime(p.created_at)} · {p.mpesa_receipt}</div>
                <div className="text-[12.5px] text-ink-500">To {p.agent?.payout_bank ?? 'no bank set'} {p.agent?.payout_account ?? ''}{p.payout_receipt ? ` · ${p.payout_receipt}` : ''}{p.payout_charge ? ` · Safaricom charge ${kes(p.payout_charge)}` : ''}</div>
                {p.payout_error && <div className="text-[12.5px] text-bad-700">{p.payout_error}</div>}
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <div className="text-right"><div className="num font-bold">{kes(p.agent_amount)}</div><div className="num text-[12px] text-ink-500">of {kes(p.gross_amount)}</div></div>
                {['unconfirmed', 'processing'].includes(p.payout_status) && <Button size="sm" variant="secondary" onClick={() => { setCheck(p); setReceipt('') }}>Check</Button>}
                {['failed', 'held', 'pending'].includes(p.payout_status) && <Button size="sm" variant="secondary" icon={<RotateCcw className="h-3.5 w-3.5" />} loading={retry.isPending && retry.variables === p.id} onClick={() => retry.mutate(p.id)}>Retry</Button>}
              </div>
            </div>
          ))}
        </div>
      )}
      <Modal open={!!check} onClose={() => setCheck(null)} title="Did this payout reach the bank?" subtitle={check ? `${kes(check.agent_amount)} to ${check.agent?.business_name ?? 'the agent'}` : ''}
        footer={<><Button variant="secondary" loading={resend.isPending} onClick={() => resend.mutate()}>It did not — send again</Button><Button loading={markSent.isPending} onClick={() => markSent.mutate()}>It went through</Button></>}>
        <p className="mb-4 text-[13.5px] text-ink-600">Safaricom took the request but never said how it ended. To be safe FPESA does not send it twice on its own. Find it on the paybill's M-Pesa statement (or run the Statement check), or ask the agent, then choose.</p>
        <Field label="M-Pesa receipt" optional><Input className="font-mono uppercase" value={receipt} onChange={(e) => setReceipt(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20))} /></Field>
      </Modal>
    </div>
  )
}

// ── Unmatched ─────────────────────────────────────────────────────────────

export function UnmatchedPage() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['admin-unmatched'], queryFn: () => get<Unmatched[]>('/api/admin/platform/unmatched') })
  const [assign, setAssign] = useState<Unmatched | null>(null)
  const [account, setAccount] = useState('')
  const go = useMutation({
    mutationFn: () => post(`/api/admin/platform/unmatched/${assign!.id}/assign`, { account }),
    onSuccess: () => { toast.success('Payment assigned'); setAssign(null); qc.invalidateQueries({ queryKey: ['admin-unmatched'] }); qc.invalidateQueries({ queryKey: ['admin-summary'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  return (
    <div>
      <PageHeader title="Unmatched payments" subtitle="Paid to the paybill with an account number that doesn't match a unit. Agents see the ones for their properties too." />
      {q.isLoading ? <Loading /> : !q.data?.length ? <div className="card"><Empty icon={<CheckCircle2 className="h-5 w-5" />} title="All payments matched" /></div> : (
        <div className="space-y-3">
          {q.data.map((s) => (
            <div key={s.id} className="card flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="num text-[17px] font-bold">{kes(s.amount)}</div>
                <div className="text-[13px] text-ink-600">{s.payer_name ?? 'Unknown'}{s.msisdn ? ` · ${s.msisdn}` : ''} · typed <b className="font-mono">{s.bill_ref || '(blank)'}</b></div>
                <div className="text-[12px] text-ink-500">{s.trans_id} · {dateTime(s.trans_time ?? s.created_at)}</div>
                {!!s.suggestions?.length && <div className="mt-1 text-[12.5px] text-ink-700">Probably {s.suggestions.slice(0, 3).map((x) => x.account).join(' or ')} ({s.suggestions[0].property})</div>}
              </div>
              <Button onClick={() => { setAssign(s); setAccount(s.suggestions?.length === 1 ? s.suggestions[0].account : '') }}>Assign</Button>
            </div>
          ))}
        </div>
      )}
      <Modal open={!!assign} onClose={() => setAssign(null)} title="Assign to a unit" subtitle={assign ? `${kes(assign.amount)} · typed ${assign.bill_ref || '(blank)'}` : ''}
        footer={<><Button variant="secondary" onClick={() => setAssign(null)}>Cancel</Button><Button disabled={account.length < 5} loading={go.isPending} onClick={() => go.mutate()}>Assign</Button></>}>
        <Field label="Correct account number" hint="Property code followed by the unit, e.g. SU42A1">
          <Input className="font-mono uppercase" value={account} onChange={(e) => setAccount(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20))} autoFocus />
        </Field>
        {!!assign?.suggestions?.length && (
          <div className="mt-3">
            <div className="mb-1.5 text-[12.5px] text-ink-500">Did they mean</div>
            <div className="flex flex-wrap gap-2">
              {assign.suggestions.map((x) => (
                <button key={x.account} type="button" onClick={() => setAccount(x.account)}
                  className={cls('rounded-lg border px-3 py-1.5 font-mono text-[13px] font-semibold', account === x.account ? 'border-ink-900 bg-ink-900 text-white' : 'border-ink-200 bg-white text-ink-800 hover:border-ink-400')}>
                  {x.account} <span className="font-sans font-normal opacity-70">· {x.unit}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}

// ── Agents ────────────────────────────────────────────────────────────────

export function AgentsPage() {
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => { const t = setTimeout(() => setQ(search), 300); return () => clearTimeout(t) }, [search])
  const list = useQuery({ queryKey: ['agents', q], queryFn: () => get<AgentRow[]>('/api/admin/agents', { search: q || undefined }) })
  const [open, setOpen] = useState<string | null>(null)
  return (
    <div>
      <PageHeader title="Agents" subtitle={list.data ? `${list.data.length} agents` : ' '} />
      <div className="mb-4 sm:w-96"><SearchInput value={search} onChange={setSearch} placeholder="Search name, email, phone or business" /></div>
      {list.isLoading ? <Loading /> : !list.data?.length ? <div className="card"><Empty icon={<Users className="h-5 w-5" />} title="No agents" /></div> : (
        <>
          <div className="card hidden p-0 md:block">
            <table className="w-full text-[14px]">
              <thead className="border-b border-ink-200 bg-ink-50/70"><tr><th className="th">Agent</th><th className="th">Joined</th><th className="th text-right">Properties</th><th className="th text-right">Collected (month)</th><th className="th text-right">Fees</th><th className="th">Status</th></tr></thead>
              <tbody className="divide-y divide-ink-100">
                {list.data.map((a) => (
                  <tr key={a.agentId} onClick={() => setOpen(a.agentId)} className="cursor-pointer hover:bg-ink-50/60">
                    <td className="td"><div className="font-semibold">{a.businessName}</div><div className="text-[12.5px] text-ink-500">{a.fullName} · {a.email}</div></td>
                    <td className="td whitespace-nowrap text-ink-600">{date(a.joinedAt)}</td>
                    <td className="td num text-right">{a.stats.properties}</td>
                    <td className="td num text-right">{kes(a.stats.monthly_gross)}</td>
                    <td className="td num text-right text-gold-700">{kes(a.stats.monthly_commission)}</td>
                    <td className="td"><div className="flex gap-1.5">{a.isActive ? <Badge status="active" /> : <Badge status="failed">Suspended</Badge>}{!a.payoutReady && <Badge status="held">No bank</Badge>}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-2.5 md:hidden">
            {list.data.map((a) => (
              <li key={a.agentId}><button onClick={() => setOpen(a.agentId)} className="card w-full p-4 text-left">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0"><div className="truncate font-bold">{a.businessName}</div><div className="truncate text-[13px] text-ink-500">{a.fullName}</div></div>
                  {a.isActive ? <Badge status="active" /> : <Badge status="failed">Suspended</Badge>}
                </div>
                <div className="mt-2 flex justify-between text-[12.5px] text-ink-600"><span>{plural(a.stats.properties, 'property', 'properties')}</span><span className="num">{kes(a.stats.monthly_gross)} this month</span></div>
              </button></li>
            ))}
          </ul>
        </>
      )}
      <AgentDrawer agentId={open} onClose={() => setOpen(null)} />
    </div>
  )
}

function AgentDrawer({ agentId, onClose }: { agentId: string | null; onClose: () => void }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['agent', agentId], queryFn: () => get<AgentDetail>(`/api/admin/agents/${agentId}`), enabled: !!agentId })
  const [action, setAction] = useState<'suspend' | 'reset' | 'delete' | null>(null)
  const [text, setText] = useState('')
  const refresh = () => { qc.invalidateQueries({ queryKey: ['agents'] }); qc.invalidateQueries({ queryKey: ['agent', agentId] }) }
  const run = useMutation({
    mutationFn: async () => {
      if (action === 'suspend') return api.patch(`/api/admin/agents/${agentId}/deactivate`, { reason: text })
      if (action === 'reset') return api.post(`/api/admin/agents/${agentId}/reset-password`, { newPassword: text })
      if (action === 'delete') return api.delete(`/api/admin/agents/${agentId}`)
    },
    onSuccess: () => {
      toast.success(action === 'suspend' ? 'Agent suspended' : action === 'reset' ? 'Password reset' : 'Agent deleted')
      const wasDelete = action === 'delete'
      setAction(null); setText(''); refresh()
      if (wasDelete) onClose()
    },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const reactivate = useMutation({
    mutationFn: () => api.patch(`/api/admin/agents/${agentId}/reactivate`),
    onSuccess: () => { toast.success('Agent reactivated'); refresh() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const d = q.data
  return (
    <>
      <Modal open={!!agentId && !action} onClose={onClose} size="lg" title={d?.agent.businessName ?? 'Agent'} subtitle={d ? `${d.agent.fullName} · joined ${date(d.agent.joinedAt)}` : undefined}>
        {!d ? <Loading /> : (
          <div className="space-y-4">
            {!d.agent.isActive && <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">Suspended{d.agent.deactivationReason ? `: ${d.agent.deactivationReason}` : ''}</div>}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[['Properties', d.stats.totalProperties], ['Units', `${d.stats.occupiedUnits}/${d.stats.totalUnits}`], ['Payments', d.stats.totalTransactions], ['Fees earned', kes(d.stats.allTimeCommission)]].map(([l, v]) => (
                <div key={String(l)} className="rounded-xl bg-ink-50 p-3"><div className="text-[12px] text-ink-500">{l}</div><div className="num font-bold">{v}</div></div>
              ))}
            </div>
            <dl className="grid gap-x-6 gap-y-2.5 text-[13.5px] sm:grid-cols-2">
              {[['Email', d.agent.email], ['Phone', prettyPhone(d.agent.phone)], ['Office', d.agent.officeLocation], ['National ID', d.agent.idNumber], ['KRA PIN', d.agent.kraPin], ['Last sign-in', d.agent.lastLoginAt ? dateTime(d.agent.lastLoginAt) : '—'],
                ['Payout to', d.agent.payout.paybill === 'MPESA' ? 'M-Pesa number' : d.agent.payout.bank ? `${d.agent.payout.bank.toUpperCase()} · paybill ${d.agent.payout.paybill}` : 'Not set'], ['Account', d.agent.payout.account ? `${d.agent.payout.account} · ${d.agent.payout.accountName ?? ''}` : '—'],
              ].map(([k, v]) => <div key={k}><dt className="text-[12px] text-ink-500">{k}</dt><dd className="break-words font-medium">{v || '—'}</dd></div>)}
            </dl>
            <div className="flex flex-wrap gap-2 border-t border-ink-100 pt-4">
              {d.agent.isActive
                ? <Button variant="secondary" icon={<UserX className="h-4 w-4" />} onClick={() => { setAction('suspend'); setText('') }}>Suspend</Button>
                : <Button variant="secondary" loading={reactivate.isPending} icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => reactivate.mutate()}>Reactivate</Button>}
              <Button variant="secondary" icon={<KeyRound className="h-4 w-4" />} onClick={() => { setAction('reset'); setText('') }}>Reset password</Button>
              <Button variant="ghost" className="text-bad-700" icon={<Trash2 className="h-4 w-4" />} onClick={() => { setAction('delete'); setText('') }}>Delete</Button>
            </div>
          </div>
        )}
      </Modal>
      <Modal open={!!action} onClose={() => setAction(null)} title={action === 'suspend' ? 'Suspend agent' : action === 'reset' ? 'Reset password' : 'Delete agent'}
        footer={<><Button variant="secondary" onClick={() => setAction(null)}>Cancel</Button>
          <Button variant={action === 'reset' ? 'primary' : 'danger'} loading={run.isPending}
            disabled={action === 'suspend' ? text.trim().length < 3 : action === 'reset' ? text.length < 8 : text !== 'DELETE'} onClick={() => run.mutate()}>
            {action === 'suspend' ? 'Suspend' : action === 'reset' ? 'Set password' : 'Delete permanently'}</Button></>}>
        {action === 'suspend' && <Field label="Reason" hint="The agent can't sign in until reactivated."><Input value={text} onChange={(e) => setText(e.target.value)} autoFocus /></Field>}
        {action === 'reset' && <Field label="New password" hint="At least 8 characters. Share it with the agent securely."><Input type="text" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} autoFocus /></Field>}
        {action === 'delete' && <div className="space-y-3"><p className="text-[14px] text-ink-700">This permanently removes the agent and their properties, tenants and records. It can't be undone. Type <b>DELETE</b> to confirm.</p><Input value={text} onChange={(e) => setText(e.target.value)} autoFocus /></div>}
      </Modal>
    </>
  )
}

// ── All payments ──────────────────────────────────────────────────────────

export function PaymentsPage() {
  const q = useQuery({ queryKey: ['admin-payments', 200], queryFn: () => get<AdminPayment[]>('/api/admin/payments/recent', { limit: 200 }), refetchInterval: 30_000 })
  return (
    <div>
      <PageHeader title="All payments" subtitle="The latest 200 payments across every agent." />
      {q.isLoading ? <Loading /> : !q.data?.length ? <div className="card"><Empty title="No payments yet" /></div> : (
        <div className="card overflow-x-auto p-0">
          <table className="w-full min-w-[760px] text-[13.5px]">
            <thead className="border-b border-ink-200 bg-ink-50/70"><tr><th className="th">Date</th><th className="th">Agent</th><th className="th">Unit</th><th className="th">Method</th><th className="th text-right">Amount</th><th className="th text-right">Fee</th><th className="th">Payout</th></tr></thead>
            <tbody className="divide-y divide-ink-100">
              {q.data.map((p) => (
                <tr key={p.id}>
                  <td className="td whitespace-nowrap text-ink-600">{dateTime(p.created_at)}</td>
                  <td className="td font-semibold">{p.agent?.business_name}</td>
                  <td className="td">{p.property?.name} · {p.unit?.unit_number}<div className="text-[12px] text-ink-500">{p.tenant?.full_name}</div></td>
                  <td className="td">{METHOD[p.payment_method] ?? p.payment_method}<div className="font-mono text-[11.5px] text-ink-500">{p.mpesa_receipt}</div></td>
                  <td className="td num text-right font-semibold">{kes(p.gross_amount)}</td>
                  <td className="td num text-right text-gold-700">{kes(p.platform_fee)}</td>
                  <td className="td"><Badge status={p.payout_status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// ── Admins (super admin) ──────────────────────────────────────────────────

export function AdminsPage() {
  const role = useAuth((s) => s.user?.role)
  const [f, setF] = useState({ full_name: '', email: '', phone: '', password: '', super_admin: false })
  const [err, setErr] = useState<string | null>(null)
  const create = useMutation({
    mutationFn: () => post('/api/admin/register-admin', { full_name: f.full_name.trim(), email: f.email.trim(), phone: f.phone ? `+254${f.phone}` : undefined, password: f.password, super_admin: f.super_admin, temporary: true }),
    onSuccess: () => { toast.success('Admin created — they choose their own password at first sign-in'); setF({ full_name: '', email: '', phone: '', password: '', super_admin: false }) },
    onError: (e) => setErr(errorMessage(e)),
  })
  if (role !== 'super_admin') return <Navigate to="/" replace />
  const submit = () => {
    setErr(null)
    if (f.full_name.trim().length < 3) return setErr('Enter the full name')
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) return setErr('Enter a valid email')
    if (f.phone && phoneError(f.phone)) return setErr(phoneError(f.phone))
    if (f.password.length < 10) return setErr('The temporary password must be at least 10 characters')
    create.mutate()
  }
  return (
    <div>
      <PageHeader title="Admins" subtitle="Add someone to help run the platform. Admins can view everything; only super admins change payment settings." />
      <Card title={<span className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-gold-600" />New admin</span>} className="max-w-xl">
        <div className="space-y-4">
          <Field label="Full name"><Input value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
          <Field label="Email"><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Phone" optional><PhoneInput value={f.phone} onChange={(v) => setF({ ...f, phone: v })} /></Field>
          <Field label="Temporary password" hint="At least 10 characters. They must change it when they first sign in."><Input type="text" autoComplete="off" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
          <Check checked={f.super_admin} onChange={(v) => setF({ ...f, super_admin: v })} label="Super admin — can change paybill, email and SMS settings and add admins" />
          {err && <div className="flex gap-2 rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{err}</div>}
          <div className="flex justify-end"><Button loading={create.isPending} onClick={submit}>Create admin</Button></div>
        </div>
      </Card>
    </div>
  )
}
