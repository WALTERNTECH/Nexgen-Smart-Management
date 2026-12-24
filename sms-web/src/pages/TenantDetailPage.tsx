import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import {
  ArrowLeft, Bell, CalendarClock, CalendarDays, Download, FileSignature, FileText, FileUp, LogOut, Pencil, Phone, Printer, Send, Smartphone, Trash2,
} from 'lucide-react'
import { del, errorMessage, fetchBlob, get, patch, post, printBlob, saveBlob } from '../lib/api'
import type { MonthStatus, Tenant, TenantDocs, TenantFile, TenantMonths } from '../lib/types'
import { cls, date, dateTime, kes, monthLabel, plural, prettyPhone, today } from '../lib/format'
import { Badge, Button, Card, Confirm, ErrorBox, Field, Input, Loading, Modal } from '../components/ui'
import { MoveOutModal, StatementModal, TenantModal } from '../components/forms'
import { LeaseRow, SendLeaseModal, UploadDocModal, kb } from '../components/leases'

const MONTH_STYLE: Record<MonthStatus, [string, string]> = {
  paid: ['border-ok-600/20 bg-ok-50 text-ok-700', 'Paid'],
  ahead: ['border-ok-600/20 bg-ok-50 text-ok-700', 'Paid ahead'],
  partial: ['border-warn-600/25 bg-warn-50 text-warn-700', 'Part paid'],
  unpaid: ['border-bad-600/20 bg-bad-50 text-bad-700', 'Not paid'],
  upcoming: ['border-ink-200 bg-white text-ink-500', 'Not due'],
}

function useTenant(id: string) {
  return useQuery({ queryKey: ['tenant', id], queryFn: () => get<Tenant & { unit: NonNullable<Tenant['unit']> }>(`/api/tenants/${id}`) })
}

export function TenantDetailPage() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const tenant = useTenant(id)
  const months = useQuery({ queryKey: ['tenant-months', id], queryFn: () => get<TenantMonths>(`/api/billing/months/${id}`) })
  const docs = useQuery({ queryKey: ['tenant-docs', id], queryFn: () => get<TenantDocs>(`/api/tenants/${id}/documents`) })
  const [sendLease, setSendLease] = useState(false)
  const [upload, setUpload] = useState(false)
  const [edit, setEdit] = useState(false)
  const [moveOut, setMoveOut] = useState(false)
  const [statement, setStatement] = useState(false)
  const [notice, setNotice] = useState(false)
  const [removeFile, setRemoveFile] = useState<TenantFile | null>(null)

  const remind = useMutation({
    mutationFn: () => post('/api/reminders/send', { tenantId: id, channel: 'sms' }),
    onSuccess: () => toast.success('Reminder sent by SMS'),
    onError: (e) => toast.error(errorMessage(e)),
  })
  const howToPay = useMutation({
    mutationFn: () => post('/api/tenants/pay-details', { tenantId: id }),
    onSuccess: () => toast.success('Sent by SMS: the paybill and their account number'),
    onError: (e) => toast.error(errorMessage(e)),
  })
  const dropFile = useMutation({
    mutationFn: (fileId: string) => del(`/api/tenants/${id}/documents/${fileId}`),
    onSuccess: () => { toast.success('File deleted'); setRemoveFile(null); qc.invalidateQueries({ queryKey: ['tenant-docs', id] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const refreshDocs = () => { qc.invalidateQueries({ queryKey: ['tenant-docs', id] }); qc.invalidateQueries({ queryKey: ['leases'] }) }

  if (tenant.isLoading) return <Loading />
  if (!tenant.data) return <ErrorBox message={errorMessage(tenant.error, 'Could not load this tenant.')} onRetry={() => tenant.refetch()} />
  const t = tenant.data
  const m = months.data
  const signed = docs.data?.leases.find((l) => l.status === 'signed')

  const openFile = async (f: TenantFile, action: 'save' | 'print' | 'open') => {
    try {
      const { blob } = await fetchBlob(`/api/tenants/${id}/documents/${f.id}`)
      if (action === 'save') saveBlob(blob, f.file_name)
      else if (action === 'print') printBlob(blob)
      else window.open(URL.createObjectURL(blob), '_blank', 'noopener')
    } catch (e) { toast.error(errorMessage(e)) }
  }

  return (
    <div className="space-y-5">
      <Link to="/tenants" className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-ink-600 hover:text-ink-900"><ArrowLeft className="h-4 w-4" />Tenants</Link>

      {/* Profile */}
      <div className="card p-5 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[22px] font-bold tracking-tight text-ink-900 sm:text-[26px]">{t.full_name}</h1>
              <Badge status={t.is_active ? 'active' : 'former'} />
              {t.is_active && t.planned_move_out && <span className="chip bg-warn-50 text-warn-700">Moving out {date(t.planned_move_out)}</span>}
            </div>
            <p className="mt-1 text-[14px] text-ink-600">{t.unit.property?.name} · Unit {t.unit.unit_number} · <a href={`tel:${t.phone}`} className="font-medium text-ink-800 hover:underline">{prettyPhone(t.phone)}</a></p>
          </div>
          {t.is_active && (
            <div className="flex flex-wrap gap-2">
              <Button icon={<Send className="h-4 w-4" />} onClick={() => setSendLease(true)}>Send lease</Button>
              <Button variant="secondary" icon={<Bell className="h-4 w-4" />} loading={remind.isPending} onClick={() => remind.mutate()} disabled={!m || m.balance <= 0}>Remind</Button>
              <Button variant="secondary" icon={<FileText className="h-4 w-4" />} onClick={() => setStatement(true)}>Statement</Button>
              <Button variant="secondary" icon={<Smartphone className="h-4 w-4" />} loading={howToPay.isPending} onClick={() => howToPay.mutate()}>Text how to pay</Button>
              <Button variant="ghost" icon={<Pencil className="h-4 w-4" />} onClick={() => setEdit(true)}>Edit</Button>
            </div>
          )}
        </div>
        <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-ink-100 pt-5 sm:grid-cols-3 2xl:grid-cols-6">
          <Info icon={<CalendarDays className="h-4 w-4" />} label="Started leasing" value={date(t.lease_start)} strong />
          <Info label="Lease ends" value={t.lease_end ? date(t.lease_end) : 'No fixed end'} />
          <Info label="Monthly charge" value={m ? kes(m.monthly) : '…'} />
          <Info label="Deposit" value={t.deposit_amount ? `${kes(t.deposit_amount)}${t.deposit_paid ? '' : ' (not paid)'}` : '—'} />
          <Info label="Signed lease" value={signed ? `Signed ${date(signed.signed_at)}` : docs.data?.leases.length ? 'Waiting for signature' : 'None yet'} />
          {(t.unit.electricity_token || t.unit.property?.electricity_billing === 'token') && <Info label="Electricity" value={t.unit.electricity_meter ? `Tokens, meter ${t.unit.electricity_meter}` : 'Buys own tokens'} />}
          <Info label={t.is_active ? 'Notice to vacate' : 'Moved out'} value={t.is_active ? (t.notice_date ? `Given ${date(t.notice_date)}` : '—') : date(t.move_out_date)} />
        </dl>
      </div>

      {/* Rent month by month */}
      <Card title="Rent, month by month" action={m && <span className="text-[12.5px] text-ink-500">Since {date(t.lease_start)}</span>}>
        {months.isLoading ? <Loading /> : !m ? <ErrorBox message="Could not load payments." onRetry={() => months.refetch()} /> : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <Summary label={m.balance > 0 ? 'Balance owed' : m.balance < 0 ? 'In credit' : 'Balance'} value={kes(Math.abs(m.balance))} tone={m.balance > 0 ? 'bad' : 'ok'} />
              <Summary label="Months fully paid" value={String(m.months_paid)} />
              <Summary label="Paid ahead" value={m.months_ahead > 0 ? plural(m.months_ahead, 'month', 'months') : '—'} tone={m.months_ahead > 0 ? 'ok' : undefined} />
              <Summary label="Paid up to" value={m.paid_through ? monthLabel(m.paid_through) : 'Not yet'} />
            </div>
            {m.toward_next > 0 && (
              <p className="rounded-xl bg-ink-50 px-3.5 py-2.5 text-[13.5px] text-ink-700">
                Also {kes(m.toward_next)} paid towards {m.paid_through ? monthLabel(shift(m.paid_through, 1)) : 'the next month'} — {kes(Math.max(0, m.monthly - m.toward_next))} left for that month.
              </p>
            )}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
              {m.months.map((row) => {
                const [style, label] = MONTH_STYLE[row.status]
                const left = Math.max(0, row.due - row.covered)
                return (
                  <div key={row.period} className={cls('rounded-xl border px-3 py-2.5', style)}>
                    <div className="text-[13px] font-bold text-ink-900">{monthLabel(row.period)}</div>
                    <div className="mt-0.5 text-[12px] font-semibold">{label}</div>
                    <div className="num mt-1 text-[12px] text-ink-600">
                      {row.status === 'partial' ? `${kes(left)} left` : row.status === 'unpaid' ? `${kes(row.due)} due` : kes(row.due)}
                    </div>
                  </div>
                )
              })}
            </div>
            <p className="text-[12.5px] text-ink-500">Payments clear the oldest month first. Money paid beyond this month is carried forward and marks the coming months as paid.</p>
          </div>
        )}
      </Card>

      {/* Documents */}
      <Card title="Lease & documents" action={<Button size="sm" variant="secondary" icon={<FileUp className="h-4 w-4" />} onClick={() => setUpload(true)}>Add a file</Button>} pad={false}>
        {docs.isLoading ? <Loading /> : (docs.isError && !docs.data) ? <div className="p-5"><ErrorBox message="Could not load documents." onRetry={() => docs.refetch()} /></div> : (
          <div className="divide-y divide-ink-100">
            {docs.data!.leases.map((l) => <LeaseRow key={l.id} lease={l} onChanged={refreshDocs} />)}
            {docs.data!.files.map((f) => (
              <div key={f.id} className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div className="flex min-w-0 items-center gap-3">
                  <FileSignature className="h-5 w-5 shrink-0 text-gold-600" />
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{f.title}</div>
                    <div className="text-[12.5px] text-ink-500">{f.kind === 'lease' ? 'Lease (uploaded)' : f.kind === 'id' ? 'ID copy' : 'Document'} · {kb(f.size)} · added {dateTime(f.created_at)}</div>
                  </div>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button size="sm" variant="secondary" onClick={() => openFile(f, 'open')}>Open</Button>
                  <button title="Download" onClick={() => openFile(f, 'save')} className="rounded-lg p-2 text-ink-500 hover:bg-ink-100 hover:text-ink-900"><Download className="h-4 w-4" /></button>
                  <button title="Print" onClick={() => openFile(f, 'print')} className="rounded-lg p-2 text-ink-500 hover:bg-ink-100 hover:text-ink-900"><Printer className="h-4 w-4" /></button>
                  <button title="Delete" onClick={() => setRemoveFile(f)} className="rounded-lg p-2 text-ink-500 hover:bg-ink-100 hover:text-bad-600"><Trash2 className="h-4 w-4" /></button>
                </div>
              </div>
            ))}
            {!docs.data!.leases.length && !docs.data!.files.length && (
              <div className="px-5 py-8 text-center text-[14px] text-ink-500">
                No lease on file yet. {t.is_active && <button onClick={() => setSendLease(true)} className="font-semibold text-ink-900 underline decoration-gold-400 decoration-2 underline-offset-4">Send one to sign by phone</button>}
              </div>
            )}
          </div>
        )}
      </Card>

      {t.is_active && (
        <Card title="Moving out">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="flex items-start gap-2 text-[14px] text-ink-700">
              <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-ink-400" />
              {t.planned_move_out ? <>Gave notice{t.notice_date ? ` on ${date(t.notice_date)}` : ''}; moving out {date(t.planned_move_out)}.</> : 'No notice to vacate recorded.'}
            </p>
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => setNotice(true)}>{t.planned_move_out ? 'Change notice' : 'Record notice'}</Button>
              <Button size="sm" variant="danger" icon={<LogOut className="h-4 w-4" />} onClick={() => setMoveOut(true)}>Move out</Button>
            </div>
          </div>
        </Card>
      )}

      <a href={`tel:${t.phone}`} className="btn btn-secondary w-full sm:hidden"><Phone className="h-4 w-4" />Call {t.full_name.split(' ')[0]}</a>

      <SendLeaseModal open={sendLease} onClose={() => { setSendLease(false); refreshDocs() }} tenant={t} />
      <UploadDocModal open={upload} onClose={() => setUpload(false)} tenantId={id} />
      <TenantModal open={edit} onClose={() => { setEdit(false); qc.invalidateQueries({ queryKey: ['tenant', id] }) }} tenant={t} />
      <MoveOutModal open={moveOut} onClose={() => { setMoveOut(false); qc.invalidateQueries({ queryKey: ['tenant', id] }) }} tenant={{ ...t, balance: m?.balance ?? null }} />
      <StatementModal open={statement} onClose={() => setStatement(false)} tenantId={id} />
      <NoticeModal open={notice} onClose={() => setNotice(false)} tenant={t} />
      <Confirm open={!!removeFile} onClose={() => setRemoveFile(null)} onConfirm={() => removeFile && dropFile.mutate(removeFile.id)} loading={dropFile.isPending} danger confirmLabel="Delete"
        title="Delete this file?" text={<>“{removeFile?.title}” will be removed from {t.full_name}’s record. This cannot be undone.</>} />
    </div>
  )
}

function shift(ym: string, by: number) {
  const [y, mo] = ym.split('-').map(Number)
  const d = new Date(y, mo - 1 + by, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function Info({ label, value, icon, strong }: { label: string; value: string; icon?: React.ReactNode; strong?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1.5 text-[12px] font-medium text-ink-500">{icon}{label}</dt>
      <dd className={cls('mt-0.5 truncate text-[14px]', strong ? 'font-bold text-ink-900' : 'font-semibold text-ink-800')}>{value}</dd>
    </div>
  )
}

function Summary({ label, value, tone }: { label: string; value: string; tone?: 'ok' | 'bad' }) {
  return (
    <div className="rounded-xl bg-ink-50 p-3">
      <div className="text-[12px] text-ink-500">{label}</div>
      <div className={cls('num text-[16px] font-bold sm:text-[18px]', tone === 'bad' ? 'text-bad-700' : tone === 'ok' ? 'text-ok-700' : 'text-ink-900')}>{value}</div>
    </div>
  )
}

function NoticeModal({ open, onClose, tenant }: { open: boolean; onClose: () => void; tenant: Tenant }) {
  const qc = useQueryClient()
  const [given, setGiven] = useState(tenant.notice_date ?? today())
  const [leaving, setLeaving] = useState(tenant.planned_move_out ?? '')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { if (open) { setGiven(tenant.notice_date ?? today()); setLeaving(tenant.planned_move_out ?? ''); setError(null) } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: (clear: boolean) => patch(`/api/tenants/${tenant.id}`, clear ? { notice_date: null, planned_move_out: null } : { notice_date: given, planned_move_out: leaving }),
    onSuccess: (_r, clear) => {
      toast.success(clear ? 'Notice cleared' : 'Notice recorded')
      qc.invalidateQueries({ queryKey: ['tenant', tenant.id] }); qc.invalidateQueries({ queryKey: ['overview'] }); qc.invalidateQueries({ queryKey: ['board'] })
      onClose()
    },
    onError: (e) => setError(errorMessage(e)),
  })
  return (
    <Modal open={open} onClose={onClose} title="Notice to vacate" subtitle="The unit shows as “moving out” on the rent board and dashboard."
      footer={<>
        {tenant.planned_move_out && <Button variant="ghost" loading={save.isPending && save.variables === true} onClick={() => save.mutate(true)}>Clear notice</Button>}
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button loading={save.isPending && save.variables === false} onClick={() => { setError(null); if (!leaving) return setError('Enter the move-out date'); if (leaving < given) return setError('The move-out date must be after the notice date'); save.mutate(false) }}>Save</Button>
      </>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Notice given on"><Input type="date" value={given} onChange={(e) => setGiven(e.target.value)} /></Field>
        <Field label="Moving out on"><Input type="date" value={leaving} min={given} onChange={(e) => setLeaving(e.target.value)} /></Field>
      </div>
      {error && <div className="mt-4 rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{error}</div>}
    </Modal>
  )
}
