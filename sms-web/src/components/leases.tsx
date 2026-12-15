import { useEffect, useMemo, useRef, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { Check as CheckIcon, Copy, FileUp, MessageCircle, Send } from 'lucide-react'
import { errorMessage, fetchBlob, get, getPaged, patch, post, printBlob, saveBlob } from '../lib/api'
import type { Lease, LeasePreview, LeaseSent, LeaseStatus, LeaseTemplate, Tenant } from '../lib/types'
import { cls, date, dateTime, kes, prettyPhone } from '../lib/format'
import { Button, Field, Input, Loading, Modal, MoneyInput, SearchInput, Select, Textarea } from './ui'

export const LEASE_FIELDS = [
  'Tenant Name', 'Tenant ID', 'Tenant Phone', 'Agency Name', 'Agency Phone', 'Landlord Name', 'Property Name', 'Property Location',
  'Unit Number', 'Monthly Rent', 'Deposit', 'Start Date', 'End Date', 'Lease Term', 'Rent Due Day', 'Late Fee', 'Service Charge',
  'Water', 'Electricity', 'Paybill', 'Account', 'Notice Period', 'Agreement Date',
]

const LEASE_BADGE: Record<LeaseStatus, [string, string]> = {
  sent: ['bg-warn-50 text-warn-700', 'Awaiting signature'],
  viewed: ['bg-warn-50 text-warn-700', 'Opened, not signed'],
  signed: ['bg-ok-50 text-ok-700', 'Signed'],
  cancelled: ['bg-ink-100 text-ink-600', 'Cancelled'],
}
export function LeaseBadge({ status }: { status: LeaseStatus }) {
  const [style, text] = LEASE_BADGE[status] ?? ['bg-ink-100 text-ink-700', status]
  return <span className={cls('chip', style)}>{text}</span>
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.onerror = () => reject(new Error('Could not read the file'))
    r.readAsDataURL(file)
  })
}

export function kb(n: number | null | undefined) {
  const v = Number(n ?? 0)
  return v >= 1024 * 1024 ? `${(v / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(v / 1024))} KB`
}

/** Download or print the lease PDF (signed copy once signed). */
export async function leasePdf(id: string, action: 'save' | 'print' = 'save') {
  try {
    const { blob, filename } = await fetchBlob(`/api/leases/${id}/pdf`)
    if (action === 'print') printBlob(blob)
    else saveBlob(blob, filename)
  } catch (e) { toast.error(errorMessage(e, 'Could not get the lease document')) }
}

type LeaseTenant = Pick<Tenant, 'id' | 'full_name' | 'phone' | 'lease_start' | 'lease_end' | 'deposit_amount'>

// ── Send a lease to a tenant's phone ──────────────────────────────────────

export function SendLeaseModal({ open, onClose, tenant: given }: { open: boolean; onClose: () => void; tenant?: LeaseTenant | null }) {
  const qc = useQueryClient()
  const [picked, setPicked] = useState<LeaseTenant | null>(null)
  const tenant = given ?? picked
  const templates = useQuery({ queryKey: ['lease-templates'], queryFn: () => get<LeaseTemplate[]>('/api/leases/templates'), enabled: open })
  const [templateId, setTemplateId] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [rent, setRent] = useState('')
  const [deposit, setDeposit] = useState('')
  const [notice, setNotice] = useState('one month’s')
  const [sent, setSent] = useState<LeaseSent | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setSent(null); setError(null); setPicked(null)
    setStart(given?.lease_start ?? ''); setEnd(given?.lease_end ?? '')
    setRent(''); setDeposit(given?.deposit_amount ? String(given.deposit_amount) : ''); setNotice('one month’s')
  }, [open, given?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (picked) { setStart(picked.lease_start); setEnd(picked.lease_end ?? ''); setDeposit(picked.deposit_amount ? String(picked.deposit_amount) : '') } }, [picked])
  useEffect(() => {
    // Default to the agency's newest agreement
    if (open && templates.data && !templateId && templates.data[0]) setTemplateId(templates.data[0].id)
  }, [open, templates.data]) // eslint-disable-line react-hooks/exhaustive-deps

  const body = {
    tenant_id: tenant?.id, template_id: templateId || undefined,
    start_date: start || undefined, end_date: end || null, rent: rent === '' ? undefined : Number(rent),
    deposit: deposit === '' ? undefined : Number(deposit), notice,
  }
  const preview = useQuery({
    queryKey: ['lease-preview', body],
    queryFn: () => post<LeasePreview>('/api/leases/preview', body),
    enabled: open && !!tenant && !sent,
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 60_000,
  })
  useEffect(() => { if (preview.data && rent === '') setRent(String(preview.data.terms.rent)) }, [preview.data]) // eslint-disable-line react-hooks/exhaustive-deps

  const send = useMutation({
    mutationFn: () => post<LeaseSent>('/api/leases', body),
    onSuccess: (r) => {
      setSent(r)
      qc.invalidateQueries({ queryKey: ['leases'] }); qc.invalidateQueries({ queryKey: ['tenant-docs'] })
      if (r.sms_sent) toast.success('Lease sent by SMS')
      else toast.error('Lease saved, but the SMS failed — share the link below')
    },
    onError: (e) => setError(errorMessage(e)),
  })

  const footer = sent
    ? <Button onClick={onClose}>Done</Button>
    : <><Button variant="secondary" onClick={onClose}>Cancel</Button>
      <Button icon={<Send className="h-4 w-4" />} loading={send.isPending} disabled={!tenant || preview.isError}
        onClick={() => { setError(null); if (end && start && end <= start) return setError('The lease must end after it starts'); send.mutate() }}>Send to tenant’s phone</Button></>

  return (
    <Modal open={open} onClose={onClose} size="xl" title={sent ? 'Lease sent' : 'Send a lease'}
      subtitle={tenant ? `${tenant.full_name} · ${prettyPhone(tenant.phone)}` : 'Choose the tenant'} footer={footer}>
      {sent ? <SentLink sent={sent} tenant={tenant!} /> : !tenant ? <TenantPicker onPick={setPicked} /> : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
          <div className="space-y-4">
            <Field label="Agreement" hint={!templates.data?.length ? 'Using the NEXGEN standard agreement. Add your own under Leases.' : undefined}>
              <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                <option value="">NEXGEN standard agreement</option>
                {templates.data?.map((t) => <option key={t.id} value={t.id}>{t.name}{t.kind === 'pdf' ? ' (PDF)' : ''}</option>)}
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Lease starts"><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
              <Field label="Lease ends" optional><Input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} /></Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Monthly rent"><MoneyInput value={rent} onChange={setRent} /></Field>
              <Field label="Deposit"><MoneyInput value={deposit} onChange={setDeposit} /></Field>
            </div>
            <Field label="Notice period" hint="e.g. one month’s, two months’">
              <Input value={notice} maxLength={40} onChange={(e) => setNotice(e.target.value)} />
            </Field>
            <p className="rounded-xl bg-ink-50 p-3 text-[13px] leading-relaxed text-ink-600">
              The tenant gets an SMS with a private link. They read the agreement, type their name and sign with their finger. The signed copy is saved on their tenant record.
            </p>
            {error && <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{error}</div>}
          </div>
          <div className="min-w-0">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[12px] font-semibold uppercase tracking-wide text-ink-500">What the tenant will read</span>
              {preview.isFetching && <span className="text-[12px] text-ink-400">Updating…</span>}
            </div>
            {preview.isError ? <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{errorMessage(preview.error)}</div>
              : !preview.data ? <Loading /> : preview.data.kind === 'pdf' ? (
                <div className="rounded-xl border border-ink-200 p-4 text-[14px] text-ink-700">
                  <p className="font-semibold">{preview.data.title} (your PDF)</p>
                  <p className="mt-1 text-ink-500">The tenant reads your PDF as uploaded. A signature page with these terms is added when they sign:</p>
                  <TermsList terms={preview.data.terms} />
                </div>
              ) : (
                <div className="max-h-[52vh] overflow-y-auto whitespace-pre-wrap rounded-xl border border-ink-200 bg-[#FCFCFA] p-4 text-[13.5px] leading-relaxed text-ink-800">{preview.data.body}</div>
              )}
          </div>
        </div>
      )}
    </Modal>
  )
}

function TermsList({ terms }: { terms: LeasePreview['terms'] }) {
  return (
    <dl className="mt-3 grid grid-cols-2 gap-2 text-[13px]">
      {[['Starts', date(terms.start_date)], ['Ends', terms.end_date ? date(terms.end_date) : 'No fixed end'], ['Rent', kes(terms.rent)], ['Deposit', kes(terms.deposit)]].map(([k, v]) => (
        <div key={k} className="rounded-lg bg-ink-50 px-2.5 py-1.5"><dt className="text-ink-500">{k}</dt><dd className="font-semibold">{v}</dd></div>
      ))}
    </dl>
  )
}

function SentLink({ sent, tenant }: { sent: LeaseSent; tenant: LeaseTenant }) {
  const [copied, setCopied] = useState(false)
  const wa = `https://wa.me/${tenant.phone.replace(/\D/g, '')}?text=${encodeURIComponent(`Hello ${tenant.full_name.split(' ')[0]}, please read and sign your lease here: ${sent.link}`)}`
  return (
    <div className="space-y-4">
      <div className={cls('rounded-xl px-4 py-3 text-[14px]', sent.sms_sent ? 'bg-ok-50 text-ok-700' : 'bg-warn-50 text-warn-700')}>
        {sent.sms_sent ? `An SMS with the signing link went to ${prettyPhone(tenant.phone)}.` : `The lease is saved, but the SMS did not go out${sent.sms_error ? ` (${sent.sms_error})` : ''}. Share the link yourself.`}
      </div>
      <Field label="Signing link" hint="Private to this tenant. It works for 30 days; resend for a fresh one.">
        <div className="flex gap-2">
          <Input readOnly value={sent.link} onFocus={(e) => e.target.select()} />
          <Button variant="secondary" icon={copied ? <CheckIcon className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            onClick={() => { void navigator.clipboard?.writeText(sent.link); setCopied(true) }}>{copied ? 'Copied' : 'Copy'}</Button>
        </div>
      </Field>
      <a href={wa} target="_blank" rel="noopener noreferrer" className="btn btn-secondary inline-flex"><MessageCircle className="h-4 w-4" />Also send on WhatsApp</a>
      <p className="text-[13px] text-ink-500">You will see “Signed” on the tenant’s page as soon as they sign, and you get an SMS.</p>
    </div>
  )
}

function TenantPicker({ onPick }: { onPick: (t: LeaseTenant) => void }) {
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => { const t = setTimeout(() => setQ(search), 300); return () => clearTimeout(t) }, [search])
  const list = useQuery({
    queryKey: ['tenant-pick', q],
    queryFn: () => getPaged<Tenant>('/api/tenants', { status: 'active', search: q || undefined, page: 1, pageSize: 20, sort: 'name' }),
    placeholderData: keepPreviousData,
  })
  return (
    <div className="space-y-3">
      <SearchInput value={search} onChange={setSearch} placeholder="Search tenant name, phone or unit" />
      {list.isLoading ? <Loading /> : (
        <ul className="divide-y divide-ink-100 rounded-xl border border-ink-200">
          {(list.data?.rows ?? []).map((t) => (
            <li key={t.id}>
              <button onClick={() => onPick(t)} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-ink-50">
                <span className="min-w-0"><span className="block truncate font-semibold">{t.full_name}</span><span className="text-[12.5px] text-ink-500">{t.unit?.property?.name} · {t.unit?.unit_number}</span></span>
                <span className="shrink-0 text-[12.5px] text-ink-500">Moved in {date(t.lease_start)}</span>
              </button>
            </li>
          ))}
          {!list.data?.rows.length && <li className="p-5 text-center text-[14px] text-ink-500">No tenants match.</li>}
        </ul>
      )}
    </div>
  )
}

// ── Write or upload an agreement ──────────────────────────────────────────

export function TemplateModal({ open, onClose, template, kind }: { open: boolean; onClose: () => void; template?: LeaseTemplate | null; kind: 'text' | 'pdf' }) {
  const qc = useQueryClient()
  const editing = !!template
  const def = useQuery({ queryKey: ['lease-default'], queryFn: () => get<{ body: string }>('/api/leases/default-template'), enabled: open && kind === 'text' && !editing, staleTime: Infinity })
  const [name, setName] = useState('')
  const [body, setBody] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!open) return
    setError(null); setFile(null)
    setName(template?.name ?? (kind === 'pdf' ? '' : 'Residential tenancy agreement'))
    setBody(template?.body ?? '')
  }, [open, template?.id, kind]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (open && !editing && kind === 'text' && def.data && !body) setBody(def.data.body) }, [def.data, open]) // eslint-disable-line react-hooks/exhaustive-deps

  const insert = (field: string) => {
    const el = area.current
    const tag = `[${field}]`
    if (!el) return setBody((b) => b + tag)
    const { selectionStart: a, selectionEnd: z } = el
    setBody((b) => b.slice(0, a) + tag + b.slice(z))
    requestAnimationFrame(() => { el.focus(); el.selectionStart = el.selectionEnd = a + tag.length })
  }

  const save = useMutation({
    mutationFn: async () => {
      if (kind === 'pdf') {
        if (!file) throw new Error('Choose the PDF file')
        return post('/api/leases/templates', { name, kind: 'pdf', file_base64: await fileToBase64(file), file_name: file.name })
      }
      return post('/api/leases/templates', { name, kind: 'text', body })
    },
    onSuccess: () => { toast.success('Agreement saved'); qc.invalidateQueries({ queryKey: ['lease-templates'] }); onClose() },
    onError: (e) => setError(errorMessage(e, (e as Error).message)),
  })
  const update = useMutation({
    mutationFn: () => patch(`/api/leases/templates/${template!.id}`, template!.kind === 'text' ? { name, body } : { name }),
    onSuccess: () => { toast.success('Agreement updated'); qc.invalidateQueries({ queryKey: ['lease-templates'] }); onClose() },
    onError: (e) => setError(errorMessage(e)),
  })

  const submit = () => {
    setError(null)
    if (name.trim().length < 2) return setError('Give the agreement a name')
    if (kind === 'text' && body.trim().length < 50) return setError('Write the agreement')
    if (kind === 'pdf' && !editing && !file) return setError('Choose the PDF file')
    if (file && file.size > 3 * 1024 * 1024) return setError('The PDF is larger than 3 MB')
    if (editing) update.mutate()
    else save.mutate()
  }

  return (
    <Modal open={open} onClose={onClose} size={kind === 'text' ? 'xl' : 'md'}
      title={editing ? 'Edit agreement' : kind === 'pdf' ? 'Upload your lease (PDF)' : 'Write a lease agreement'}
      subtitle={kind === 'pdf' ? 'Tenants read your PDF and sign; a signature page is added to it.' : 'Fields in [brackets] are filled in for each tenant when you send it.'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending || update.isPending} onClick={submit}>Save agreement</Button></>}>
      <div className="space-y-4">
        <Field label="Name"><Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="e.g. Standard 12-month lease" /></Field>
        {kind === 'pdf' && !editing && (
          <label className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-ink-200 px-6 py-8 text-center hover:border-ink-400">
            <FileUp className="h-6 w-6 text-ink-500" />
            <span className="text-[14px] font-semibold text-ink-800">{file ? file.name : 'Choose a PDF file'}</span>
            <span className="text-[12.5px] text-ink-500">{file ? kb(file.size) : 'Up to 3 MB, without a password'}</span>
            <input type="file" accept="application/pdf,.pdf" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
        )}
        {kind === 'text' && (
          <>
            <div>
              <div className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-ink-500">Insert a field</div>
              <div className="flex flex-wrap gap-1.5">
                {LEASE_FIELDS.map((f) => <button key={f} type="button" onClick={() => insert(f)} className="rounded-lg border border-ink-200 bg-white px-2 py-1 text-[12px] font-medium text-ink-700 hover:border-ink-400">{f}</button>)}
              </div>
            </div>
            <Textarea ref={area} value={body} onChange={(e) => setBody(e.target.value.slice(0, 40000))} className="min-h-[46vh] font-[inherit] text-[13.5px] leading-relaxed" />
            <p className="text-[12.5px] text-ink-500">This is a general template, not legal advice. Have your lawyer check it before you use it.</p>
          </>
        )}
        {error && <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{error}</div>}
      </div>
    </Modal>
  )
}

// ── Upload a file to a tenant's record ────────────────────────────────────

export function UploadDocModal({ open, onClose, tenantId }: { open: boolean; onClose: () => void; tenantId: string }) {
  const qc = useQueryClient()
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState('lease')
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { if (open) { setTitle(''); setKind('lease'); setFile(null); setError(null) } }, [open])
  const up = useMutation({
    mutationFn: async () => post(`/api/tenants/${tenantId}/documents`, { title: title.trim() || file!.name, kind, file_name: file!.name, file_base64: await fileToBase64(file!) }),
    onSuccess: () => { toast.success('File saved to the tenant'); qc.invalidateQueries({ queryKey: ['tenant-docs', tenantId] }); onClose() },
    onError: (e) => setError(errorMessage(e)),
  })
  const label = useMemo(() => ({ lease: 'Signed lease (paper copy)', id: 'ID / passport copy', other: 'Other document' }), [])
  return (
    <Modal open={open} onClose={onClose} title="Add a file" subtitle="PDF, JPG or PNG up to 3 MB. Kept on this tenant’s record."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={up.isPending} disabled={!file} onClick={() => { setError(null); if (file && file.size > 3 * 1024 * 1024) return setError('The file is larger than 3 MB'); up.mutate() }}>Save file</Button></>}>
      <div className="space-y-4">
        <Field label="What is it?"><Select value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(label).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Title" optional><Input value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} placeholder={label[kind as keyof typeof label]} /></Field>
        <label className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-ink-200 px-6 py-7 text-center hover:border-ink-400">
          <FileUp className="h-6 w-6 text-ink-500" />
          <span className="text-[14px] font-semibold text-ink-800">{file ? file.name : 'Choose a file'}</span>
          {file && <span className="text-[12.5px] text-ink-500">{kb(file.size)}</span>}
          <input type="file" accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        {error && <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{error}</div>}
      </div>
    </Modal>
  )
}

/** One line of the lease history: who, status, dates, and actions. */
export function LeaseRow({ lease, showTenant, onChanged }: { lease: Lease; showTenant?: boolean; onChanged?: () => void }) {
  const resend = useMutation({
    mutationFn: () => post<LeaseSent>(`/api/leases/${lease.id}/resend`),
    onSuccess: (r) => { if (r.sms_sent) toast.success('Sent again by SMS'); else toast.error('Link renewed, but the SMS failed'); onChanged?.() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const cancel = useMutation({
    mutationFn: () => post(`/api/leases/${lease.id}/cancel`),
    onSuccess: () => { toast.success('Lease cancelled — the link no longer works'); onChanged?.() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  return (
    <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-ink-900">{showTenant && lease.tenant ? lease.tenant.full_name : lease.title}</span>
          <LeaseBadge status={lease.status} />
        </div>
        <div className="mt-0.5 text-[12.5px] text-ink-500">
          {showTenant && lease.tenant ? `${lease.tenant.property} · ${lease.tenant.unit} · ` : ''}
          Starts {date(lease.start_date)}{lease.end_date ? `, ends ${date(lease.end_date)}` : ''}
          {' · '}{lease.status === 'signed' ? `signed by ${lease.signer_name} ${dateTime(lease.signed_at)}` : `sent ${dateTime(lease.sent_at)}`}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap gap-1.5">
        <Button size="sm" variant="secondary" onClick={() => leasePdf(lease.id)}>{lease.status === 'signed' ? 'Download signed' : 'Download'}</Button>
        {lease.status === 'signed' && <Button size="sm" variant="ghost" onClick={() => leasePdf(lease.id, 'print')}>Print</Button>}
        {lease.status !== 'cancelled' && <Button size="sm" variant="ghost" loading={resend.isPending} onClick={() => resend.mutate()}>{lease.status === 'signed' ? 'Send copy' : 'Resend'}</Button>}
        {(lease.status === 'sent' || lease.status === 'viewed') && <Button size="sm" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate()}>Cancel</Button>}
      </div>
    </div>
  )
}
