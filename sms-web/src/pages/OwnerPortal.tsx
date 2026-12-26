import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, Navigate, NavLink, Route, Routes, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowUpRight, Building2, ChevronRight, FileText, Home, KeyRound, Lock, LogOut, Mail, Phone, UserRound, Wallet } from 'lucide-react'
import toast from 'react-hot-toast'
import { Mark } from '../components/Brand'
import { Badge, Button, Empty, ErrorBox, Field, Input, Loading, Modal, MonthPicker, PhoneInput, phoneError, SearchInput, Tabs } from '../components/ui'
import { errorMessage } from '../lib/api'
import { cls, date, dateTime, kes, monthLabel, plural, prettyPhone, thisMonth } from '../lib/format'
import { ownerGet, ownerPost, useOwner, type Live, type OwnerBuilding, type OwnerPayment, type OwnerSession, type Summary } from '../lib/owner'
import { AuthShell, PasswordInput } from './AuthPages'
import { Count } from './landing/parts'

const METHOD: Record<string, string> = { paybill: 'Paybill', mpesa_stk: 'M-Pesa', kopokopo: 'M-Pesa', cash: 'Cash', bank: 'Bank' }
const K = 'owner-portal'
/** How often an open screen asks for news. The answer is tiny when nothing changed. */
const EVERY = 5_000

// ── Getting in ──────────────────────────────────────────────────────────────

const Problem = ({ text }: { text: string | null }) => text ? <div role="alert" className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{text}</div> : null
const underline = 'font-semibold text-ink-900 underline decoration-gold-400 decoration-2 underline-offset-4'

function OwnerLogin() {
  const { token, enter } = useOwner()
  const nav = useNavigate()
  const [phone, setPhone] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [forgot, setForgot] = useState<'no' | 'ask' | 'sent'>('no')
  if (token) return <Navigate to="/owner" replace />

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    const bad = phoneError(phone) ?? (forgot === 'no' && !password ? 'Enter your password' : null)
    if (bad) { setError(bad); return }
    setBusy(true)
    try {
      if (forgot === 'ask') { await ownerPost('/forgot', { phone: `+254${phone}` }); setForgot('sent') }
      else { enter(await ownerPost<OwnerSession>('/login', { phone: `+254${phone}`, password })); nav('/owner', { replace: true }) }
    } catch (err) { setError(errorMessage(err, 'Could not sign in')) } finally { setBusy(false) }
  }

  if (forgot === 'sent') return (
    <AuthShell>
      <h1 className="text-[22px] font-bold tracking-tight">Check your messages</h1>
      <p className="mt-2 text-[14.5px] leading-relaxed text-ink-600">If that number has a portal, a link to choose a new password is on its way to the email and phone on file. Nothing yet? Your agent can give you a link.</p>
      <Button block variant="secondary" className="mt-6" onClick={() => setForgot('no')}>Back to sign in</Button>
    </AuthShell>
  )
  return (
    <AuthShell>
      <h1 className="text-[22px] font-bold tracking-tight">{forgot === 'ask' ? 'Forgot your password?' : 'Owner sign in'}</h1>
      <p className="mt-1 text-[14px] text-ink-500">{forgot === 'ask' ? 'We will send you a link to choose a new one.' : 'See your rent as it comes in.'}</p>
      <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
        <Field label="Phone number"><PhoneInput value={phone} onChange={setPhone} autoFocus /></Field>
        {forgot === 'no' && <>
          <Field label="Password"><PasswordInput value={password} onChange={setPassword} autoComplete="current-password" /></Field>
          <div className="-mt-1 text-right"><button type="button" onClick={() => { setForgot('ask'); setError(null) }} className="text-[13.5px] font-semibold text-ink-700 hover:text-ink-900 hover:underline">Forgot password?</button></div>
        </>}
        <Problem text={error} />
        <Button type="submit" block loading={busy} icon={forgot === 'no' ? <Lock className="h-4 w-4" /> : undefined}>{forgot === 'ask' ? 'Send the link' : 'Sign in'}</Button>
        {forgot === 'ask' && <Button type="button" block variant="ghost" onClick={() => { setForgot('no'); setError(null) }}>Back to sign in</Button>}
      </form>
      <div className="mt-6 border-t border-ink-100 pt-5 text-center text-[14px] leading-relaxed text-ink-600">
        First time here? Ask your agent for your private link.
        <div className="mt-1.5">Managing property? <Link to="/login" className={underline}>Agent sign in</Link></div>
      </div>
    </AuthShell>
  )
}

function Join() {
  const { t } = useParams()
  const { enter } = useOwner()
  const nav = useNavigate()
  const info = useQuery({ queryKey: [K, 'join', t], queryFn: () => ownerPost<{ fullName: string; phone: string; agent: string | null }>('/link', { token: t }), retry: false, staleTime: Infinity })
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    if (password.length < 8) { setError('Use at least 8 characters'); return }
    setBusy(true)
    try { enter(await ownerPost<OwnerSession>('/join', { token: t, password })); nav('/owner', { replace: true }) }
    catch (err) { setError(errorMessage(err)) } finally { setBusy(false) }
  }
  if (info.isLoading) return <AuthShell><Loading /></AuthShell>
  if (!info.data) return (
    <AuthShell>
      <h1 className="text-[22px] font-bold tracking-tight">This link no longer works</h1>
      <p className="mt-2 text-[14.5px] leading-relaxed text-ink-600">{errorMessage(info.error, 'Ask your agent for a new one.')}</p>
      <Link to="/owner/login" className="mt-6 block"><Button block variant="secondary">Go to sign in</Button></Link>
    </AuthShell>
  )
  return (
    <AuthShell>
      <h1 className="text-[22px] font-bold tracking-tight">Welcome, {info.data.fullName.split(' ')[0]}.</h1>
      <p className="mt-1 text-[14px] leading-relaxed text-ink-500">{info.data.agent ?? 'Your agent'} manages your buildings here. Choose a password to open your portal.</p>
      <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
        <Field label="Your phone number" hint="You sign in with this number"><Input value={prettyPhone(info.data.phone)} readOnly autoComplete="username" /></Field>
        <Field label="Choose a password" hint="At least 8 characters"><PasswordInput value={password} onChange={setPassword} autoComplete="new-password" /></Field>
        <Problem text={error} />
        <Button type="submit" block loading={busy}>Open my portal</Button>
      </form>
    </AuthShell>
  )
}

// ── Live figures ────────────────────────────────────────────────────────────

/** Keeps a screen current: asks every few seconds and only takes what changed. */
function useLive<T extends { version: string }>(url: string, month: string) {
  const qc = useQueryClient()
  const key = [K, url, month]
  return useQuery({
    queryKey: key,
    queryFn: async () => {
      const have = qc.getQueryData<T>(key)
      const got = await ownerGet<T | { version: string; unchanged: true }>(url, { month, since: have?.version })
      return 'unchanged' in got && have ? have : got as T
    },
    refetchInterval: EVERY, refetchOnWindowFocus: 'always', staleTime: 0,
  })
}

function LiveDot({ ok }: { ok: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-full bg-white/[0.08] px-3 py-1.5 text-[12.5px] font-semibold text-white ring-1 ring-white/10" role="status">
      <span className="relative flex h-2 w-2">{ok && <span className="absolute inset-0 animate-ping rounded-full bg-gold-400 opacity-70 motion-reduce:hidden" />}<span className={cls('relative h-2 w-2 rounded-full', ok ? 'bg-gold-400' : 'bg-ink-400')} /></span>
      {ok ? 'Live' : 'Reconnecting'}
    </span>
  )
}

const Bar = ({ part, dark }: { part: number; dark?: boolean }) => (
  <div className={cls('h-2 overflow-hidden rounded-full', dark ? 'bg-white/10' : 'bg-ink-100')}><div className="h-full rounded-full bg-gold-400 transition-[width] duration-700" style={{ width: `${Math.max(0, Math.min(100, part))}%` }} /></div>
)
const pct = (a: number, b: number) => b > 0 ? Math.min(100, Math.round((a / b) * 100)) : 0

function PaymentList({ rows, fresh, place }: { rows: OwnerPayment[]; fresh?: Set<string>; place?: boolean }) {
  return (
    <ul className="divide-y divide-ink-100">
      {rows.map((p) => (
        <li key={p.id} className={cls('flex items-center justify-between gap-3 px-4 py-3.5 transition-colors duration-1000 sm:px-5', fresh?.has(p.id) && 'bg-gold-50')}>
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-ink-900 text-[12px] font-bold text-white">{p.unit.slice(0, 4)}</span>
            <div className="min-w-0">
              <div className="truncate text-[14.5px] font-semibold">{p.tenant ?? 'Tenant not named'}</div>
              <div className="text-[12.5px] text-ink-500">{place && `${p.property} · `}{METHOD[p.method] ?? p.method} · {dateTime(p.at)}</div>
            </div>
          </div>
          <div className="num shrink-0 text-[15px] font-bold">{kes(p.amount)}</div>
        </li>
      ))}
    </ul>
  )
}

function Split({ s }: { s: Pick<Summary, 'paid' | 'partial' | 'unpaid' | 'vacant'> }) {
  return <div className="flex flex-wrap gap-1.5">{([['paid', s.paid, 'paid'], ['partial', s.partial, 'part paid'], ['unpaid', s.unpaid, 'owing'], ['vacant', s.vacant, 'vacant']] as const).filter(([, n]) => n > 0).map(([k, n, l]) => <Badge key={k} status={k}>{n} {l}</Badge>)}</div>
}

function Overview() {
  const q = useLive<Live>('/live', thisMonth())
  const known = useRef<Set<string> | null>(null)
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  useEffect(() => {
    if (!q.data) return
    const ids = q.data.latest.map((p) => p.id)
    const news = known.current ? q.data.latest.filter((p) => !known.current!.has(p.id)) : []
    known.current = new Set([...(known.current ?? []), ...ids])
    if (!news.length) return
    setFresh(new Set(news.map((p) => p.id)))
    if (news.length <= 3) for (const p of news) toast.success(`${kes(p.amount)} from ${p.unit}, ${p.property}`)
    else toast.success(`${news.length} new payments`)
    const t = setTimeout(() => setFresh(new Set()), 6000)
    return () => clearTimeout(t)
  }, [q.data])
  if (q.isLoading) return <Loading />
  if (!q.data) return <ErrorBox message="Could not load your buildings." onRetry={() => q.refetch()} />
  const { totals: t, properties, latest, agent } = q.data
  const rate = pct(t.collected, t.expected)
  return (
    <div className="space-y-5">
      <section className="relative overflow-hidden rounded-3xl bg-ink-900 text-white shadow-pop" aria-label="This month">
        <div aria-hidden className="absolute -right-24 -top-28 h-80 w-80 rounded-full bg-gold-400/20 blur-3xl" />
        <div className="relative p-5 sm:p-8">
          <div className="flex items-center justify-between gap-3"><span className="text-[14px] font-medium text-ink-300">Collected in {monthLabel(thisMonth())}</span><LiveDot ok={!q.isError} /></div>
          <div className="num mt-2 text-[36px] font-bold leading-tight tracking-[-.03em] sm:text-[54px]" data-testid="collected"><Count to={t.collected} ms={900} /></div>
          <div className="mt-1 text-[14.5px] text-ink-300">of {kes(t.expected)} due · {rate}%</div>
          <div className="mt-5"><Bar part={rate} dark /></div>
          <dl className="mt-6 grid grid-cols-3 gap-3 border-t border-white/10 pt-5">
            {[['Paid', `${t.paid} of ${t.units - t.vacant}`], ['Owing', kes(t.arrears)], ['Occupied', `${t.units - t.vacant} of ${t.units}`]].map(([l, v]) => <div key={l}><dt className="text-[12.5px] text-ink-400">{l}</dt><dd className="num mt-0.5 text-[14.5px] font-bold sm:text-[20px]">{v}</dd></div>)}
          </dl>
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <section aria-label="Your buildings" className="space-y-3">
          <h2 className="px-1 text-[16px] font-bold">Your buildings</h2>
          {!properties.length && <div className="card"><Empty icon={<Building2 className="h-5 w-5" />} title="No buildings yet" text="They appear here once your agent adds them." /></div>}
          {properties.map((p) => (
            <Link key={p.id} to={`/owner/building/${p.id}`} className="card block p-5 transition hover:-translate-y-0.5 hover:shadow-pop">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0"><div className="truncate text-[16.5px] font-bold">{p.name}</div><div className="truncate text-[13px] text-ink-500">{p.location} · {plural(p.total_units, 'unit', 'units')}</div></div>
                <ChevronRight className="mt-1 h-5 w-5 shrink-0 text-ink-400" />
              </div>
              <div className="num mt-4 flex flex-wrap items-baseline justify-between gap-x-3"><b className="text-[21px] tracking-tight">{kes(p.total_collected)}</b><span className="text-[13px] text-ink-500">of {kes(p.total_expected)}</span></div>
              <div className="mb-4 mt-2.5"><Bar part={pct(p.total_collected, p.total_expected)} /></div>
              <Split s={p} />
            </Link>
          ))}
        </section>
        <section aria-label="Latest payments" className="space-y-3">
          <div className="flex items-center justify-between px-1"><h2 className="text-[16px] font-bold">Latest payments</h2><Link to="/owner/payments" className="text-[13.5px] font-semibold text-ink-600 hover:text-ink-900">See all</Link></div>
          <div className="card overflow-hidden p-0">{latest.length ? <PaymentList rows={latest.slice(0, 8)} fresh={fresh} place={properties.length > 1} /> : <Empty icon={<Wallet className="h-5 w-5" />} title="No payments yet" text="Each one shows here the moment it arrives." />}</div>
          {agent.name && <div className="card p-5"><div className="text-[12.5px] text-ink-500">Managed by</div><div className="text-[15.5px] font-bold">{agent.name}</div>
            <div className="mt-3 flex flex-wrap gap-2">
              {agent.phone && <a href={`tel:${agent.phone}`}><Button size="sm" variant="secondary" icon={<Phone className="h-3.5 w-3.5" />}>Call</Button></a>}
              {agent.email && <a href={`mailto:${agent.email}`}><Button size="sm" variant="secondary" icon={<Mail className="h-3.5 w-3.5" />}>Email</Button></a>}
            </div></div>}
        </section>
      </div>
    </div>
  )
}

function Building() {
  const { id = '' } = useParams()
  const [month, setMonth] = useState(thisMonth())
  const [show, setShow] = useState<'all' | 'paid' | 'owing' | 'vacant'>('all')
  const [search, setSearch] = useState('')
  const q = useLive<OwnerBuilding>(`/properties/${id}`, month)
  const units = useMemo(() => {
    const s = search.trim().toLowerCase()
    return (q.data?.units ?? []).filter((u) => (show === 'all' || (show === 'owing' ? u.status === 'partial' || u.status === 'unpaid' : u.status === show)) && (!s || `${u.unit} ${u.tenant ?? ''}`.toLowerCase().includes(s)))
  }, [q.data, show, search])
  if (q.isLoading) return <Loading />
  if (!q.data) return <ErrorBox message="Could not load this building." onRetry={() => q.refetch()} />
  const { property, summary: s, money, payments, expenses } = q.data
  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div><Link to="/owner" className="mb-2 inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-ink-600 hover:text-ink-900"><ArrowLeft className="h-4 w-4" />All buildings</Link>
          <h1 className="text-[24px] font-bold tracking-tight sm:text-[28px]">{property.name}</h1><p className="text-[14px] text-ink-500">{property.location}</p></div>
        <MonthPicker value={month} onChange={setMonth} />
      </div>
      <div className="grid gap-4 md:grid-cols-[1.2fr_1fr]">
        <section className="rounded-3xl bg-ink-900 p-5 text-white shadow-pop sm:p-7" aria-label="Collected">
          <div className="flex items-center justify-between"><span className="text-[13.5px] text-ink-300">Collected</span><LiveDot ok={!q.isError} /></div>
          <div className="num mt-1.5 text-[32px] font-bold tracking-tight sm:text-[42px]"><Count to={s.total_collected} ms={900} /></div>
          <div className="mb-4 mt-1 text-[14px] text-ink-300">of {kes(s.total_expected)} due</div><Bar part={pct(s.total_collected, s.total_expected)} dark />
          <div className="mt-3 text-[13.5px] text-ink-300">{kes(s.total_arrears)} still owing</div>
        </section>
        <section className="card p-5 sm:p-6" aria-label="Your share">
          <dl className="space-y-3 text-[14.5px]">
            {[['Collected', kes(money.collected)], ['Fees and charges', `− ${kes(money.fees)}`], ['Expenses and repairs', `− ${kes(money.expenses)}`]].map(([l, v]) => <div key={l} className="flex justify-between gap-3"><dt className="text-ink-600">{l}</dt><dd className="num font-semibold">{v}</dd></div>)}
            <div className="flex justify-between gap-3 border-t border-ink-200 pt-3 text-[17px] font-bold"><dt>Net to you</dt><dd className="num">{kes(money.net)}</dd></div>
          </dl>
          {month === thisMonth() && <p className="mt-3 text-[12.5px] text-ink-500">So far this month.</p>}
        </section>
      </div>
      <section aria-label="Units" className="space-y-3">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <Tabs value={show} onChange={setShow} items={[{ value: 'all', label: `All ${s.total_units}` }, { value: 'paid', label: `Paid ${s.paid}` }, { value: 'owing', label: `Owing ${s.partial + s.unpaid}` }, { value: 'vacant', label: `Vacant ${s.vacant}` }]} />
          <div className="sm:w-64"><SearchInput value={search} onChange={setSearch} placeholder="Unit or tenant" /></div>
        </div>
        {!units.length ? <div className="card"><Empty icon={<Home className="h-5 w-5" />} title="Nothing here" text="No units match." /></div> : (
          <ul className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
            {units.map((u) => (
              <li key={u.id} className="card p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0"><div className="text-[16px] font-bold">{u.unit}</div><div className="truncate text-[13px] text-ink-600">{u.tenant ?? 'No tenant'}</div></div>
                  <Badge status={u.status} />
                </div>
                {u.status !== 'vacant' && <div className="num mt-3 flex justify-between text-[13px] text-ink-500"><span>Paid <b className="text-ink-900">{kes(u.paid)}</b></span><span>{u.balance > 0 ? <>Owes <b className="text-bad-700">{kes(u.balance)}</b></> : `Due ${kes(u.due)}`}</span></div>}
                {u.moving_out && <div className="mt-2 text-[12.5px] text-warn-700">Moving out {date(u.moving_out)}</div>}
              </li>
            ))}
          </ul>
        )}
      </section>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <section aria-label="Payments"><h2 className="mb-3 px-1 text-[16px] font-bold">Payments</h2><div className="card overflow-hidden p-0">{payments.length ? <PaymentList rows={payments} /> : <Empty icon={<Wallet className="h-5 w-5" />} title="No payments" text={`Nothing for ${monthLabel(month)} yet.`} />}</div></section>
        <section aria-label="Expenses"><h2 className="mb-3 px-1 text-[16px] font-bold">Expenses and repairs</h2><div className="card overflow-hidden p-0">{expenses.length ? <ul className="divide-y divide-ink-100">{expenses.map((e, i) => <li key={i} className="flex justify-between gap-3 px-5 py-3.5 text-[14px]"><span className="min-w-0"><b className="font-semibold">{e.description}</b>{e.unit && <span className="text-ink-500"> · {e.unit}</span>}</span><span className="num shrink-0 font-bold">{kes(e.amount)}</span></li>)}</ul> : <Empty title="No expenses" text={`Nothing for ${monthLabel(month)}.`} />}</div></section>
      </div>
    </div>
  )
}

function Payments() {
  const [month, setMonth] = useState(thisMonth())
  const [search, setSearch] = useState('')
  const q = useQuery({ queryKey: [K, 'payments', month], queryFn: () => ownerGet<{ total: number; rows: OwnerPayment[] }>('/payments', { month }), refetchInterval: 10_000 })
  const s = search.trim().toLowerCase()
  const rows = (q.data?.rows ?? []).filter((p) => !s || `${p.unit} ${p.tenant ?? ''} ${p.property} ${p.receipt ?? ''}`.toLowerCase().includes(s))
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div><h1 className="text-[24px] font-bold tracking-tight">Payments</h1><p className="num text-[14px] text-ink-500">{q.data ? `${kes(q.data.total)} from ${plural(q.data.rows.length, 'payment', 'payments')}` : ' '}</p></div>
        <MonthPicker value={month} onChange={setMonth} />
      </div>
      <SearchInput value={search} onChange={setSearch} placeholder="Tenant, unit or receipt" />
      {q.isLoading ? <Loading /> : !q.data ? <ErrorBox message="Could not load payments." onRetry={() => q.refetch()} /> :
        <div className="card overflow-hidden p-0">{rows.length ? <PaymentList rows={rows} place /> : <Empty icon={<Wallet className="h-5 w-5" />} title="No payments" text={`Nothing to show for ${monthLabel(month)}.`} />}</div>}
    </div>
  )
}

function Statements() {
  const q = useQuery({ queryKey: [K, 'statements'], queryFn: () => ownerGet<Array<{ id: string; property: string; label: string; url: string }>>('/statements') })
  return (
    <div className="space-y-4">
      <h1 className="text-[24px] font-bold tracking-tight">Statements</h1>
      {q.isLoading ? <Loading /> : !q.data ? <ErrorBox message="Could not load statements." onRetry={() => q.refetch()} /> : !q.data.length ? <div className="card"><Empty icon={<FileText className="h-5 w-5" />} title="No statements yet" text="Your agent's monthly statements appear here." /></div> : (
        <ul className="grid gap-3 sm:grid-cols-2">{q.data.map((r) => (
          <li key={r.id}><a href={r.url} target="_blank" rel="noreferrer" className="card flex items-center justify-between gap-3 p-5 transition hover:shadow-pop">
            <span className="flex min-w-0 items-center gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gold-50 text-gold-600"><FileText className="h-5 w-5" /></span><span className="min-w-0"><b className="block text-[15px]">{r.label}</b><span className="block truncate text-[13px] text-ink-500">{r.property}</span></span></span>
            <ArrowUpRight className="h-4 w-4 shrink-0 text-ink-400" /></a></li>))}</ul>
      )}
    </div>
  )
}

// ── Frame ───────────────────────────────────────────────────────────────────

function Account({ open, onClose, onLeave }: { open: boolean; onClose: () => void; onLeave: () => void }) {
  const { owner, enter } = useOwner()
  const [change, setChange] = useState(false)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (!open) { setChange(false); setCurrent(''); setNext(''); setError(null) } }, [open])
  const save = async () => {
    setError(null)
    if (next.length < 8) { setError('Use at least 8 characters for the new password'); return }
    setBusy(true)
    try { enter(await ownerPost<OwnerSession>('/change-password', { currentPassword: current, newPassword: next })); toast.success('Password changed'); onClose() }
    catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Modal open={open} onClose={onClose} title={owner?.fullName ?? 'Account'} subtitle={prettyPhone(owner?.phone)}>
      {change ? <div className="space-y-4">
        <Field label="Current password"><PasswordInput value={current} onChange={setCurrent} autoComplete="current-password" /></Field>
        <Field label="New password" hint="At least 8 characters"><PasswordInput value={next} onChange={setNext} autoComplete="new-password" /></Field>
        <Problem text={error} /><Button block loading={busy} onClick={save}>Save password</Button></div>
        : <div className="space-y-2.5"><Button block variant="secondary" icon={<KeyRound className="h-4 w-4" />} onClick={() => setChange(true)}>Change password</Button><Button block variant="secondary" icon={<LogOut className="h-4 w-4" />} onClick={onLeave}>Sign out</Button></div>}
    </Modal>
  )
}

const TABS: Array<[string, string, typeof Home]> = [['/owner', 'Home', Home], ['/owner/payments', 'Payments', Wallet], ['/owner/statements', 'Statements', FileText]]

function Frame({ children }: { children: ReactNode }) {
  const { token, leave } = useOwner()
  const qc = useQueryClient()
  const [account, setAccount] = useState(false)
  useEffect(() => { if (!token) qc.removeQueries({ queryKey: [K] }) }, [token, qc])
  if (!token) return <Navigate to="/owner/login" replace />
  return (
    <div className="min-h-dvh pb-24 sm:pb-12">
      <header className="sticky top-0 z-30 border-b border-white/10 bg-ink-950 pt-safe text-white">
        <div className="mx-auto flex h-16 max-w-[1120px] items-center justify-between gap-4 px-4 sm:px-6">
          <Link to="/owner" className="flex items-center gap-2.5"><Mark className="h-9 w-9 rounded-[10px] ring-1 ring-white/10" /><span className="leading-tight"><b className="block text-[15px] font-bold tracking-tight">FPESA MarketSync</b><span className="block text-[11.5px] text-ink-400">Owner portal</span></span></Link>
          <nav aria-label="Owner portal" className="hidden gap-1 sm:flex">{TABS.map(([to, l]) => <NavLink key={to} to={to} end={to === '/owner'} className={({ isActive }) => cls('rounded-lg px-3.5 py-2 text-[14px] font-semibold', isActive ? 'bg-white/10 text-white' : 'text-ink-400 hover:text-white')}>{l}</NavLink>)}</nav>
          <button onClick={() => setAccount(true)} className="grid h-10 w-10 place-items-center rounded-full bg-white/10 ring-1 ring-white/10 hover:bg-white/20" aria-label="Your account"><UserRound className="h-[18px] w-[18px]" /></button>
        </div>
      </header>
      <main className="mx-auto max-w-[1120px] px-4 py-5 sm:px-6 sm:py-8">{children}</main>
      <nav aria-label="Owner portal" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-3 border-t border-ink-200 bg-white pb-safe sm:hidden">{TABS.map(([to, l, I]) => <NavLink key={to} to={to} end={to === '/owner'} className={({ isActive }) => cls('flex flex-col items-center gap-1 py-2.5 text-[11.5px] font-semibold', isActive ? 'text-ink-900' : 'text-ink-400')}><I className="h-5 w-5" />{l}</NavLink>)}</nav>
      <Account open={account} onClose={() => setAccount(false)} onLeave={() => { setAccount(false); leave() }} />
    </div>
  )
}

export function OwnerPortal() {
  return (
    <Routes>
      <Route path="login" element={<OwnerLogin />} />
      <Route path="join/:t" element={<Join />} />
      <Route index element={<Frame><Overview /></Frame>} />
      <Route path="building/:id" element={<Frame><Building /></Frame>} />
      <Route path="payments" element={<Frame><Payments /></Frame>} />
      <Route path="statements" element={<Frame><Statements /></Frame>} />
      <Route path="*" element={<Navigate to="/owner" replace />} />
    </Routes>
  )
}
