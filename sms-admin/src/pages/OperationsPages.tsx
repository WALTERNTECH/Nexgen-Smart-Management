import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { AlertTriangle, ArrowRight, CheckCircle2, Download, KeyRound, Mail, MessageSquare, Power, Send, ShieldCheck, Smartphone } from 'lucide-react'
import { api, errorMessage, get, post } from '../lib/api'
import { useAuth, type SessionUser } from '../lib/auth'
import { CodeStep, needsCode, type AuthResult, type CodeRequired } from '../components/CodeStep'
import { FeesCard } from './MoneyOpsPages'
import { cls, dateTime, downloadCsv, kes, monthLabel, num, plural, thisMonth } from '../lib/format'
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Modal, MonthPicker, PageHeader, PhoneInput, Select, Stat, Tabs, phoneError } from '../components/ui'

// ── Money ─────────────────────────────────────────────────────────────────

interface Sums {
  paybill: number; paybill_count: number; fees: number; agents_share: number; paid_out: number
  on_the_way: number; needs_attention: number; recorded: number; recorded_count: number
}
interface Money {
  period: { year: number; month: number }
  month: Sums; allTime: Sums
  trend: Array<Sums & { month: string }>
  agents: Array<Sums & { id: string; business_name: string | null; full_name: string }>
  held: { unmatched: number; unmatched_amount: number; foreign_count: number; foreign_amount: number }
}

export function MoneyPage() {
  const [month, setMonth] = useState(thisMonth())
  const q = useQuery({ queryKey: ['money', month], queryFn: () => get<Money>('/api/admin/platform/money', { month }), refetchInterval: 60_000 })
  if (q.isLoading) return <Loading />
  if (!q.data) return <ErrorBox message="Could not load the money overview." onRetry={() => q.refetch()} />
  const { month: m, allTime: a, trend, agents, held } = q.data
  const peak = Math.max(1, ...trend.map((t) => t.paybill))
  const exportCsv = () => downloadCsv(`fpesa-money-${month}.csv`, [
    ['Agent', 'Business', 'Paid to paybill (KES)', 'Payments', 'FPESA fee (KES)', 'Agent share (KES)', 'Paid out (KES)', 'On the way (KES)', 'Needs attention (KES)', 'Recorded cash/bank (KES)'],
    ...agents.map((r) => [r.full_name, r.business_name, r.paybill, r.paybill_count, r.fees, r.agents_share, r.paid_out, r.on_the_way, r.needs_attention, r.recorded]),
  ])
  return (
    <div className="space-y-5">
      <PageHeader title="Money" subtitle="Everything paid to the paybill, what FPESA kept, and what went to each agent's bank."
        actions={<><MonthPicker value={month} onChange={setMonth} /><Button variant="secondary" icon={<Download className="h-4 w-4" />} onClick={exportCsv} disabled={!agents.length}>CSV</Button></>} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Paid to the paybill" value={kes(m.paybill)} hint={plural(m.paybill_count, 'payment', 'payments')} />
        <Stat label="FPESA fees (yours)" value={kes(m.fees)} tone="gold" hint={`All time ${kes(a.fees)}`} />
        <Stat label="Sent to agents' banks" value={kes(m.paid_out)} tone="ok" hint={m.on_the_way ? `${kes(m.on_the_way)} on the way` : 'Nothing waiting'} />
        <Stat label="Payouts needing attention" value={kes(m.needs_attention)} tone={m.needs_attention ? 'warn' : 'ink'} hint={m.needs_attention ? <Link to="/payouts" className="font-semibold underline">Open payouts</Link> : 'All clear'} />
      </div>

      <FeesCard />

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card title="Last 12 months">
          {!trend.length ? <Empty title="No payments yet" /> : (
            <div>
              <div className="flex h-44 items-end gap-1.5 sm:gap-2">
                {trend.map((t) => (
                  <div key={t.month} className="group relative flex h-full flex-1 flex-col justify-end" title={`${monthLabel(t.month)}: ${kes(t.paybill)} paid, ${kes(t.fees)} fees`}>
                    <div className="w-full rounded-t-md bg-ink-800 transition group-hover:bg-gold-600" style={{ height: `${Math.max(2, (t.paybill / peak) * 100)}%` }} />
                  </div>
                ))}
              </div>
              <div className="mt-2 flex gap-1.5 sm:gap-2">
                {trend.map((t) => <div key={t.month} className="flex-1 truncate text-center text-[10.5px] text-ink-500">{monthLabel(t.month).slice(0, 3)}</div>)}
              </div>
              <div className="mt-3 flex flex-wrap gap-4 text-[12.5px] text-ink-600">
                <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-ink-800" />Paid to the paybill each month</span>
                <span>12 months: <b className="num">{kes(trend.reduce((n, t) => n + t.paybill, 0))}</b> paid · <b className="num text-gold-700">{kes(trend.reduce((n, t) => n + t.fees, 0))}</b> fees</span>
              </div>
            </div>
          )}
        </Card>

        <Card title="Where the money is">
          <ul className="space-y-3 text-[14px]">
            <Row label="Paid to the paybill" value={kes(m.paybill)} />
            <Row label="Kept as FPESA fees (0.5%)" value={kes(m.fees)} tone="text-gold-700" />
            <Row label="Agents' share" value={kes(m.agents_share)} />
            <Row label="… sent to their banks" value={kes(m.paid_out)} tone="text-ok-700" sub />
            <Row label="… on the way" value={kes(m.on_the_way)} sub />
            <Row label="… held or failed" value={kes(m.needs_attention)} tone={m.needs_attention ? 'text-warn-700' : undefined} sub />
            <li className="border-t border-ink-100 pt-3" />
            <Row label="Unmatched, waiting for an admin" value={`${kes(held.unmatched_amount)} · ${held.unmatched}`} tone={held.unmatched ? 'text-bad-700' : undefined} />
            <Row label="Other businesses on the paybill" value={`${kes(held.foreign_amount)} · ${held.foreign_count}`} />
            <Row label="Cash & bank recorded by agents (no fee)" value={`${kes(m.recorded)} · ${m.recorded_count}`} />
          </ul>
        </Card>
      </div>

      <Card title={`By agent — ${monthLabel(month)}`} pad={false}>
        {!agents.length ? <Empty title="No payments this month" /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-[13.5px]">
              <thead className="border-b border-ink-200 bg-ink-50/70"><tr><th className="th">Agent</th><th className="th text-right">Paybill</th><th className="th text-right">Fee</th><th className="th text-right">Sent to bank</th><th className="th text-right">Waiting</th><th className="th text-right">Cash/bank</th></tr></thead>
              <tbody className="divide-y divide-ink-100">
                {agents.map((r) => (
                  <tr key={r.id}>
                    <td className="td"><div className="font-semibold">{r.business_name || r.full_name}</div><div className="text-[12px] text-ink-500">{r.full_name} · {plural(r.paybill_count, 'payment', 'payments')}</div></td>
                    <td className="td num text-right font-semibold">{kes(r.paybill)}</td>
                    <td className="td num text-right text-gold-700">{kes(r.fees)}</td>
                    <td className="td num text-right text-ok-700">{kes(r.paid_out)}</td>
                    <td className={cls('td num text-right', r.needs_attention ? 'text-warn-700' : 'text-ink-600')}>{kes(r.on_the_way + r.needs_attention)}</td>
                    <td className="td num text-right text-ink-600">{kes(r.recorded)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}

function Row({ label, value, tone, sub }: { label: string; value: string; tone?: string; sub?: boolean }) {
  return (
    <li className={cls('flex items-center justify-between gap-3', sub && 'pl-3 text-[13.5px]')}>
      <span className="text-ink-600">{label}</span><span className={cls('num shrink-0 font-semibold', tone)}>{value}</span>
    </li>
  )
}

// ── Other businesses' payments on the shared paybill ─────────────────────

interface Foreign {
  id: string; trans_id: string; amount: number; bill_ref: string | null; payer_name: string | null; trans_time: string | null
  created_at: string; forward_status: string | null; forward_attempts: number; forwarded_at: string | null; forward_error: string | null
  possible?: Array<{ unit_id: string; unit: string; property: string; account: string | null; tenant: string | null; by: string }>
}
interface Forwarding { forwardConfirmUrl?: string; forwardValidateUrl?: string; confirmationUrl: string; validationUrl?: string; live: boolean; shortcode: string }

const FORWARD: Record<string, [string, string]> = {
  sent: ['bg-ok-50 text-ok-700', 'Passed on'],
  failed: ['bg-warn-50 text-warn-700', 'Retrying'],
  off: ['bg-ink-100 text-ink-600', 'Not passed on'],
  skipped: ['bg-ink-100 text-ink-600', 'From the statement'],
}

export function OtherPaymentsPage() {
  const qc = useQueryClient()
  const role = useAuth((s) => s.user?.role)
  const rows = useQuery({ queryKey: ['foreign'], queryFn: () => get<Foreign[]>('/api/admin/platform/foreign'), refetchInterval: 60_000 })
  const mp = useQuery({ queryKey: ['mpesa'], queryFn: () => get<Forwarding>('/api/admin/platform/mpesa') })
  const [f, setF] = useState({ confirmUrl: '', validateUrl: '' })
  useEffect(() => { if (mp.data) setF({ confirmUrl: mp.data.forwardConfirmUrl ?? '', validateUrl: mp.data.forwardValidateUrl ?? '' }) }, [mp.data])
  const save = useMutation({
    mutationFn: () => api.put('/api/admin/platform/mpesa/forwarding', f),
    onSuccess: () => { toast.success('Saved'); qc.invalidateQueries({ queryKey: ['mpesa'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const resend = useMutation({
    mutationFn: (id: string) => post(`/api/admin/platform/foreign/${id}/forward`),
    onSuccess: () => { toast.success('Passed on'); qc.invalidateQueries({ queryKey: ['foreign'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const [give, setGive] = useState<{ row: Foreign; to: NonNullable<Foreign['possible']>[number] } | null>(null)
  const assign = useMutation({
    mutationFn: () => post(`/api/admin/platform/foreign/${give!.row.id}/assign`, { unitId: give!.to.unit_id }),
    onSuccess: () => { toast.success('Recorded as rent — the agent will be paid out'); setGive(null); ['foreign', 'money', 'payouts', 'admin-summary'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const canEdit = role === 'super_admin'
  const url = /^https:\/\/\S+$/
  return (
    <div className="space-y-5">
      <PageHeader title="Other businesses on the paybill" subtitle="The paybill also collects money that is not rent. Those payments are kept apart here: they never touch an agent, a fee or a payout." />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <Card title="Payments with no FPESA account" pad={false}>
          {rows.isLoading ? <Loading /> : !rows.data?.length ? <Empty icon={<CheckCircle2 className="h-5 w-5" />} title="None yet" text="Payments whose account is not an FPESA pay code + unit show up here." /> : (
            <ul className="divide-y divide-ink-100">
              {rows.data.map((r) => {
                const [style, text] = FORWARD[r.forward_status ?? 'off'] ?? FORWARD.off
                return (
                  <li key={r.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2"><span className="num font-bold">{kes(r.amount)}</span><span className={cls('chip', style)}>{text}</span></div>
                      <div className="text-[12.5px] text-ink-500">Account <span className="font-mono">{r.bill_ref || '—'}</span> · {r.payer_name || 'Payer'} · {dateTime(r.created_at)} · <span className="font-mono">{r.trans_id}</span></div>
                      {r.forward_error && r.forward_status !== 'sent' && <div className="text-[12px] text-warn-700">{r.forward_error}</div>}
                      {!!r.possible?.length && (
                        <div className="mt-1.5 rounded-lg bg-gold-50/70 px-2.5 py-2 text-[12.5px] text-ink-700">
                          <div className="font-semibold">Could be rent for:</div>
                          <ul className="mt-1 space-y-1">
                            {r.possible.map((p) => (
                              <li key={p.unit_id} className="flex flex-wrap items-center justify-between gap-2">
                                <span>{p.property} · <b>{p.unit}</b>{p.tenant ? ` · ${p.tenant}` : ''} <span className="text-ink-500">(matched by {p.by})</span></span>
                                {canEdit && <Button size="sm" variant="secondary" onClick={() => setGive({ row: r, to: p })}>Assign</Button>}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                    {canEdit && r.forward_status !== 'sent' && f.confirmUrl && <Button size="sm" variant="secondary" icon={<Send className="h-3.5 w-3.5" />} loading={resend.isPending && resend.variables === r.id} onClick={() => resend.mutate(r.id)}>Pass on now</Button>}
                  </li>
                )
              })}
            </ul>
          )}
        </Card>

        <div className="space-y-5">
          <Card title="How FPESA tells rent from other money">
            <ol className="list-decimal space-y-2 pl-5 text-[13.5px] text-ink-700">
              <li>Every property has a 4-character <b>pay code</b> (2 letters + 2 digits, e.g. <span className="font-mono">KA27</span>).</li>
              <li>The tenant pays the paybill with account = <b>pay code + unit</b>, e.g. <span className="font-mono">KA27A20</span> for unit A20. Spaces, dashes and small letters are fine.</li>
              <li>A known pay code + a known unit is rent: recorded on that unit, fee kept, rest sent to the agent.</li>
              <li>Ten buildings can each have an A20: the pay code says which building, so <span className="font-mono">KA27A20</span> and <span className="font-mono">KB31A20</span> never mix.</li>
              <li>A known pay code with a wrong unit is turned away by Safaricom before the tenant pays (when validation is on). If it still comes in, the payer's phone is checked against that building's tenants; one match records it, otherwise it waits in Unmatched.</li>
              <li>Anything else belongs to the other business and is listed here, untouched. If it looks like rent typed wrongly, the possible units are shown so you can assign it.</li>
            </ol>
          </Card>
          <Card title="Pass them on to the other system">
            <p className="mb-4 text-[13px] text-ink-600">Safaricom sends a paybill's payments to one address only. If FPESA holds that address, enter the other system's addresses and FPESA forwards its payments to it, exactly as Safaricom sent them. Failed attempts retry every 10 minutes.</p>
            <div className="space-y-4">
              <Field label="Other system's confirmation URL" hint="https only"><Input value={f.confirmUrl} onChange={(e) => setF({ ...f, confirmUrl: e.target.value.trim() })} disabled={!canEdit} placeholder="https://…" invalid={!!f.confirmUrl && !url.test(f.confirmUrl)} /></Field>
              <Field label="Other system's validation URL" optional hint="If it checks accounts before accepting"><Input value={f.validateUrl} onChange={(e) => setF({ ...f, validateUrl: e.target.value.trim() })} disabled={!canEdit} placeholder="https://…" invalid={!!f.validateUrl && !url.test(f.validateUrl)} /></Field>
              {canEdit && <div className="flex justify-end"><Button loading={save.isPending} disabled={(!!f.confirmUrl && !url.test(f.confirmUrl)) || (!!f.validateUrl && !url.test(f.validateUrl))} onClick={() => save.mutate()}>Save</Button></div>}
            </div>
            <div className="mt-5 rounded-xl bg-ink-50 p-3.5 text-[12.5px] text-ink-700">
              <div className="mb-1 font-semibold">Or the other way round</div>
              If the other system keeps the Safaricom address, ask it to forward payments whose account starts with an FPESA pay code to FPESA's confirmation URL (on the M-Pesa page). Either way works; only one system can be registered with Safaricom.
            </div>
          </Card>
        </div>
      </div>
      <Modal open={!!give} onClose={() => setGive(null)} title="Record this as rent?" subtitle={give ? `${kes(give.row.amount)} · account typed "${give.row.bill_ref ?? ''}"` : ''}
        footer={<><Button variant="secondary" onClick={() => setGive(null)}>Cancel</Button><Button loading={assign.isPending} onClick={() => assign.mutate()}>Record on {give?.to.unit}</Button></>}>
        <p className="text-[13.5px] text-ink-600">It will be recorded on <b>{give?.to.property} {give?.to.unit}</b>{give?.to.tenant ? ` (${give.to.tenant})` : ''}, the 0.5% kept, and the rest sent to that agent's bank. Only do this when you are sure it is not the other business's money.</p>
      </Modal>
    </div>
  )
}

// ── Email & SMS ───────────────────────────────────────────────────────────

interface EmailStatus {
  provider: 'smtp' | 'resend'; host: string; port: number; username: string; fromName: string; fromAddress: string; replyTo: string; alertTo?: string
  enabled: boolean; has: { password: boolean; apiKey: boolean }; lastCheck: { ok: boolean; at: string; message: string } | null
}
interface SmsHealth { state: 'ok' | 'refused' | 'no_credit' | 'unreachable' | 'off'; balance: string | null; reason: string | null }
interface SmsStatus { source: 'console' | 'environment'; username: string; senderId: string; configured: boolean; sandbox: boolean; health?: SmsHealth }

const PRESETS: Array<{ label: string; host: string; port: number }> = [
  { label: 'Google Workspace / Gmail', host: 'smtp.gmail.com', port: 587 },
  { label: 'Microsoft 365 / Outlook', host: 'smtp.office365.com', port: 587 },
  { label: 'Zoho Mail', host: 'smtp.zoho.com', port: 465 },
  { label: 'Spacemail', host: 'mail.spacemail.com', port: 465 },
]

export function MessagingPage() {
  const qc = useQueryClient()
  const me = useAuth((s) => s.user)
  const canEdit = me?.role === 'super_admin'
  const em = useQuery({ queryKey: ['email-settings'], queryFn: () => get<EmailStatus>('/api/admin/platform/email') })
  const sms = useQuery({ queryKey: ['sms-settings'], queryFn: () => get<SmsStatus>('/api/admin/platform/sms') })
  const [e, setE] = useState({ provider: 'smtp' as 'smtp' | 'resend', host: '', port: '587', username: '', password: '', apiKey: '', fromName: 'FPESA MarketSync', fromAddress: '', replyTo: '', alertTo: '' })
  const [s, setS] = useState({ username: '', apiKey: '', senderId: '' })
  const [testTo, setTestTo] = useState(me?.email ?? '')
  const [testPhone, setTestPhone] = useState('')
  useEffect(() => {
    const d = em.data
    if (d) setE((x) => ({ ...x, provider: d.provider, host: d.host, port: String(d.port || 587), username: d.username, fromName: d.fromName || x.fromName, fromAddress: d.fromAddress, replyTo: d.replyTo, alertTo: d.alertTo ?? '' }))
  }, [em.data])
  useEffect(() => { if (sms.data) setS((x) => ({ ...x, username: sms.data.username, senderId: sms.data.senderId })) }, [sms.data])
  const saveEmail = useMutation({
    mutationFn: () => api.put('/api/admin/platform/email', { ...e, port: Number(e.port) }),
    onSuccess: () => { toast.success('Connected — emails are on'); setE((x) => ({ ...x, password: '', apiKey: '' })); qc.invalidateQueries({ queryKey: ['email-settings'] }) },
    onError: (err) => { toast.error(errorMessage(err)); qc.invalidateQueries({ queryKey: ['email-settings'] }) },
  })
  const offEmail = useMutation({ mutationFn: () => post('/api/admin/platform/email/disable'), onSuccess: () => { toast.success('Emails switched off'); qc.invalidateQueries({ queryKey: ['email-settings'] }) } })
  const testEmail = useMutation({ mutationFn: () => post('/api/admin/platform/email/test', { to: testTo.trim() }), onSuccess: () => toast.success('Test email sent'), onError: (err) => toast.error(errorMessage(err)) })
  const saveSms = useMutation({
    mutationFn: () => api.put('/api/admin/platform/sms', s),
    onSuccess: () => { toast.success('SMS account saved'); setS((x) => ({ ...x, apiKey: '' })); qc.invalidateQueries({ queryKey: ['sms-settings'] }) },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const testSms = useMutation({ mutationFn: () => post('/api/admin/platform/sms/test', { phone: `+254${testPhone}` }), onSuccess: () => toast.success('Test SMS sent'), onError: (err) => toast.error(errorMessage(err)) })
  if (em.isLoading || sms.isLoading) return <Loading />
  const d = em.data
  const set = (k: keyof typeof e) => (v: string) => setE((x) => ({ ...x, [k]: v }))
  return (
    <div className="space-y-5">
      <PageHeader title="Email & SMS" subtitle="Enter the details once here. Sign-up, password, payout and receipt messages all use them automatically." />
      {!canEdit && <p className="rounded-xl bg-ink-100 px-3.5 py-2.5 text-[13.5px] text-ink-700">Only a super admin can change these settings.</p>}
      <div className="grid gap-5 xl:grid-cols-2">
        <Card title={<span className="flex items-center gap-2"><Mail className="h-4 w-4 text-gold-600" />Email</span>} action={d?.enabled ? <Badge status="paid">On</Badge> : <Badge status="vacant">Off</Badge>}>
          <div className="space-y-4">
            <Tabs value={e.provider} onChange={(v) => set('provider')(v)} items={[{ value: 'smtp', label: 'Business mailbox (SMTP)' }, { value: 'resend', label: 'Resend API' }]} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Send from (address)"><Input type="email" value={e.fromAddress} onChange={(x) => set('fromAddress')(x.target.value.trim())} disabled={!canEdit} placeholder="no-reply@yourcompany.com" /></Field>
              <Field label="Sender name"><Input value={e.fromName} onChange={(x) => set('fromName')(x.target.value)} disabled={!canEdit} /></Field>
            </div>
            {e.provider === 'smtp' ? (
              <>
                <Field label="Mail provider" optional hint="Fills in the server for you">
                  <Select value="" onChange={(x) => { const p = PRESETS.find((p) => p.host === x.target.value); if (p) setE((v) => ({ ...v, host: p.host, port: String(p.port) })) }} disabled={!canEdit}>
                    <option value="">Choose…</option>{PRESETS.map((p) => <option key={p.host} value={p.host}>{p.label}</option>)}
                  </Select>
                </Field>
                <div className="grid gap-4 sm:grid-cols-[1fr_120px]">
                  <Field label="Mail server"><Input value={e.host} onChange={(x) => set('host')(x.target.value.trim())} disabled={!canEdit} placeholder="smtp.yourprovider.com" /></Field>
                  <Field label="Port"><Select value={e.port} onChange={(x) => set('port')(x.target.value)} disabled={!canEdit}>{['587', '465', '2525', '25'].map((p) => <option key={p}>{p}</option>)}</Select></Field>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Username" hint="Usually the full email address"><Input value={e.username} onChange={(x) => set('username')(x.target.value.trim())} disabled={!canEdit} autoComplete="off" /></Field>
                  <Field label="Password" hint={d?.has.password ? 'Saved — leave blank to keep it' : 'Google and Microsoft need an app password'}><Input type="password" value={e.password} onChange={(x) => set('password')(x.target.value)} disabled={!canEdit} autoComplete="new-password" /></Field>
                </div>
              </>
            ) : (
              <Field label="Resend API key" hint={d?.has.apiKey ? 'Saved — leave blank to keep it' : 'From resend.com → API keys. The sending domain must be verified there.'}><Input type="password" value={e.apiKey} onChange={(x) => set('apiKey')(x.target.value.trim())} disabled={!canEdit} autoComplete="new-password" /></Field>
            )}
            <Field label="Replies go to" optional><Input type="email" value={e.replyTo} onChange={(x) => set('replyTo')(x.target.value.trim())} disabled={!canEdit} placeholder="support@yourcompany.com" /></Field>
            <Field label="Sign-up alerts go to" optional hint="One or more addresses, separated by commas. Leave empty to alert every super admin."><Input value={e.alertTo} onChange={(x) => set('alertTo')(x.target.value)} disabled={!canEdit} placeholder="you@yourcompany.com" autoComplete="off" /></Field>
            {d?.lastCheck && <div className={cls('rounded-xl px-3.5 py-2.5 text-[13px]', d.lastCheck.ok ? 'bg-ok-50 text-ok-700' : 'bg-bad-50 text-bad-700')}>{d.lastCheck.message}<div className="text-[11.5px] opacity-75">{dateTime(d.lastCheck.at)}</div></div>}
            {canEdit && (
              <div className="flex flex-col-reverse gap-2 border-t border-ink-100 pt-4 sm:flex-row sm:justify-end">
                {d?.enabled && <Button variant="secondary" icon={<Power className="h-4 w-4" />} loading={offEmail.isPending} onClick={() => offEmail.mutate()}>Switch off</Button>}
                <Button loading={saveEmail.isPending} disabled={!e.fromAddress} onClick={() => saveEmail.mutate()}>Save & connect</Button>
              </div>
            )}
            {canEdit && d?.fromAddress && (
              <div className="flex flex-col gap-2 rounded-xl border border-ink-200 p-3 sm:flex-row sm:items-end">
                <Field label="Send a test to" className="flex-1"><Input type="email" value={testTo} onChange={(x) => setTestTo(x.target.value)} /></Field>
                <Button variant="secondary" icon={<Send className="h-4 w-4" />} loading={testEmail.isPending} onClick={() => testEmail.mutate()}>Send test</Button>
              </div>
            )}
          </div>
        </Card>

        <div className="space-y-5">
          <Card title={<span className="flex items-center gap-2"><MessageSquare className="h-4 w-4 text-gold-600" />SMS (Africa's Talking)</span>} action={!sms.data?.configured ? <Badge status="vacant">Off</Badge> : !sms.data.health || sms.data.health.state === 'ok' ? <Badge status="paid">{sms.data.sandbox ? 'Sandbox' : 'On'}</Badge> : <Badge status="failed">Not working</Badge>}>
            {sms.data?.health && sms.data.health.state !== 'ok' && (
              <div className="mb-4 rounded-xl bg-bad-50 px-3.5 py-3 text-[13.5px] text-bad-700">
                <b>No SMS is going out.</b> {sms.data.health.reason}.
                {sms.data.health.state === 'refused' && <> Sign in to Africa's Talking, open your app, go to Settings → API Key, create a new key and paste it below with the app's username.</>}
                {sms.data.health.state === 'no_credit' && <> Top up the account to start sending again.</>}
              </div>
            )}
            {sms.data?.health?.state === 'ok' && sms.data.health.balance && <p className="mb-2 text-[13.5px] text-ink-700">Credit left: <b className="num">{sms.data.health.balance}</b></p>}
            <p className="mb-4 text-[13px] text-ink-600">{sms.data?.source === 'console' ? 'Using the account saved here.' : 'Using the account built into the server. Save one here to switch to it.'}</p>
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="App username"><Input value={s.username} onChange={(x) => setS({ ...s, username: x.target.value.trim() })} disabled={!canEdit} autoComplete="off" /></Field>
                <Field label="Sender ID" optional hint="Approved name, e.g. FPESA"><Input value={s.senderId} onChange={(x) => setS({ ...s, senderId: x.target.value.slice(0, 11) })} disabled={!canEdit} /></Field>
              </div>
              <Field label="API key" hint={sms.data?.source === 'console' ? 'Saved — leave blank to keep it' : undefined}><Input type="password" value={s.apiKey} onChange={(x) => setS({ ...s, apiKey: x.target.value.trim() })} disabled={!canEdit} autoComplete="new-password" /></Field>
              {canEdit && <div className="flex justify-end"><Button loading={saveSms.isPending} disabled={!s.username || (sms.data?.source !== 'console' && !s.apiKey)} onClick={() => saveSms.mutate()}>Check & save</Button></div>}
              {canEdit && sms.data?.configured && (
                <div className="flex flex-col gap-2 rounded-xl border border-ink-200 p-3 sm:flex-row sm:items-end">
                  <Field label="Send a test SMS to" className="flex-1"><PhoneInput value={testPhone} onChange={setTestPhone} /></Field>
                  <Button variant="secondary" icon={<Smartphone className="h-4 w-4" />} loading={testSms.isPending} disabled={!!phoneError(testPhone)} onClick={() => testSms.mutate()}>Send test</Button>
                </div>
              )}
            </div>
          </Card>
          <Card title="What gets sent">
            <ul className="space-y-2 text-[13.5px] text-ink-700">
              <li><b>Email:</b> sign-in and sign-up codes · welcome with the full guide · new agent alert to you · owner statements · password changed or reset · sign-in email changed (to both addresses) · payout bank changed · account locked · reset codes</li>
              <li><b>SMS:</b> payment receipts to tenants · rent reminders · reset codes · payout bank or phone changed</li>
              <li className="text-ink-500">If a code cannot be emailed it is texted instead. While email is off, people sign in with the password alone and other messages are skipped.</li>
            </ul>
          </Card>
        </div>
      </div>
    </div>
  )
}

/** Where sign-in and reset codes go when email cannot deliver them. */
function PhoneCard() {
  const qc = useQueryClient()
  const me = useQuery({ queryKey: ['me'], queryFn: () => get<{ phone: string | null }>('/api/auth/me') })
  const [phone, setPhone] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: () => api.patch('/api/auth/change-phone', { phone: `+254${phone}`, password }),
    onSuccess: () => { toast.success('Phone saved'); setPhone(''); setPassword(''); setError(null); qc.invalidateQueries({ queryKey: ['me'] }) },
    onError: (e) => setError(errorMessage(e)),
  })
  const current = me.data?.phone
  return (
    <Card title={<span className="flex items-center gap-2"><Smartphone className="h-4 w-4 text-gold-600" />Phone for codes</span>}>
      <div className="space-y-4">
        <p className="text-[13.5px] text-ink-600">{me.isLoading ? 'Loading…' : current ? `Codes can be texted to ${current}.` : 'No phone saved. Add one so you can still get sign-in and reset codes if email stops working.'}</p>
        <Field label={current ? 'New phone number' : 'Phone number'}><PhoneInput value={phone} onChange={setPhone} /></Field>
        <Field label="Your password"><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        {error && <Err text={error} />}
        <div className="flex justify-end"><Button variant="secondary" loading={save.isPending} onClick={() => {
          const pe = phoneError(phone); if (pe) return setError(pe)
          if (!password) return setError('Enter your password to confirm')
          save.mutate()
        }}>Save phone</Button></div>
      </div>
    </Card>
  )
}

// ── My account ────────────────────────────────────────────────────────────

export function AccountPage() {
  const nav = useNavigate()
  const { user, setAuth } = useAuth()
  const forced = !!user?.mustChangePassword
  const [pw, setPw] = useState({ current: '', next: '', again: '' })
  const [em, setEm] = useState({ email: '', password: '' })
  const [pwErr, setPwErr] = useState<string | null>(null)
  const [emErr, setEmErr] = useState<string | null>(null)
  const [emCode, setEmCode] = useState<CodeRequired | null>(null)
  const signedIn = (d: { accessToken: string; user: SessionUser }) => setAuth(d.user, d.accessToken)
  const changePw = useMutation({
    mutationFn: () => api.patch<{ data: { accessToken: string; user: SessionUser } }>('/api/auth/change-password', { currentPassword: pw.current, newPassword: pw.next }),
    onSuccess: (r) => { signedIn(r.data.data); setPw({ current: '', next: '', again: '' }); toast.success('Password changed — other devices were signed out'); if (forced) nav('/', { replace: true }) },
    onError: (e) => setPwErr(errorMessage(e)),
  })
  const changeEm = useMutation({
    mutationFn: () => api.patch<{ data: AuthResult | CodeRequired }>('/api/auth/change-email', { email: em.email.trim(), password: em.password }),
    onSuccess: (r) => (needsCode(r.data.data) ? setEmCode(r.data.data) : emailChanged(r.data.data)),
    onError: (e) => setEmErr(errorMessage(e)),
  })
  const emailChanged = (d: AuthResult) => { signedIn(d); setEmCode(null); setEm({ email: '', password: '' }); toast.success('Email changed — sign in with the new one from now on') }
  const strong = (p: string) => p.length >= 10 && /[A-Za-z]/.test(p) && /\d/.test(p)
  const submitPw = () => {
    setPwErr(null)
    if (!forced && !pw.current) return setPwErr('Enter your current password')
    if (!strong(pw.next)) return setPwErr('Use at least 10 characters, with letters and numbers')
    if (pw.next !== pw.again) return setPwErr('The two new passwords do not match')
    changePw.mutate()
  }
  const submitEm = () => {
    setEmErr(null)
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(em.email.trim())) return setEmErr('Enter a valid email')
    if (!em.password) return setEmErr('Enter your password to confirm')
    changeEm.mutate()
  }
  return (
    <div className="space-y-5">
      <PageHeader title="My account" subtitle={`Signed in as ${user?.email ?? ''} · ${user?.role === 'super_admin' ? 'Super admin' : 'Admin'}`} />
      {forced && (
        <div className="flex gap-3 rounded-2xl bg-ink-900 p-4 text-white shadow-pop">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-gold-400" />
          <div><div className="font-bold">Choose your own password</div><div className="text-[13.5px] text-ink-300">You signed in with a temporary password. Change it to open the rest of the console. You can change the email too.</div></div>
        </div>
      )}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title={<span className="flex items-center gap-2"><KeyRound className="h-4 w-4 text-gold-600" />Password</span>}>
          <div className="space-y-4">
            {!forced && <Field label="Current password"><Input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>}
            <Field label="New password" hint="At least 10 characters, letters and numbers"><Input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Field>
            <Field label="New password again"><Input type="password" autoComplete="new-password" value={pw.again} onChange={(e) => setPw({ ...pw, again: e.target.value })} /></Field>
            {pwErr && <Err text={pwErr} />}
            <div className="flex justify-end"><Button loading={changePw.isPending} onClick={submitPw}>Change password</Button></div>
          </div>
        </Card>
        <Card title={<span className="flex items-center gap-2"><Mail className="h-4 w-4 text-gold-600" />Sign-in email</span>}>
          {emCode ? <CodeStep key={emCode.ticket} start={emCode} action="Change email" onDone={emailChanged} backLabel="Cancel" onBack={() => setEmCode(null)} onRestart={(m) => { setEmCode(null); setEmErr(m) }} /> : <div className="space-y-4">
            <Field label="New email"><Input type="email" autoComplete="email" value={em.email} onChange={(e) => setEm({ ...em, email: e.target.value })} /></Field>
            <Field label="Your password"><Input type="password" autoComplete="current-password" value={em.password} onChange={(e) => setEm({ ...em, password: e.target.value })} /></Field>
            {emErr && <Err text={emErr} />}
            <div className="flex justify-end"><Button variant="secondary" loading={changeEm.isPending} onClick={submitEm}>Change email</Button></div>
          </div>}
        </Card>
        {!forced && <PhoneCard />}
      </div>
      {!forced && <Link to="/" className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-ink-700">Back to the dashboard <ArrowRight className="h-4 w-4" /></Link>}
      <p className="text-[12.5px] text-ink-500">Admin sessions last 12 hours. Changing the password or email signs out every other device. {num(6)} wrong passwords in a row lock the account for 15 minutes.</p>
    </div>
  )
}

function Err({ text }: { text: string }) {
  return <div className="flex gap-2 rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{text}</div>
}
