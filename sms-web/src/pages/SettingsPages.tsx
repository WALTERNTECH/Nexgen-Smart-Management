import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { Bell, CheckCircle2, KeyRound, Landmark, Mail, RotateCcw, Send, ShieldCheck, Trash2, XCircle } from 'lucide-react'
import { api, errorMessage, get, post } from '../lib/api'
import type { ReminderGroup, ReminderLog, ReminderPreview } from '../lib/types'
import { useBanks, useProfile, useProperties } from '../lib/queries'
import { useAuth, type SessionUser } from '../lib/auth'
import { cls, dateTime, kes, localDigits } from '../lib/format'
import { Button, Card, Empty, Field, Input, Loading, Modal, PageHeader, PhoneInput, Select, Tabs, Textarea, phoneError } from '../components/ui'
import { InstallButton } from '../components/InstallButton'
import { CodeStep, needsCode, type AuthResult, type CodeRequired } from '../components/CodeStep'

const DEFAULT_TEMPLATE = 'Dear [First Name], we have not received your rent for [Month] for [Unit Number], [Property Name]. Amount due: [Amount Due][Arrears Note]. Pay by M-Pesa or bank app: Paybill [Paybill], Account [Account], or tap [Pay Link]'
const DEFAULT_PARTIAL = 'Dear [First Name], thank you for your payment of [Amount Paid] for [Unit Number], [Property Name]. Your remaining balance is [Amount Due]. Pay by M-Pesa or bank app: Paybill [Paybill], Account [Account], or tap [Pay Link]'
const SAMPLE: Record<string, string> = {
  '[Tenant Name]': 'Jane Wanjiru', '[First Name]': 'Jane', '[Unit Number]': 'A4', '[Property Name]': 'Sunrise Court', '[Amount Due]': 'KES 12,500', '[Balance]': 'KES 12,500',
  '[Amount Paid]': 'KES 5,000', '[Arrears Note]': ' (including KES 2,000 from earlier months)', '[Arrears]': 'KES 2,000', '[Month Charge]': 'KES 10,500', '[Rent]': 'KES 10,500',
  '[Month]': 'December 2026', '[Paybill]': '000000', '[Account]': 'SU42A4', '[Pay Link]': 'https://ineac.co/pay/SU42A4-k7mq2xhd',
}
const fillSample = (t: string) => t.replace(/\[[A-Za-z ]+\]/g, (m) => SAMPLE[m] ?? m).replace(/KES KES/g, 'KES')

// ── Reminders ─────────────────────────────────────────────────────────────

export function RemindersPage() {
  const qc = useQueryClient()
  const profile = useProfile()
  const [status, setStatus] = useState<'' | 'delivered' | 'failed'>('')
  const [compose, setCompose] = useState(false)
  const logs = useQuery({ queryKey: ['reminder-logs', status], queryFn: () => get<ReminderLog[]>('/api/reminders/logs', { status: status || undefined }) })
  const retry = useMutation({
    mutationFn: (id: string) => post(`/api/reminders/retry/${id}`),
    onSuccess: () => { toast.success('Sent again'); qc.invalidateQueries({ queryKey: ['reminder-logs'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/api/reminders/logs/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['reminder-logs'] }),
  })
  const sched = profile.data?.agent.reminder_schedule
  return (
    <div>
      <PageHeader title="Reminders" subtitle={sched ? `Tenants who owe get an SMS automatically on the ${sched.day1}, ${sched.day2} and ${sched.day3} of each month, each with their own figures and a link to pay.${sched.before ? ` The first nudge goes ${sched.before} day${sched.before === 1 ? '' : 's'} before rent is due.` : ''}` : 'SMS reminders to tenants who owe.'}
        actions={<Button icon={<Send className="h-4 w-4" />} onClick={() => setCompose(true)}>Send reminders</Button>} />
      <div className="mb-4"><Tabs value={status} onChange={setStatus} items={[{ value: '', label: 'All' }, { value: 'delivered', label: 'Sent' }, { value: 'failed', label: 'Failed' }]} /></div>
      {logs.isLoading ? <Loading /> : !logs.data?.length ? (
        <div className="card"><Empty icon={<Bell className="h-5 w-5" />} title="No reminders yet" text="Reminders you send, and the automatic ones, show here." /></div>
      ) : (
        <div className="card divide-y divide-ink-100 p-0">
          {logs.data.map((l) => (
            <div key={l.id} className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between sm:px-5">
              <div className="min-w-0">
                <div className="flex items-center gap-2"><span className="font-semibold">{l.tenant?.full_name ?? 'Tenant'}</span><span className="text-[12.5px] text-ink-500">{l.unit?.unit_number}</span>
                  {l.status === 'delivered' ? <CheckCircle2 className="h-4 w-4 text-ok-600" /> : l.status === 'failed' ? <XCircle className="h-4 w-4 text-bad-600" /> : null}</div>
                <p className="mt-0.5 line-clamp-2 text-[13px] text-ink-600">{l.message_body}</p>
                {l.error_message && <p className="text-[12.5px] text-bad-700">{l.error_message}</p>}
                <p className="text-[12px] text-ink-400">{dateTime(l.created_at)} · {l.triggered_by === 'auto' ? 'Automatic' : 'Sent by you'}</p>
              </div>
              <div className="flex shrink-0 gap-1.5">
                {l.status === 'failed' && <Button size="sm" variant="secondary" icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => retry.mutate(l.id)}>Retry</Button>}
                <button onClick={() => remove.mutate(l.id)} className="rounded-lg p-2 text-ink-400 hover:bg-ink-100 hover:text-bad-600" aria-label="Delete"><Trash2 className="h-4 w-4" /></button>
              </div>
            </div>
          ))}
        </div>
      )}
      <ComposeReminders open={compose} onClose={() => setCompose(false)} />
    </div>
  )
}

const GROUPS: Array<{ value: ReminderGroup; label: string; text: string }> = [
  { value: 'unpaid', label: 'Not paid at all', text: 'Tenants who have paid nothing towards this month.' },
  { value: 'partial', label: 'Part paid', text: 'Tenants who paid some of it: thanked for what they paid and told the balance left.' },
  { value: 'owing', label: 'Everyone who owes', text: 'Both groups, each with the message that fits them.' },
]

/** Pick a group, see each tenant's own message, untick anyone, send. */
function ComposeReminders({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const properties = useProperties()
  const [group, setGroup] = useState<ReminderGroup>('unpaid')
  const [propertyId, setPropertyId] = useState('')
  const [off, setOff] = useState<Set<string>>(new Set())
  const [shown, setShown] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ sent: number; failed: number; left: number } | null>(null)
  const preview = useQuery({
    queryKey: ['reminder-preview', group, propertyId],
    queryFn: () => get<ReminderPreview>('/api/reminders/preview', { group, propertyId: propertyId || undefined }),
    enabled: open, staleTime: 0,
  })
  useEffect(() => { setOff(new Set()); setShown(null) }, [group, propertyId])
  useEffect(() => { if (open) { setProgress(null); setOff(new Set()) } }, [open])

  const list = preview.data?.tenants ?? []
  const chosen = list.filter((t) => !off.has(t.tenant_id) && !t.reminded_today)
  const toggle = (id: string) => setOff((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const send = useMutation({
    mutationFn: async () => {
      const ids = chosen.map((t) => t.tenant_id)
      let sent = 0, failed = 0
      setProgress({ sent, failed, left: ids.length })
      // Big lists go out in batches the server can finish within its time limit
      for (let i = 0; i < ids.length; i += 150) {
        const r = await post<{ sent: number; failed: number }>('/api/reminders/bulk', { group, propertyId: propertyId || undefined, tenantIds: ids.slice(i, i + 150), limit: 150 })
        sent += r.sent; failed += r.failed
        setProgress({ sent, failed, left: Math.max(0, ids.length - i - 150) })
      }
      return { sent, failed }
    },
    onSuccess: (r) => {
      toast.success(`${r.sent} reminder${r.sent === 1 ? '' : 's'} sent${r.failed ? `, ${r.failed} failed` : ''}`)
      qc.invalidateQueries({ queryKey: ['reminder-logs'] }); qc.invalidateQueries({ queryKey: ['reminder-preview'] })
      onClose()
    },
    onError: (e) => { toast.error(errorMessage(e)); qc.invalidateQueries({ queryKey: ['reminder-logs'] }); qc.invalidateQueries({ queryKey: ['reminder-preview'] }) },
  })
  const c = preview.data?.counts
  return (
    <Modal open={open} onClose={() => !send.isPending && onClose()} size="xl" title="Send rent reminders"
      subtitle="Each tenant gets a message with their own balance, what they have paid, and how to pay."
      footer={<>
        <Button variant="secondary" onClick={onClose} disabled={send.isPending}>Cancel</Button>
        <Button icon={<Send className="h-4 w-4" />} loading={send.isPending} disabled={!chosen.length} onClick={() => send.mutate()}>
          {send.isPending && progress ? `Sending… ${progress.sent + progress.failed} done` : `Send to ${chosen.length} tenant${chosen.length === 1 ? '' : 's'}`}
        </Button>
      </>}>
      <div className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-3">
          {GROUPS.map((g) => {
            const n = c ? (g.value === 'unpaid' ? c.unpaid : g.value === 'partial' ? c.partial : c.unpaid + c.partial) : null
            return (
              <button key={g.value} onClick={() => setGroup(g.value)}
                className={cls('rounded-xl border p-3 text-left transition', group === g.value ? 'border-ink-900 bg-ink-900 text-white shadow-btn' : 'border-ink-200 bg-white hover:border-ink-400')}>
                <div className="text-[14px] font-bold">{g.label}{group === g.value && n !== null ? ` · ${n}` : ''}</div>
                <div className={cls('mt-0.5 text-[12.5px] leading-snug', group === g.value ? 'text-ink-300' : 'text-ink-500')}>{g.text}</div>
              </button>
            )
          })}
        </div>
        <Select value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
          <option value="">All properties</option>
          {properties.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        {preview.isLoading ? <Loading label="Working out each tenant’s balance…" /> : preview.isError ? <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{errorMessage(preview.error)}</div> : !list.length ? (
          <Empty icon={<CheckCircle2 className="h-5 w-5" />} title="Nobody in this group" text="No tenant matches — nobody to remind." />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-ink-600">
              <span>{chosen.length} of {list.length} selected{c?.reminded_today ? ` · ${c.reminded_today} already reminded today (skipped)` : ''}</span>
              <span className="flex gap-3">
                <button className="font-semibold text-ink-900 hover:underline" onClick={() => setOff(new Set())}>Select all</button>
                <button className="font-semibold text-ink-900 hover:underline" onClick={() => setOff(new Set(list.map((t) => t.tenant_id)))}>Clear</button>
              </span>
            </div>
            <ul className="max-h-[46vh] divide-y divide-ink-100 overflow-y-auto rounded-xl border border-ink-200">
              {list.map((t) => (
                <li key={t.tenant_id} className={cls('px-3 py-2.5', t.reminded_today && 'opacity-55')}>
                  <div className="flex items-center gap-3">
                    <input type="checkbox" className="h-4 w-4 shrink-0 accent-ink-900" disabled={t.reminded_today} checked={!t.reminded_today && !off.has(t.tenant_id)} onChange={() => toggle(t.tenant_id)} aria-label={`Remind ${t.name}`} />
                    <button className="min-w-0 flex-1 text-left" onClick={() => setShown(shown === t.tenant_id ? null : t.tenant_id)}>
                      <div className="flex flex-wrap items-center gap-x-2">
                        <span className="font-semibold text-ink-900">{t.name}</span>
                        <span className="text-[12.5px] text-ink-500">{t.property} · {t.unit}</span>
                        <span className={cls('chip', t.status === 'partial' ? 'bg-warn-50 text-warn-700' : 'bg-bad-50 text-bad-700')}>{t.status === 'partial' ? 'Part paid' : 'Not paid'}</span>
                        {t.reminded_today && <span className="chip bg-ink-100 text-ink-600">Reminded today</span>}
                      </div>
                      <div className="num text-[12.5px] text-ink-600">Owes {kes(t.balance)}{t.paid > 0 ? ` · paid ${kes(t.paid)}` : ''}{t.arrears > 0 ? ` · includes ${kes(t.arrears)} from before` : ''}</div>
                    </button>
                  </div>
                  {shown === t.tenant_id && <p className="ml-7 mt-2 rounded-lg bg-ink-50 p-2.5 text-[13px] text-ink-700">{t.message}</p>}
                </li>
              ))}
            </ul>
            <p className="text-[12.5px] text-ink-500">Tap a tenant to read their exact message. Change the wording in Settings → Rent reminders.</p>
          </>
        )}
      </div>
    </Modal>
  )
}

// ── Settings ──────────────────────────────────────────────────────────────

export function SettingsPage() {
  const qc = useQueryClient()
  const profile = useProfile()
  const banks = useBanks()
  const p = profile.data
  const [form, setForm] = useState({
    full_name: '', phone: '', business_name: '', office_location: '', id_number: '', kra_pin: '',
    payout_bank: '', payout_paybill: '', payout_account: '', payout_account_name: '',
    before: '0', day1: '1', day2: '5', day3: '10', template: '', partial: '', agent_fee_percent: '10', report_auto_send_day: '5',
  })
  const [pw, setPw] = useState({ current: '', next: '', again: '' })
  const [mail, setMail] = useState({ email: '', password: '' })
  // Changes to where the rent goes, or the phone that gets reset codes, need the password
  const [confirmFor, setConfirmFor] = useState<Record<string, unknown> | null>(null)
  const [confirmPw, setConfirmPw] = useState('')
  const { user, setAuth } = useAuth()
  const forced = !!user?.mustChangePassword
  useEffect(() => {
    if (!p) return
    const a = p.agent
    setForm({
      full_name: p.full_name, phone: localDigits(p.phone), business_name: a.business_name ?? '', office_location: a.office_location ?? '',
      id_number: a.id_number ?? '', kra_pin: a.kra_pin ?? '',
      payout_bank: a.payout_bank ?? '', payout_paybill: a.payout_paybill ?? '', payout_account: a.payout_account ?? '', payout_account_name: a.payout_account_name ?? '',
      before: String(a.reminder_schedule?.before ?? 0), day1: String(a.reminder_schedule?.day1 ?? 1), day2: String(a.reminder_schedule?.day2 ?? 7), day3: String(a.reminder_schedule?.day3 ?? 15),
      template: a.reminder_template_sms ?? '', partial: a.reminder_template_partial ?? '', agent_fee_percent: String(a.agent_fee_percent ?? 10), report_auto_send_day: String(a.report_auto_send_day ?? 5),
    })
  }, [p])
  useEffect(() => {
    const id = location.hash.slice(1)
    if (['payout', 'account', 'password'].includes(id)) setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }), 300)
  }, [p])

  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }))
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch('/api/agents/profile', body),
    onSuccess: () => { toast.success('Saved'); setConfirmFor(null); setConfirmPw(''); qc.invalidateQueries({ queryKey: ['profile'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  type Session = { data: { accessToken: string; user: SessionUser } }
  const changePw = useMutation({
    mutationFn: () => api.patch<Session>('/api/auth/change-password', { currentPassword: pw.current, newPassword: pw.next }),
    onSuccess: (r) => { setAuth(r.data.data.user, r.data.data.accessToken); toast.success('Password changed — other devices were signed out'); setPw({ current: '', next: '', again: '' }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const [mailCode, setMailCode] = useState<CodeRequired | null>(null)
  const mailChanged = (d: AuthResult) => { setAuth(d.user, d.accessToken); setMailCode(null); toast.success('Email changed — use it to sign in from now on'); setMail({ email: '', password: '' }); qc.invalidateQueries({ queryKey: ['profile'] }) }
  const changeMail = useMutation({
    mutationFn: () => api.patch<{ data: AuthResult | CodeRequired }>('/api/auth/change-email', { email: mail.email.trim(), password: mail.password }),
    onSuccess: (r) => (needsCode(r.data.data) ? setMailCode(r.data.data) : mailChanged(r.data.data)),
    onError: (e) => toast.error(errorMessage(e)),
  })
  const pwProblem = !forced && !pw.current ? 'Enter your current password' : pw.next.length < 8 ? 'The new password needs at least 8 characters' : pw.next !== pw.again ? 'The two new passwords do not match' : null

  if (profile.isLoading || !p) return <Loading />
  const bank = banks.data?.find((b) => b.code === form.payout_bank)
  const days = Array.from({ length: 28 }, (_, i) => i + 1)

  return (
    <div>
      <PageHeader title="Settings" subtitle={p.email} />
      {forced && (
        <div className="mb-5 flex gap-3 rounded-2xl bg-ink-900 p-4 text-white shadow-pop">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-gold-400" />
          <div><div className="font-bold">Choose a new password</div><div className="text-[13.5px] text-ink-300">Your password was reset by the FPESA administrator. Set your own below to carry on.</div></div>
        </div>
      )}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Profile & business">
          <div className="space-y-4">
            <Field label="Your full name"><Input value={form.full_name} onChange={(e) => set('full_name')(e.target.value)} /></Field>
            <Field label="Phone number" error={form.phone && phoneError(form.phone) ? phoneError(form.phone) : null}><PhoneInput value={form.phone} onChange={set('phone')} /></Field>
            <Field label="Agency / business name"><Input value={form.business_name} onChange={(e) => set('business_name')(e.target.value)} /></Field>
            <Field label="Office location"><Input value={form.office_location} onChange={(e) => set('office_location')(e.target.value)} /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="National ID number"><Input inputMode="numeric" value={form.id_number} onChange={(e) => set('id_number')(e.target.value.replace(/\D/g, '').slice(0, 10))} /></Field>
              <Field label="KRA PIN" optional><Input value={form.kra_pin} onChange={(e) => set('kra_pin')(e.target.value.toUpperCase().slice(0, 11))} /></Field>
            </div>
            <div className="flex justify-end">
              <Button loading={save.isPending} onClick={() => {
                const pe = phoneError(form.phone); if (pe) return toast.error(pe)
                const body = { full_name: form.full_name, phone: `+254${form.phone}`, business_name: form.business_name, office_location: form.office_location, id_number: form.id_number || null, kra_pin: form.kra_pin || null }
                if (body.phone !== p.phone) setConfirmFor(body)
                else save.mutate(body)
              }}>Save profile</Button>
            </div>
          </div>
        </Card>

        <div id="payout" className="scroll-mt-24">
          <Card title={<span className="flex items-center gap-2"><Landmark className="h-4 w-4 text-gold-600" />Payout account</span>}>
            <div className="space-y-4">
              <p className="text-[13.5px] text-ink-600">Rent paid to the FPESA paybill is recorded and sent here automatically, less the charges in the <a className="font-semibold text-ink-900 underline" href="/terms" target="_blank" rel="noreferrer">terms</a>.</p>
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Where payouts go">
                  {([['bank', 'Bank account'], ['mpesa', 'M-Pesa number']] as const).map(([k, label]) => {
                    const on = k === 'mpesa' ? form.payout_bank === 'mpesa' : form.payout_bank !== 'mpesa'
                    return (
                      <button key={k} type="button" role="radio" aria-checked={on}
                        onClick={() => set('payout_bank')(k === 'mpesa' ? 'mpesa' : form.payout_bank === 'mpesa' ? '' : form.payout_bank)}
                        className={cls('rounded-xl border px-3 py-2.5 text-[13.5px] font-semibold transition', on ? 'border-ink-900 bg-ink-900 text-white' : 'border-ink-200 bg-white text-ink-700 hover:border-ink-400')}>
                        {label}
                      </button>
                    )
                  })}
                </div>
              {form.payout_bank !== 'mpesa' && <Field label="Bank">
                <Select value={form.payout_bank} onChange={(e) => set('payout_bank')(e.target.value)}>
                  <option value="">Choose your bank</option>
                  {banks.data?.filter((b) => b.code !== 'mpesa').map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
                  <option value="other">Other bank (enter paybill)</option>
                </Select>
              </Field>}
              {form.payout_bank === 'other' && <Field label="Bank paybill number"><Input inputMode="numeric" value={form.payout_paybill} onChange={(e) => set('payout_paybill')(e.target.value.replace(/\D/g, '').slice(0, 7))} /></Field>}
              {form.payout_bank === 'mpesa'
                ? <Field label="M-Pesa number" hint="Rent payouts are sent straight to this number"><Input inputMode="tel" placeholder="0712 345 678" value={form.payout_account} onChange={(e) => set('payout_account')(e.target.value.replace(/\s/g, '').slice(0, 15))} /></Field>
                : <Field label="Account number" hint={bank ? `Sent via ${bank.name} paybill ${bank.paybill}` : 'Up to 13 characters'} error={form.payout_account.length > 13 ? 'M-Pesa can pay account numbers of up to 13 characters — use another account of yours' : undefined}><Input value={form.payout_account} invalid={form.payout_account.length > 13} onChange={(e) => set('payout_account')(e.target.value.replace(/\s/g, '').slice(0, 30))} /></Field>}
              <Field label="Account name"><Input value={form.payout_account_name} onChange={(e) => set('payout_account_name')(e.target.value)} /></Field>
              <div className="flex justify-end">
                <Button loading={save.isPending && !confirmFor} onClick={() => {
                  const body = { payout_bank: form.payout_bank, payout_paybill: form.payout_bank === 'other' ? form.payout_paybill : undefined, payout_account: form.payout_account, payout_account_name: form.payout_account_name }
                  const moved = form.payout_account !== (p.agent.payout_account ?? '') || form.payout_bank !== (p.agent.payout_bank ?? '') || (form.payout_bank === 'other' && form.payout_paybill !== (p.agent.payout_paybill ?? ''))
                  if (moved) setConfirmFor(body)
                  else save.mutate(body)
                }}>Save payout account</Button>
              </div>
            </div>
          </Card>
        </div>

        <Card title="Rent reminders (SMS)">
          <div className="space-y-4">
            <Field label="Before rent is due" hint={form.before === '0' ? 'Off. No text goes out until rent is owed.' : 'Only tenants who have not paid for that month get it. The due day is set on each property.'}>
              <Select value={form.before} onChange={(e) => set('before')(e.target.value)}><option value="0">Off</option>{[1, 2, 3, 5, 7].map((d) => <option key={d} value={d}>{d} day{d === 1 ? '' : 's'} before</option>)}</Select>
            </Field>
            <p className="text-[13.5px] text-ink-600">Tenants with a balance are reminded automatically on these days.</p>
            <div className="grid grid-cols-3 gap-3">
              {(['day1', 'day2', 'day3'] as const).map((k, i) => (
                <Field key={k} label={['First', 'Second', 'Third'][i]}>
                  <Select value={form[k]} onChange={(e) => set(k)(e.target.value)}>{days.map((d) => <option key={d} value={d}>Day {d}</option>)}</Select>
                </Field>
              ))}
            </div>
            <Field label="To tenants who have not paid at all" hint="Leave empty to use the standard wording shown.">
              <Textarea value={form.template} onChange={(e) => set('template')(e.target.value.slice(0, 480))} placeholder={DEFAULT_TEMPLATE} />
            </Field>
            <div className="rounded-xl bg-ink-50 p-3 text-[13px] text-ink-700"><div className="mb-1 text-[11.5px] font-semibold uppercase tracking-wide text-ink-500">Example</div>{fillSample(form.template || DEFAULT_TEMPLATE)}</div>
            <Field label="To tenants who paid part" hint="Leave empty to use the standard wording shown.">
              <Textarea value={form.partial} onChange={(e) => set('partial')(e.target.value.slice(0, 480))} placeholder={DEFAULT_PARTIAL} />
            </Field>
            <div className="rounded-xl bg-ink-50 p-3 text-[13px] text-ink-700"><div className="mb-1 text-[11.5px] font-semibold uppercase tracking-wide text-ink-500">Example</div>{fillSample(form.partial || DEFAULT_PARTIAL)}</div>
            <p className="text-[12.5px] text-ink-500">Fields filled in for each tenant: [First Name] [Tenant Name] [Unit Number] [Property Name] [Amount Due] [Amount Paid] [Arrears Note] [Month] [Month Charge] [Paybill] [Account] [Pay Link]</p>
            <div className="flex justify-end">
              <Button loading={save.isPending} onClick={() => save.mutate({ reminder_schedule: { day1: Number(form.day1), day2: Number(form.day2), day3: Number(form.day3), before: Number(form.before), channels: ['sms'] }, reminder_template_sms: form.template || null, reminder_template_partial: form.partial || null })}>Save reminders</Button>
            </div>
          </div>
        </Card>

        <Card title="Owner statements & fees">
          <div className="space-y-4">
            <Field label="Your management fee" hint="Shown and deducted on owner statements">
              <div className="flex items-center gap-2"><Input inputMode="decimal" className="w-28" value={form.agent_fee_percent} onChange={(e) => set('agent_fee_percent')(e.target.value.replace(/[^\d.]/g, '').slice(0, 5))} /><span className="text-[14px] text-ink-600">% of rent collected</span></div>
            </Field>
            <Field label="Send owner statements on">
              <Select value={form.report_auto_send_day} onChange={(e) => set('report_auto_send_day')(e.target.value)}>{days.map((d) => <option key={d} value={d}>Day {d} of the following month</option>)}</Select>
            </Field>
            <div className="flex justify-end">
              <Button loading={save.isPending} onClick={() => save.mutate({ agent_fee_percent: Number(form.agent_fee_percent), report_auto_send_day: Number(form.report_auto_send_day) })}>Save</Button>
            </div>
          </div>
        </Card>

        <div id="account" className="scroll-mt-24">
          <Card title={<span className="flex items-center gap-2"><Mail className="h-4 w-4 text-gold-600" />Sign-in email</span>}>
            {mailCode ? <CodeStep key={mailCode.ticket} start={mailCode} action="Change email" onDone={mailChanged} backLabel="Cancel" onBack={() => setMailCode(null)} onRestart={(m) => { setMailCode(null); toast.error(m) }} /> : <div className="space-y-4">
              <p className="text-[13.5px] text-ink-600">You sign in with <b className="text-ink-900">{p.email}</b>. Account emails go here too.</p>
              <Field label="New email"><Input type="email" autoComplete="email" value={mail.email} onChange={(e) => setMail({ ...mail, email: e.target.value })} placeholder="you@agency.co.ke" /></Field>
              <Field label="Your password"><Input type="password" autoComplete="current-password" value={mail.password} onChange={(e) => setMail({ ...mail, password: e.target.value })} /></Field>
              <div className="flex justify-end"><Button variant="secondary" loading={changeMail.isPending} disabled={!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(mail.email.trim()) || !mail.password} onClick={() => changeMail.mutate()}>Change email</Button></div>
            </div>}
          </Card>
        </div>

        <div id="password" className="scroll-mt-24">
          <Card title={<span className="flex items-center gap-2"><KeyRound className="h-4 w-4 text-gold-600" />Password</span>}>
            <div className="space-y-4">
              {!forced && <Field label="Current password"><Input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>}
              <Field label="New password" hint="At least 8 characters"><Input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Field>
              <Field label="New password again"><Input type="password" autoComplete="new-password" value={pw.again} onChange={(e) => setPw({ ...pw, again: e.target.value })} /></Field>
              {pw.again && pwProblem && <p className="text-[12.5px] text-bad-700">{pwProblem}</p>}
              <div className="flex justify-end"><Button variant={forced ? 'primary' : 'secondary'} loading={changePw.isPending} disabled={!!pwProblem} onClick={() => changePw.mutate()}>Change password</Button></div>
              <p className="text-[12.5px] text-ink-500">Changing it signs you out on every other phone and computer.</p>
            </div>
          </Card>
        </div>

        <Card title="App">
          <p className="mb-3 text-[13.5px] text-ink-600">Install FPESA MarketSync on your phone or computer for one-tap access, full screen.</p>
          <InstallButton variant="button" />
          <p className="mt-3 text-[12.5px] text-ink-500">Already installed, or your browser doesn't support installing? Use your browser menu → “Install app” / “Add to Home Screen”.</p>
        </Card>
      </div>
      <Modal open={!!confirmFor} onClose={() => { setConfirmFor(null); setConfirmPw('') }} title="Confirm with your password"
        subtitle={confirmFor && 'payout_account' in confirmFor ? 'Rent will be sent to the new bank account. We will text and email you about the change.' : 'This phone gets your reset codes. We will text the old number about the change.'}
        footer={<><Button variant="secondary" onClick={() => { setConfirmFor(null); setConfirmPw('') }}>Cancel</Button><Button loading={save.isPending} disabled={!confirmPw} onClick={() => save.mutate({ ...confirmFor, current_password: confirmPw })}>Confirm</Button></>}>
        <Field label="Your password"><Input type="password" autoComplete="current-password" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} autoFocus onKeyDown={(e) => { if (e.key === 'Enter' && confirmPw) save.mutate({ ...confirmFor, current_password: confirmPw }) }} /></Field>
      </Modal>
    </div>
  )
}


