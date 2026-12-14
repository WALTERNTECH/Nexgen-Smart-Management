import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { Bell, CheckCircle2, Landmark, RotateCcw, Send, Trash2, XCircle } from 'lucide-react'
import { api, errorMessage, get, post } from '../lib/api'
import type { ReminderLog } from '../lib/types'
import { useBanks, useProfile } from '../lib/queries'
import { dateTime, localDigits } from '../lib/format'
import { Button, Card, Confirm, Empty, Field, Input, Loading, PageHeader, PhoneInput, Select, Tabs, Textarea, phoneError } from '../components/ui'
import { InstallButton } from '../components/InstallButton'

const DEFAULT_TEMPLATE = 'Dear [Tenant Name], your rent balance for [Unit Number], [Property Name] is KES [Amount Due]. Pay via M-Pesa Paybill [Paybill], Account [Account]. Thank you.'

// ── Reminders ─────────────────────────────────────────────────────────────

export function RemindersPage() {
  const qc = useQueryClient()
  const profile = useProfile()
  const [status, setStatus] = useState<'' | 'delivered' | 'failed'>('')
  const [confirm, setConfirm] = useState(false)
  const logs = useQuery({ queryKey: ['reminder-logs', status], queryFn: () => get<ReminderLog[]>('/api/reminders/logs', { status: status || undefined }) })
  const bulk = useMutation({
    mutationFn: () => post<{ sent: number; failed: number; skipped: number }>('/api/reminders/bulk'),
    onSuccess: (r) => { setConfirm(false); toast.success(`${r.sent} sent${r.failed ? `, ${r.failed} failed` : ''}${r.skipped ? `, ${r.skipped} skipped (reminded today)` : ''}`); qc.invalidateQueries({ queryKey: ['reminder-logs'] }) },
    onError: (e) => { setConfirm(false); toast.error(errorMessage(e)) },
  })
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
      <PageHeader title="Reminders" subtitle={sched ? `Tenants who owe get an SMS automatically on the ${sched.day1}, ${sched.day2} and ${sched.day3} of each month.` : 'SMS reminders to tenants who owe.'}
        actions={<Button icon={<Send className="h-4 w-4" />} onClick={() => setConfirm(true)}>Remind everyone who owes</Button>} />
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
      <Confirm open={confirm} onClose={() => setConfirm(false)} onConfirm={() => bulk.mutate()} loading={bulk.isPending} confirmLabel="Send reminders"
        title="Send reminders now?" text="Every tenant with a balance gets an SMS with the amount they owe and how to pay. Tenants already reminded today are skipped." />
    </div>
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
    day1: '1', day2: '5', day3: '10', template: '', agent_fee_percent: '10', report_auto_send_day: '5',
  })
  const [pw, setPw] = useState({ current: '', next: '' })
  useEffect(() => {
    if (!p) return
    const a = p.agent
    setForm({
      full_name: p.full_name, phone: localDigits(p.phone), business_name: a.business_name ?? '', office_location: a.office_location ?? '',
      id_number: a.id_number ?? '', kra_pin: a.kra_pin ?? '',
      payout_bank: a.payout_bank ?? '', payout_paybill: a.payout_paybill ?? '', payout_account: a.payout_account ?? '', payout_account_name: a.payout_account_name ?? '',
      day1: String(a.reminder_schedule?.day1 ?? 1), day2: String(a.reminder_schedule?.day2 ?? 7), day3: String(a.reminder_schedule?.day3 ?? 15),
      template: a.reminder_template_sms ?? '', agent_fee_percent: String(a.agent_fee_percent ?? 10), report_auto_send_day: String(a.report_auto_send_day ?? 5),
    })
  }, [p])
  useEffect(() => { if (location.hash === '#payout') setTimeout(() => document.getElementById('payout')?.scrollIntoView({ behavior: 'smooth' }), 300) }, [p])

  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }))
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch('/api/agents/profile', body),
    onSuccess: () => { toast.success('Saved'); qc.invalidateQueries({ queryKey: ['profile'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const changePw = useMutation({
    mutationFn: () => api.patch('/api/auth/change-password', { currentPassword: pw.current, newPassword: pw.next }),
    onSuccess: () => { toast.success('Password changed'); setPw({ current: '', next: '' }) },
    onError: (e) => toast.error(errorMessage(e)),
  })

  if (profile.isLoading || !p) return <Loading />
  const bank = banks.data?.find((b) => b.code === form.payout_bank)
  const days = Array.from({ length: 28 }, (_, i) => i + 1)
  const preview = (form.template || DEFAULT_TEMPLATE).replace('[Tenant Name]', 'Jane Wanjiru').replace('[Unit Number]', 'A4').replace('[Property Name]', 'Sunrise Court')
    .replace('[Amount Due]', '12,500').replace('[Month]', 'this month').replace('[Paybill]', '000000').replace('[Account]', 'SU42A4')

  return (
    <div>
      <PageHeader title="Settings" subtitle={p.email} />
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
                save.mutate({ full_name: form.full_name, phone: `+254${form.phone}`, business_name: form.business_name, office_location: form.office_location, id_number: form.id_number || null, kra_pin: form.kra_pin || null })
              }}>Save profile</Button>
            </div>
          </div>
        </Card>

        <div id="payout" className="scroll-mt-24">
          <Card title={<span className="flex items-center gap-2"><Landmark className="h-4 w-4 text-gold-600" />Payout bank account</span>}>
            <div className="space-y-4">
              <p className="text-[13.5px] text-ink-600">Rent paid to the NEXGEN paybill is recorded, the {Number(p.agent.platform_fee_percent ?? 0.5)}% platform fee kept, and the rest sent here automatically.</p>
              <Field label="Bank">
                <Select value={form.payout_bank} onChange={(e) => set('payout_bank')(e.target.value)}>
                  <option value="">Choose your bank</option>
                  {banks.data?.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
                  <option value="other">Other bank (enter paybill)</option>
                </Select>
              </Field>
              {form.payout_bank === 'other' && <Field label="Bank paybill number"><Input inputMode="numeric" value={form.payout_paybill} onChange={(e) => set('payout_paybill')(e.target.value.replace(/\D/g, '').slice(0, 7))} /></Field>}
              <Field label="Account number" hint={bank ? `Sent via ${bank.name} paybill ${bank.paybill}` : undefined}><Input value={form.payout_account} onChange={(e) => set('payout_account')(e.target.value.replace(/\s/g, '').slice(0, 30))} /></Field>
              <Field label="Account name"><Input value={form.payout_account_name} onChange={(e) => set('payout_account_name')(e.target.value)} /></Field>
              <div className="flex justify-end">
                <Button loading={save.isPending} onClick={() => save.mutate({ payout_bank: form.payout_bank, payout_paybill: form.payout_bank === 'other' ? form.payout_paybill : undefined, payout_account: form.payout_account, payout_account_name: form.payout_account_name })}>Save bank account</Button>
              </div>
            </div>
          </Card>
        </div>

        <Card title="Rent reminders (SMS)">
          <div className="space-y-4">
            <p className="text-[13.5px] text-ink-600">Tenants with a balance are reminded automatically on these days.</p>
            <div className="grid grid-cols-3 gap-3">
              {(['day1', 'day2', 'day3'] as const).map((k, i) => (
                <Field key={k} label={['First', 'Second', 'Third'][i]}>
                  <Select value={form[k]} onChange={(e) => set(k)(e.target.value)}>{days.map((d) => <option key={d} value={d}>Day {d}</option>)}</Select>
                </Field>
              ))}
            </div>
            <Field label="Message" hint="Placeholders: [Tenant Name] [Unit Number] [Property Name] [Amount Due] [Paybill] [Account]">
              <Textarea value={form.template} onChange={(e) => set('template')(e.target.value.slice(0, 480))} placeholder={DEFAULT_TEMPLATE} />
            </Field>
            <div className="rounded-xl bg-ink-50 p-3 text-[13px] text-ink-700"><div className="mb-1 text-[11.5px] font-semibold uppercase tracking-wide text-ink-500">Preview</div>{preview}</div>
            <div className="flex justify-end">
              <Button loading={save.isPending} onClick={() => save.mutate({ reminder_schedule: { day1: Number(form.day1), day2: Number(form.day2), day3: Number(form.day3), channels: ['sms'] }, reminder_template_sms: form.template || null })}>Save reminders</Button>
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

        <Card title="Password">
          <div className="space-y-4">
            <Field label="Current password"><Input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
            <Field label="New password" hint="At least 8 characters"><Input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Field>
            <div className="flex justify-end"><Button variant="secondary" loading={changePw.isPending} disabled={!pw.current || pw.next.length < 8} onClick={() => changePw.mutate()}>Change password</Button></div>
          </div>
        </Card>

        <Card title="App">
          <p className="mb-3 text-[13.5px] text-ink-600">Install NEXGEN on your phone or computer for one-tap access, full screen.</p>
          <InstallButton variant="button" />
          <p className="mt-3 text-[12.5px] text-ink-500">Already installed, or your browser doesn't support installing? Use your browser menu → “Install app” / “Add to Home Screen”.</p>
        </Card>
      </div>
    </div>
  )
}


