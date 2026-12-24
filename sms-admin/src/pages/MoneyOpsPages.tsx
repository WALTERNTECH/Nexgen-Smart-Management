import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { AlertTriangle, CheckCircle2, FileUp, Landmark, Send } from 'lucide-react'
import { api, errorMessage, get, post } from '../lib/api'
import { useAuth } from '../lib/auth'
import { cls, dateTime, kes, plural } from '../lib/format'
import { Button, Card, Check, Empty, Field, Input, Loading, Modal, PageHeader, Select, Stat } from '../components/ui'

// ── Your 0.5%: sent to your bank ──────────────────────────────────────────

interface Bank { code: string; name: string; paybill: string }
interface Sweep {
  id: string; amount: number; payments_count: number; paybill: string; account: string
  status: 'processing' | 'sent' | 'failed' | 'unconfirmed'; receipt: string | null; error: string | null; started_by: string | null; created_at: string
}
interface FeeStatus {
  settings: { bank: string; paybill: string; account: string; accountName: string; auto: boolean; minAmount: number }
  waiting: { amount: number; payments: number }
  sweeps: Sweep[]
}

const SWEEP: Record<Sweep['status'], [string, string]> = {
  processing: ['bg-warn-50 text-warn-700', 'On the way'],
  sent: ['bg-ok-50 text-ok-700', 'In your bank'],
  failed: ['bg-bad-50 text-bad-700', 'Did not go — back in waiting'],
  unconfirmed: ['bg-warn-50 text-warn-700', 'No answer — check'],
}

export function FeesCard() {
  const qc = useQueryClient()
  const canEdit = useAuth((s) => s.user?.role) === 'super_admin'
  const q = useQuery({ queryKey: ['fees'], queryFn: () => get<FeeStatus>('/api/admin/platform/fees'), refetchInterval: 60_000 })
  const banks = useQuery({ queryKey: ['banks'], queryFn: () => get<Bank[]>('/api/meta/banks'), staleTime: Infinity })
  const [edit, setEdit] = useState(false)
  const [f, setF] = useState({ bank: '', paybill: '', account: '', accountName: '', auto: true, minAmount: '100' })
  const [check, setCheck] = useState<Sweep | null>(null)
  const [receipt, setReceipt] = useState('')
  useEffect(() => {
    if (q.data) {
      const s = q.data.settings
      setF({ bank: s.bank, paybill: s.paybill, account: s.account, accountName: s.accountName, auto: s.auto, minAmount: String(s.minAmount) })
    }
  }, [q.data])
  const refresh = () => { qc.invalidateQueries({ queryKey: ['fees'] }); qc.invalidateQueries({ queryKey: ['money'] }) }
  const save = useMutation({
    mutationFn: () => api.put('/api/admin/platform/fees', { ...f, minAmount: Number(f.minAmount) }),
    onSuccess: () => { toast.success('Saved — your fees will go to this account'); setEdit(false); refresh() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const send = useMutation({
    mutationFn: () => post<Sweep>('/api/admin/platform/fees/send'),
    onSuccess: (s) => { toast.success(s.status === 'failed' ? `Not sent: ${s.error}` : `${kes(s.amount)} sent to Safaricom`); refresh() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const resolve = useMutation({
    mutationFn: (outcome: 'sent' | 'failed') => post(`/api/admin/platform/fees/${check!.id}/resolve`, { outcome, receipt }),
    onSuccess: () => { toast.success('Updated'); setCheck(null); refresh() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  if (q.isLoading) return <Card title="Your 0.5%"><Loading /></Card>
  if (!q.data) return null
  const { settings: s, waiting, sweeps } = q.data
  const set = !!s.account
  const bankName = s.paybill === 'MPESA' ? 'M-Pesa' : banks.data?.find((b) => b.code === s.bank)?.name ?? `Paybill ${s.paybill}`
  const otherBank = f.bank === 'other'
  const toPhone = f.bank === 'mpesa'
  const okAccount = toPhone ? /^(\+?254|0)?[17]\d{8}$/.test(f.account.replace(/\s/g, '')) : /^[0-9A-Za-z-]{5,13}$/.test(f.account.replace(/\s/g, ''))
  return (
    <Card title="Your 0.5% — sent to your account" action={canEdit && set && !edit ? <Button size="sm" variant="secondary" onClick={() => setEdit(true)}>Change account</Button> : undefined}>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="space-y-3">
          <Stat label="Fees waiting to be sent" value={kes(waiting.amount)} tone="gold" hint={plural(waiting.payments, 'payment', 'payments')} />
          {set && !edit ? (
            <div className="rounded-xl bg-ink-50 p-3.5 text-[13.5px] text-ink-700">
              <div className="flex items-center gap-2 font-semibold"><Landmark className="h-4 w-4" />{bankName} · {s.account}</div>
              <div className="text-ink-500">{s.accountName}</div>
              <div className="mt-2 text-[12.5px]">{s.auto ? `Sent automatically every evening after 8 pm when at least ${kes(s.minAmount)} is waiting.` : 'Automatic sending is off — use Send now.'}</div>
            </div>
          ) : !canEdit ? (
            <div className="rounded-xl bg-warn-50 p-3.5 text-[13px] text-warn-700">No bank account is set for the fees yet. A super admin adds it here.</div>
          ) : null}
          {canEdit && set && !edit && (
            <Button icon={<Send className="h-4 w-4" />} disabled={waiting.amount < 1} loading={send.isPending} onClick={() => send.mutate()}>Send now</Button>
          )}
        </div>

        {canEdit && (!set || edit) ? (
          <div className="space-y-4">
            <p className="text-[13px] text-ink-600">Each payment's 0.5% stays in the paybill when the agent is paid. Once a day they are sent together to this account, so you pay Safaricom's transfer charge once, not on every payment.</p>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Where your fees go">
              {([['mpesa', 'M-Pesa number'], ['bank', 'Bank account']] as const).map(([k, label]) => {
                const on = k === 'mpesa' ? f.bank === 'mpesa' : f.bank !== 'mpesa'
                return (
                  <button key={k} type="button" role="radio" aria-checked={on}
                    onClick={() => setF({ ...f, bank: k === 'mpesa' ? 'mpesa' : f.bank === 'mpesa' ? '' : f.bank })}
                    className={cls('rounded-xl border px-3 py-2.5 text-[13.5px] font-semibold transition', on ? 'border-ink-900 bg-ink-900 text-white' : 'border-ink-200 bg-white text-ink-700 hover:border-ink-400')}>
                    {label}
                  </button>
                )
              })}
            </div>
            {toPhone
              ? <p className="text-[12.5px] text-ok-700">M-Pesa transfers are paid from the paybill&apos;s Utility account, where rent lands, so they work today.</p>
              : <p className="text-[12.5px] text-warn-700">Bank transfers are paid from the paybill&apos;s Working account. Until Safaricom lets bank payments come from Utility (or allows the Utility → Working move), they will fail.</p>}
            {!toPhone && <Field label="Bank">
              <Select value={f.bank} onChange={(e) => setF({ ...f, bank: e.target.value })}>
                <option value="">Choose…</option>
                {banks.data?.filter((b) => b.code !== 'mpesa').map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
                <option value="other">Other (enter its paybill)</option>
              </Select>
            </Field>}
            {otherBank && <Field label="Bank paybill number"><Input inputMode="numeric" value={f.paybill} onChange={(e) => setF({ ...f, paybill: e.target.value.replace(/\D/g, '').slice(0, 7) })} /></Field>}
            <Field label={toPhone ? 'M-Pesa number' : 'Account number'} hint={toPhone ? 'Your 0.5% is sent straight to this number' : 'Up to 13 characters — the most M-Pesa can carry'} error={f.account && !okAccount ? (toPhone ? 'Enter a Safaricom number, e.g. 0712345678' : 'Use 5 to 13 letters or digits') : undefined}>
              <Input className="font-mono" value={f.account} onChange={(e) => setF({ ...f, account: e.target.value.replace(/\s/g, '').slice(0, 20) })} invalid={!!f.account && !okAccount} />
            </Field>
            <Field label="Account name"><Input value={f.accountName} onChange={(e) => setF({ ...f, accountName: e.target.value })} /></Field>
            <Field label="Don't send less than (KES)" hint="Each transfer has a Safaricom charge"><Input inputMode="numeric" value={f.minAmount} onChange={(e) => setF({ ...f, minAmount: e.target.value.replace(/\D/g, '').slice(0, 7) })} /></Field>
            <Check checked={f.auto} onChange={(v) => setF({ ...f, auto: v })} label="Send automatically every evening" />
            <div className="flex justify-end gap-2">
              {edit && <Button variant="secondary" onClick={() => setEdit(false)}>Cancel</Button>}
              <Button loading={save.isPending} disabled={!f.bank || !okAccount || f.accountName.trim().length < 2 || (otherBank && !/^\d{5,7}$/.test(f.paybill))} onClick={() => save.mutate()}>Save</Button>
            </div>
          </div>
        ) : (
          <div>
            <div className="mb-2 text-[12.5px] font-semibold uppercase tracking-wide text-ink-500">Transfers</div>
            {!sweeps.length ? <Empty title="None yet" text="The first transfer goes out the evening after fees come in." /> : (
              <ul className="divide-y divide-ink-100 text-[13.5px]">
                {sweeps.slice(0, 8).map((w) => {
                  const [style, text] = SWEEP[w.status]
                  return (
                    <li key={w.id} className="flex items-center justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2"><span className="num font-semibold">{kes(w.amount)}</span><span className={cls('chip', style)}>{text}</span></div>
                        <div className="text-[12px] text-ink-500">{dateTime(w.created_at)} · {plural(w.payments_count, 'payment', 'payments')}{w.receipt ? ` · ${w.receipt}` : ''}</div>
                        {w.error && w.status !== 'sent' && <div className="text-[12px] text-warn-700">{w.error}</div>}
                      </div>
                      {canEdit && w.status === 'unconfirmed' && <Button size="sm" variant="secondary" onClick={() => { setCheck(w); setReceipt('') }}>Check</Button>}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        )}
      </div>
      <Modal open={!!check} onClose={() => setCheck(null)} title="Did this transfer go through?" subtitle={check ? `${kes(check.amount)} on ${dateTime(check.created_at)}` : ''}
        footer={<><Button variant="secondary" loading={resolve.isPending && resolve.variables === 'failed'} onClick={() => resolve.mutate('failed')}>It did not — send again later</Button><Button loading={resolve.isPending && resolve.variables === 'sent'} onClick={() => resolve.mutate('sent')}>It went through</Button></>}>
        <p className="mb-4 text-[13.5px] text-ink-600">Safaricom did not answer. Look for this amount leaving the paybill on the M-Pesa statement (or in your bank) before you choose — marking it "did not" puts these fees back in the next transfer.</p>
        <Field label="M-Pesa receipt" optional><Input className="font-mono uppercase" value={receipt} onChange={(e) => setReceipt(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20))} /></Field>
      </Modal>
    </Card>
  )
}

// ── Safaricom's charge on each payout ─────────────────────────────────────

interface Band { upTo: number; charge: number }
interface Charges { bank: Band[]; mpesa: Band[] }
type BandRow = { upTo: string; charge: string }

/** Safaricom's tariff, entered once: each payout sends the share less this charge. */
export function PayoutChargesCard() {
  const qc = useQueryClient()
  const canEdit = useAuth((s) => s.user?.role) === 'super_admin'
  const q = useQuery({ queryKey: ['payout-charges'], queryFn: () => get<Charges>('/api/admin/platform/payout-charges') })
  const [f, setF] = useState<Record<keyof Charges, BandRow[]>>({ bank: [], mpesa: [] })
  useEffect(() => {
    if (q.data) setF({ bank: q.data.bank.map((b) => ({ upTo: String(b.upTo), charge: String(b.charge) })), mpesa: q.data.mpesa.map((b) => ({ upTo: String(b.upTo), charge: String(b.charge) })) })
  }, [q.data])
  const save = useMutation({
    mutationFn: () => api.put('/api/admin/platform/payout-charges', {
      bank: f.bank.filter((b) => b.upTo).map((b) => ({ upTo: Number(b.upTo), charge: Number(b.charge || 0) })),
      mpesa: f.mpesa.filter((b) => b.upTo).map((b) => ({ upTo: Number(b.upTo), charge: Number(b.charge || 0) })),
    }),
    onSuccess: () => { toast.success('Saved — payouts now deduct these charges'); qc.invalidateQueries({ queryKey: ['payout-charges'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  if (q.isLoading) return <Card title="Safaricom charges on payouts"><Loading /></Card>
  if (!q.data) return null
  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 6)
  const table = (k: keyof Charges, title: string) => (
    <div>
      <div className="mb-2 text-[12.5px] font-semibold uppercase tracking-wide text-ink-500">{title}</div>
      {!f[k].length && <p className="mb-2 text-[13px] text-warn-700">No charges entered: the full share is sent, and a payout can fail when the paybill holds only that rent.</p>}
      <div className="space-y-2">
        {f[k].map((b, i) => (
          <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
            <Field label={i === 0 ? 'Payouts up to (KES)' : ''}><Input inputMode="numeric" disabled={!canEdit} value={b.upTo} onChange={(e) => setF((x) => ({ ...x, [k]: x[k].map((r, j) => (j === i ? { ...r, upTo: digits(e.target.value) } : r)) }))} /></Field>
            <Field label={i === 0 ? 'Charge (KES)' : ''}><Input inputMode="numeric" disabled={!canEdit} value={b.charge} onChange={(e) => setF((x) => ({ ...x, [k]: x[k].map((r, j) => (j === i ? { ...r, charge: digits(e.target.value) } : r)) }))} /></Field>
            {canEdit && <Button size="sm" variant="secondary" onClick={() => setF((x) => ({ ...x, [k]: x[k].filter((_, j) => j !== i) }))}>Remove</Button>}
          </div>
        ))}
      </div>
      {canEdit && <Button className="mt-2" size="sm" variant="secondary" onClick={() => setF((x) => ({ ...x, [k]: [...x[k], { upTo: '', charge: '' }] }))}>Add a band</Button>}
    </div>
  )
  return (
    <Card title="Safaricom charges on payouts">
      <p className="mb-4 text-[13.5px] text-ink-600">
        Payouts come out of the paybill&apos;s Utility account, and Safaricom takes its charge from there too. Enter Safaricom&apos;s
        tariff from your agreement: each payout sends the agent&apos;s share less the charge for its size. Shares above KES 250,000 are
        sent in parts of up to 250,000, each with its own charge.
      </p>
      <div className="mb-4 rounded-xl bg-ink-50 p-3.5 text-[13px] text-ink-700">
        Example: a tenant pays KES 10 and Safaricom&apos;s charge for a bank payout of that size is KES 2. Safaricom needs
        KES 10 + 2 = 12 in the paybill to send the full 10, but the paybill holds only the KES 10 rent, so it refuses. With the
        charge entered, the payout sends KES 8 and Safaricom takes its KES 2: exactly the KES 10 that came in.
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        {table('bank', 'To bank accounts (BusinessPayBill)')}
        {table('mpesa', 'To M-Pesa numbers')}
      </div>
      {canEdit && <div className="mt-4 flex justify-end"><Button loading={save.isPending} onClick={() => save.mutate()}>Save charges</Button></div>}
    </Card>
  )
}

// ── Daily settlements ─────────────────────────────────────────────────────

interface Settlement {
  id: string; agent_id: string; agent_name: string | null; amount: number; payments_count: number; status: string
  done: number; charge: number; receipt: string | null; error: string | null; attempts: number; created_at: string; paybill: string | null; account: string | null
}
interface SettlementOverview {
  schedule: { mode: 'instant' | 'daily'; hour: number }
  lastRun: string | null
  waiting: { amount: number; payments: number; agents: number }
  batches: Settlement[]
}
const SETTLE: Record<string, [string, string]> = {
  ready: ['bg-ink-100 text-ink-700', 'About to go'],
  processing: ['bg-warn-50 text-warn-700', 'On the way'],
  sent: ['bg-ok-50 text-ok-700', 'Paid'],
  failed: ['bg-bad-50 text-bad-700', 'Failed — retried'],
  held: ['bg-warn-50 text-warn-700', 'On hold'],
  unconfirmed: ['bg-warn-50 text-warn-700', 'No answer — check'],
}
const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`

export function SettlementsPage() {
  const qc = useQueryClient()
  const canEdit = useAuth((s) => s.user?.role) === 'super_admin'
  const q = useQuery({ queryKey: ['settlements'], queryFn: () => get<SettlementOverview>('/api/admin/platform/settlements'), refetchInterval: 30_000 })
  const [mode, setMode] = useState<'instant' | 'daily'>('daily')
  const [hour, setHour] = useState('18')
  const [check, setCheck] = useState<Settlement | null>(null)
  const [receipt, setReceipt] = useState('')
  useEffect(() => { if (q.data) { setMode(q.data.schedule.mode); setHour(String(q.data.schedule.hour)) } }, [q.data])
  const refresh = () => qc.invalidateQueries({ queryKey: ['settlements'] })
  const save = useMutation({
    mutationFn: () => api.put('/api/admin/platform/settlements/schedule', { mode, hour: Number(hour) }),
    onSuccess: () => { toast.success(mode === 'daily' ? `Bank payouts now go once a day at ${hourLabel(Number(hour))}` : 'Bank payouts now go as each rent payment arrives'); refresh() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const run = useMutation({
    mutationFn: () => post<{ made: number }>('/api/admin/platform/settlements/run'),
    onSuccess: (r) => { toast.success(r.made ? `${plural(r.made, 'settlement', 'settlements')} sent to Safaricom` : 'Nothing waiting to send'); refresh() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const resolve = useMutation({
    mutationFn: (outcome: 'sent' | 'failed') => post(`/api/admin/platform/settlements/${check!.id}/resolve`, { outcome, receipt }),
    onSuccess: () => { toast.success('Updated'); setCheck(null); refresh() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  if (q.isLoading) return <Loading />
  if (!q.data) return null
  const { schedule: s, waiting, batches } = q.data
  const changed = mode !== s.mode || Number(hour) !== s.hour
  return (
    <div className="space-y-5">
      <PageHeader title="Settlements" subtitle="Bank payouts, sent in one transfer a day, so Safaricom charges once instead of on every payment." />
      <Card title="When agents are paid">
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2">
              {([['daily', 'Once a day'], ['instant', 'As each payment arrives']] as const).map(([k, label]) => (
                <button key={k} type="button" disabled={!canEdit} onClick={() => setMode(k)}
                  className={cls('rounded-xl border px-3 py-2.5 text-[13.5px] font-semibold transition', mode === k ? 'border-ink-900 bg-ink-900 text-white' : 'border-ink-200 bg-white text-ink-700 hover:border-ink-400')}>
                  {label}
                </button>
              ))}
            </div>
            <p className="text-[13px] text-ink-600">This is for agents paid to a bank. Agents paid to an M-Pesa number always get each payment as it arrives.</p>
            {mode === 'daily' && (
              <Field label="Settlement time (Nairobi)" hint="Everything that came in before this time goes out together, one transfer per agent">
                <Select value={hour} disabled={!canEdit} onChange={(e) => setHour(e.target.value)}>
                  {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
                </Select>
              </Field>
            )}
            {canEdit && <div className="flex gap-2"><Button disabled={!changed} loading={save.isPending} onClick={() => save.mutate()}>Save</Button></div>}
          </div>
          <div className="space-y-3">
            <Stat label="Waiting for the next settlement" value={kes(waiting.amount)} hint={`${plural(waiting.payments, 'payment', 'payments')} · ${plural(waiting.agents, 'agent', 'agents')}`} />
            <p className="text-[13px] text-ink-600">
              Example: 20 rent payments of KES 5,000 paid one by one cost the agent 20 × KES 39 in Safaricom charges.
              In one settlement of about KES 99,500 they cost KES 115 once. Your 0.5% is not touched: the charge comes out of the agent&apos;s total.
            </p>
            {canEdit && s.mode === 'daily' && <Button variant="secondary" icon={<Send className="h-4 w-4" />} disabled={waiting.amount < 1} loading={run.isPending} onClick={() => run.mutate()}>Send now</Button>}
          </div>
        </div>
      </Card>

      <Card title="Settlements">
        {!batches.length ? <Empty title="None yet" text={s.mode === 'daily' ? `The first goes out at ${hourLabel(s.hour)} after rent comes in.` : 'Switch to once a day to settle in one transfer.'} /> : (
          <ul className="divide-y divide-ink-100 text-[13.5px]">
            {batches.map((b) => {
              const [style, text] = SETTLE[b.status] ?? ['bg-ink-100 text-ink-700', b.status]
              return (
                <li key={b.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2"><span className="font-semibold">{b.agent_name ?? 'Agent'}</span><span className="num font-semibold">{kes(b.amount)}</span><span className={cls('chip', style)}>{text}</span></div>
                    <div className="text-[12px] text-ink-500">{dateTime(b.created_at)} · {plural(b.payments_count, 'payment', 'payments')}{b.charge ? ` · Safaricom charge ${kes(b.charge)}` : ''}{b.receipt ? ` · ${b.receipt}` : ''}{b.account ? ` · to ${b.paybill === 'MPESA' ? 'M-Pesa' : b.paybill} ${b.account}` : ''}</div>
                    {b.error && b.status !== 'sent' && <div className="text-[12px] text-warn-700">{b.error}</div>}
                  </div>
                  {canEdit && ['unconfirmed', 'processing'].includes(b.status) && <Button size="sm" variant="secondary" onClick={() => { setCheck(b); setReceipt('') }}>Check</Button>}
                </li>
              )
            })}
          </ul>
        )}
      </Card>
      <Modal open={!!check} onClose={() => setCheck(null)} title="Did this settlement go through?" subtitle={check ? `${kes(check.amount)} to ${check.agent_name ?? 'the agent'} on ${dateTime(check.created_at)}` : ''}
        footer={<><Button variant="secondary" loading={resolve.isPending && resolve.variables === 'failed'} onClick={() => resolve.mutate('failed')}>It did not — send again</Button><Button loading={resolve.isPending && resolve.variables === 'sent'} onClick={() => resolve.mutate('sent')}>It went through</Button></>}>
        <p className="mb-4 text-[13.5px] text-ink-600">Safaricom did not answer. Look for this amount leaving the paybill on the M-Pesa statement before you choose.</p>
        <Field label="M-Pesa receipt" optional><Input className="font-mono uppercase" value={receipt} onChange={(e) => setReceipt(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20))} /></Field>
      </Modal>
    </div>
  )
}

export function ChargesPage() {
  return (
    <div className="space-y-5">
      <PageHeader title="Safaricom charges" subtitle="What Safaricom takes for each payout, deducted from what is sent." />
      <PayoutChargesCard />
    </div>
  )
}

// ── Statement check ───────────────────────────────────────────────────────

interface Line { receipt: string; amount: number; account: string | null; when: string | null; result: string; note?: string }
interface Result {
  applied: boolean; rows: number; from: string | null; to: string | null
  totals: { moneyIn: number; moneyInCount: number; recorded: number; added: number; missing: number; held: number; otherBusiness: number; issues: number }
  lines: Line[]
  payoutHints: Array<{ paymentId: string; rentReceipt: string | null; amount: number; statementMatches: Array<{ receipt: string; when: string | null; details: string }> }>
}

const RESULT: Record<string, [string, string]> = {
  would_add: ['bg-warn-50 text-warn-700', 'Missing in FPESA'],
  added: ['bg-ok-50 text-ok-700', 'Added now'],
  held: ['bg-warn-50 text-warn-700', 'In Unmatched'],
  other_business: ['bg-ink-100 text-ink-600', 'Other business'],
  amount_differs: ['bg-bad-50 text-bad-700', 'Amount differs'],
  reversed: ['bg-bad-50 text-bad-700', 'Reversed'],
  not_completed: ['bg-ink-100 text-ink-600', 'Not completed'],
}

/** One payment Safaricom never announced, by the receipt on the tenant's SMS (through FPESA Markets). */
function ReceiptRecovery() {
  const [f, setF] = useState({ receipt: '', account: '' })
  const qc = useQueryClient()
  // Followed until Safaricom answers, so the result is seen here
  const [asked, setAsked] = useState<string | null>(null)
  const answer = useQuery({
    queryKey: ['mpesa-claim', asked], enabled: !!asked, retry: 3,
    queryFn: () => get<{ status: 'waiting' | 'recorded' | 'unmatched' | 'refused'; amount?: number; note?: string | null }>(`/api/admin/platform/mpesa/claim/${asked}`),
    refetchInterval: (query) => (!query.state.data || query.state.data.status === 'waiting' ? 3000 : false),
  })
  const a = answer.data?.status
  useEffect(() => {
    if (a === 'recorded') ['money', 'payouts', 'admin-summary', 'admin-payments', 'fees', 'settlements'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
  }, [a, qc])
  const claim = useMutation({
    mutationFn: () => post<{ status: string; note?: string }>('/api/admin/platform/mpesa/claim', f),
    onSuccess: () => { qc.removeQueries({ queryKey: ['mpesa-claim', f.receipt] }); setAsked(f.receipt); setF({ receipt: '', account: '' }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  return (
    <Card title="Recover one payment by receipt" className="mb-5">
      <p className="mb-4 text-[13.5px] text-ink-600">A tenant paid but it never showed? Enter the receipt from their M-Pesa SMS and the account they paid with. FPESA Markets confirms it with Safaricom, then it is recorded on the unit, the tenant gets a receipt, and the agent is paid out.</p>
      <div className="grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <Field label="M-Pesa receipt"><Input value={f.receipt} onChange={(e) => setF((x) => ({ ...x, receipt: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') }))} placeholder="e.g. SLK7Q2M4XP" autoComplete="off" /></Field>
        <Field label="Account paid with"><Input value={f.account} onChange={(e) => setF((x) => ({ ...x, account: e.target.value.toUpperCase() }))} placeholder="e.g. KA27A20" autoComplete="off" /></Field>
        <Button loading={claim.isPending} disabled={f.receipt.length < 8 || !f.account.trim()} onClick={() => claim.mutate()}>Check & add</Button>
      </div>
      {asked && (
        <div role="status" className={cls('mt-4 rounded-xl px-3.5 py-2.5 text-[13.5px]', a === 'recorded' ? 'bg-ok-50 text-ok-700' : a === 'refused' ? 'bg-bad-50 text-bad-700' : a === 'unmatched' ? 'bg-warn-50 text-warn-700' : 'bg-ink-100 text-ink-700')}>
          <b className="font-mono">{asked}</b>{' '}
          {a === 'recorded' ? `is on its unit: ${kes(answer.data?.amount ?? 0)}. The agent's payout has been started.`
            : a === 'refused' ? `was not added. ${answer.data?.note ?? 'Safaricom did not confirm it'}`
            : a === 'unmatched' ? 'was received, but is not on a unit. Look in Unmatched payments.'
            : answer.isError ? 'could not be checked just now. Try again in a minute.'
            : 'is being checked with Safaricom…'}
        </div>
      )}
    </Card>
  )
}

export function StatementPage() {
  const qc = useQueryClient()
  const canEdit = useAuth((s) => s.user?.role) === 'super_admin'
  const file = useRef<HTMLInputElement>(null)
  const [csv, setCsv] = useState('')
  const [name, setName] = useState('')
  const [res, setRes] = useState<Result | null>(null)
  const [markFor, setMarkFor] = useState<{ id: string; receipt: string } | null>(null)
  const run = useMutation({
    mutationFn: (apply: boolean) => post<Result>('/api/admin/platform/reconcile', { csv, apply }),
    onSuccess: (r) => {
      setRes(r)
      if (r.applied) {
        toast.success(r.totals.added ? `${plural(r.totals.added, 'payment', 'payments')} added` : 'Nothing was missing')
        ;['money', 'admin-unmatched', 'foreign', 'payouts', 'admin-summary', 'fees'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const mark = useMutation({
    mutationFn: () => post(`/api/admin/platform/payouts/${markFor!.id}/mark-sent`, { receipt: markFor!.receipt }),
    onSuccess: () => { toast.success('Marked as paid out'); setMarkFor(null); run.mutate(false) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const pick = async (f: File | undefined) => {
    if (!f) return
    if (f.size > 3_500_000) { toast.error('This file is too big — export one month at a time'); return }
    setName(f.name); setRes(null); setCsv(await f.text())
  }
  useEffect(() => { if (csv) run.mutate(false) }, [csv]) // eslint-disable-line react-hooks/exhaustive-deps
  const t = res?.totals
  const missing = res?.lines.filter((l) => l.result === 'would_add') ?? []
  return (
    <div className="space-y-5">
      <PageHeader title="Statement check" subtitle="Upload the paybill's M-Pesa statement to find any payment Safaricom took but FPESA never heard about — and add it to the right unit." />
      {canEdit && <ReceiptRecovery />}
      <Card>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <ol className="list-decimal space-y-1 pl-5 text-[13.5px] text-ink-700">
            <li>Sign in to the M-Pesa business portal (org.ke.m-pesa.com) for the paybill.</li>
            <li>Open the account statement, choose the dates, and export it as CSV.</li>
            <li>Upload it here. Nothing changes until you press <b>Add missing payments</b>.</li>
          </ol>
          <div className="shrink-0">
            <input ref={file} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = '' }} />
            <Button icon={<FileUp className="h-4 w-4" />} loading={run.isPending && !run.variables} disabled={!canEdit} onClick={() => file.current?.click()}>{name ? 'Choose another' : 'Choose statement'}</Button>
            {!canEdit && <div className="mt-1 text-[12px] text-ink-500">Super admins only</div>}
          </div>
        </div>
      </Card>

      {res && t && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Money in on the statement" value={kes(t.moneyIn)} hint={`${plural(t.moneyInCount, 'payment', 'payments')} · ${name}`} />
            <Stat label="Already in FPESA" value={String(t.recorded)} tone="ok" hint={`${t.held} in Unmatched · ${t.otherBusiness} other business`} />
            <Stat label={res.applied ? 'Added now' : 'Missing in FPESA'} value={String(res.applied ? t.added : t.missing)} tone={(res.applied ? t.added : t.missing) ? 'warn' : 'ink'} hint={res.applied ? 'Recorded as if Safaricom had sent them' : t.missing ? 'Review, then add them' : 'Nothing missing'} />
            <Stat label="Needs a look" value={String(t.issues)} tone={t.issues ? 'warn' : 'ink'} hint="Reversals and amounts that differ" />
          </div>

          {!res.applied && missing.length > 0 && canEdit && (
            <div className="card flex flex-col gap-3 border-gold-300 bg-gold-50/50 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="text-[13.5px] text-ink-700">{plural(missing.length, 'payment', 'payments')} ({kes(missing.reduce((n, l) => n + l.amount, 0))}) reached the paybill but not FPESA. Adding them records each on its unit and pays the agent out, the same as a normal payment. Running it again never adds one twice.</div>
              <Button className="shrink-0" loading={run.isPending && run.variables === true} onClick={() => run.mutate(true)}>Add missing payments</Button>
            </div>
          )}

          <Card title="What was found" pad={false}>
            {!res.lines.length ? <Empty icon={<CheckCircle2 className="h-5 w-5" />} title="Everything matches" text={`Every payment on the statement is in FPESA (${res.rows} rows checked).`} /> : (
              <ul className="divide-y divide-ink-100">
                {res.lines.map((l) => {
                  const [style, text] = RESULT[l.result] ?? ['bg-ink-100 text-ink-600', l.result]
                  return (
                    <li key={l.receipt + l.result} className="px-4 py-3 sm:px-5">
                      <div className="flex flex-wrap items-center gap-2"><span className="num font-bold">{kes(l.amount)}</span><span className={cls('chip', style)}>{text}</span><span className="font-mono text-[12.5px] text-ink-500">{l.receipt}</span></div>
                      <div className="text-[12.5px] text-ink-500">Account <span className="font-mono">{l.account || '—'}</span>{l.when ? ` · ${l.when}` : ''}</div>
                      {l.note && <div className={cls('text-[12.5px]', ['reversed', 'amount_differs'].includes(l.result) ? 'text-bad-700' : 'text-ink-700')}>{l.note}</div>}
                    </li>
                  )
                })}
              </ul>
            )}
          </Card>

          {res.payoutHints.length > 0 && (
            <Card title="Payouts with no answer from Safaricom">
              <p className="mb-3 text-[13px] text-ink-600">These payouts were sent, but Safaricom never confirmed them. If the statement shows the money leaving, mark it paid. If not, send it again from Payouts.</p>
              <ul className="divide-y divide-ink-100 text-[13.5px]">
                {res.payoutHints.map((h) => (
                  <li key={h.paymentId} className="py-2.5">
                    <div className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-warn-600" /><span className="num font-semibold">{kes(h.amount)}</span><span className="text-ink-500">for rent {h.rentReceipt ?? ''}</span></div>
                    {!h.statementMatches.length ? <div className="pl-6 text-[12.5px] text-ink-500">No payment of this amount leaves the paybill on this statement.</div> : h.statementMatches.map((m) => (
                      <div key={m.receipt} className="flex flex-wrap items-center justify-between gap-2 pl-6 text-[12.5px] text-ink-600">
                        <span><span className="font-mono">{m.receipt}</span> · {m.when} · {m.details}</span>
                        {canEdit && <Button size="sm" variant="secondary" onClick={() => setMarkFor({ id: h.paymentId, receipt: m.receipt })}>This is it</Button>}
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
      <Modal open={!!markFor} onClose={() => setMarkFor(null)} title="Mark this payout as paid?" subtitle={markFor ? `Statement receipt ${markFor.receipt}` : ''}
        footer={<><Button variant="secondary" onClick={() => setMarkFor(null)}>Cancel</Button><Button loading={mark.isPending} onClick={() => mark.mutate()}>Mark paid</Button></>}>
        <p className="text-[13.5px] text-ink-600">Only if this line on the statement is the money going to this agent's bank. It will not be sent again.</p>
      </Modal>
    </div>
  )
}
