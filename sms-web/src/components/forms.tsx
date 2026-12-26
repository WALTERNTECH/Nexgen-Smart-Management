import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { CheckCircle2, Loader2, Trash2, XCircle } from 'lucide-react'
import { api, errorMessage, get, post } from '../lib/api'
import { isNetworkFailure, newPaymentId, queuePayment, type PaymentBody } from '../lib/outbox'
import { useAuth } from '../lib/auth'
import { useOnline } from '../lib/offline'
import type { Board, BoardUnit, Owner, Statement, Tenant } from '../lib/types'
import { usePayInfo, useProperties } from '../lib/queries'
import { cls, date, kes, localDigits, MONTHS, thisMonth, today } from '../lib/format'
import { Button, Check, Confirm, Field, Input, Modal, MoneyInput, PhoneInput, Select, Textarea, phoneError, Loading } from './ui'

/** Invalidate everything that depends on payments or balances. */
export function useRefreshMoney() {
  const qc = useQueryClient()
  return () => {
    for (const k of ['overview', 'payments', 'board', 'tenants', 'tenant', 'tenant-months', 'statement', 'unmatched', 'reports', 'payment-summary']) {
      qc.invalidateQueries({ queryKey: [k] })
    }
  }
}

function useBoard(propertyId: string, month = thisMonth()) {
  return useQuery({ queryKey: ['board', propertyId, month], queryFn: () => get<Board>(`/api/billing/board/${propertyId}`, { month }), enabled: !!propertyId })
}

// ── Record a payment (cash / bank / M-Pesa received directly) ─────────────

export function RecordPaymentModal({ open, onClose, preset }: {
  open: boolean; onClose: () => void; preset?: { propertyId?: string; unitId?: string; amount?: number }
}) {
  const refresh = useRefreshMoney()
  const properties = useProperties()
  const [propertyId, setPropertyId] = useState('')
  const [unitId, setUnitId] = useState('')
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('cash')
  const [receipt, setReceipt] = useState('')
  const [month, setMonth] = useState(thisMonth())
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setPropertyId(preset?.propertyId ?? '')
    setUnitId(preset?.unitId ?? '')
    setAmount(preset?.amount ? String(preset.amount) : '')
    setMethod('cash'); setReceipt(''); setMonth(thisMonth()); setNotes(''); setError(null)
  }, [open, preset?.propertyId, preset?.unitId, preset?.amount])

  const board = useBoard(propertyId)
  const unit = board.data?.units.find((u) => u.unit_id === unitId)
  const occupied = board.data?.units.filter((u) => u.tenant) ?? []

  const user = useAuth((s) => s.user)
  const online = useOnline()
  const save = useMutation({
    // Works with or without internet: with no answer from the server the
    // payment is kept on this device and synced when the connection is back
    mutationFn: async (): Promise<'saved' | 'queued'> => {
      const [y, m] = month.split('-').map(Number)
      const body: PaymentBody = {
        unit_id: unitId, tenant_id: unit?.tenant?.id, gross_amount: Number(amount), month: m, year: y,
        payment_method: method, mpesa_receipt: receipt.trim() || undefined, notes: notes.trim() || undefined,
      }
      const label = { property: properties.data?.find((p) => p.id === propertyId)?.name ?? '', propertyId, unit: unit?.unit_number ?? '', tenant: unit?.tenant?.name ?? '' }
      const id = newPaymentId()
      const at = new Date().toISOString()
      if (!navigator.onLine) { await queuePayment(user!.id, body, label, id, at); return 'queued' }
      try {
        await post('/api/payments/manual', { ...body, client_ref: id, received_at: at })
        return 'saved'
      } catch (e) {
        if (!isNetworkFailure(e)) throw e
        await queuePayment(user!.id, body, label, id, at)
        return 'queued'
      }
    },
    onSuccess: (r) => {
      if (r === 'queued') toast.success('Saved on this device — it syncs automatically when you are back online', { duration: 6000 })
      else { toast.success('Payment recorded'); refresh() }
      onClose()
    },
    onError: (e) => setError(errorMessage(e)),
  })

  const submit = () => {
    setError(null)
    if (!unitId) return setError('Choose the unit')
    if (!Number(amount)) return setError('Enter the amount received')
    if (!unit?.tenant) return setError('This unit has no tenant')
    if (method === 'paybill' && !/^[A-Z0-9]{10}$/i.test(receipt.trim())) return setError('Enter the 10-character M-Pesa code')
    save.mutate()
  }

  return (
    <Modal open={open} onClose={onClose} title="Record a payment" subtitle="Rent paid in cash, by bank, or to your own M-Pesa."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={submit}>Save payment</Button></>}>
      <div className="space-y-4">
        {!online && <div className="rounded-lg bg-gold-50 px-3.5 py-2.5 text-[14.5px] text-ink-800"><b>You are offline.</b> The payment is saved on this device and syncs automatically when the internet is back. The tenant gets their SMS receipt then.</div>}
        <Field label="Property">
          <Select value={propertyId} onChange={(e) => { setPropertyId(e.target.value); setUnitId('') }}>
            <option value="">Choose property</option>
            {properties.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="Unit & tenant" hint={propertyId && board.isLoading ? 'Loading units…' : undefined}>
          <Select value={unitId} disabled={!propertyId} onChange={(e) => {
            setUnitId(e.target.value)
            const u = board.data?.units.find((x) => x.unit_id === e.target.value)
            if (u && !amount && u.balance > 0) setAmount(String(u.balance))
          }}>
            <option value="">{propertyId ? 'Choose unit' : 'Choose a property first'}</option>
            {occupied.map((u) => <option key={u.unit_id} value={u.unit_id}>{u.unit_number} — {u.tenant?.name}{u.balance > 0 ? ` (owes ${kes(u.balance)})` : ''}</option>)}
          </Select>
        </Field>
        {unit && (
          <div className="grid grid-cols-3 gap-2 rounded-lg bg-ink-50 p-3 text-center text-[13.5px]">
            <div><div className="text-ink-500">Billed</div><div className="num font-bold">{kes(unit.rent_due)}</div></div>
            <div><div className="text-ink-500">Paid</div><div className="num font-bold">{kes(unit.amount_paid)}</div></div>
            <div><div className="text-ink-500">Balance</div><div className="num font-bold text-bad-700">{kes(unit.balance)}</div></div>
          </div>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Amount received"><MoneyInput value={amount} onChange={setAmount} /></Field>
          <Field label="Paid with">
            <Select value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="cash">Cash</option>
              <option value="bank">Bank (to my own account)</option>
              <option value="paybill">M-Pesa (to my own number/till)</option>
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={method === 'paybill' ? 'M-Pesa code' : method === 'bank' ? 'Bank or M-Pesa code' : 'Reference'} optional={method !== 'paybill'}>
            <Input value={receipt} onChange={(e) => setReceipt(e.target.value.toUpperCase().slice(0, 20))} />
          </Field>
          <Field label="For the month of">
            <Select value={month} onChange={(e) => setMonth(e.target.value)}>
              {Array.from({ length: 6 }, (_, i) => {
                const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i + 1)
                const v = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
                return <option key={v} value={v}>{MONTHS[d.getMonth()]} {d.getFullYear()}</option>
              })}
            </Select>
          </Field>
        </div>
        <Field label="Note" optional><Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={200} /></Field>
        <p className="text-[13.5px] text-ink-500">Payments to the FPESA paybill, from M-Pesa or a bank app, are recorded and paid out by themselves. Do not enter them here.</p>
        {error && <div className="border-l-4 border-bad-600 bg-bad-50 px-3.5 py-2.5 text-[14.5px] font-medium text-ink-900">{error}</div>}
      </div>
    </Modal>
  )
}

// ── Send an M-Pesa payment prompt to the tenant's phone ───────────────────

export function StkModal({ open, onClose, unit }: { open: boolean; onClose: () => void; unit: BoardUnit | null }) {
  const refresh = useRefreshMoney()
  const [phone, setPhone] = useState('')
  const [amount, setAmount] = useState('')
  const [checkout, setCheckout] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (open && unit) {
      setPhone(localDigits(unit.tenant?.phone)); setAmount(unit.balance > 0 ? String(unit.balance) : String(unit.rent || ''))
      setCheckout(null); setError(null)
    }
  }, [open, unit])

  const start = useMutation({
    mutationFn: () => post<{ checkoutRequestId: string }>('/api/payments/stk-push', {
      unitId: unit!.unit_id, tenantId: unit!.tenant?.id, phoneNumber: `+254${phone}`, amount: Number(amount),
    }),
    onSuccess: (d) => setCheckout(d.checkoutRequestId),
    onError: (e) => setError(errorMessage(e)),
  })
  const status = useQuery({
    queryKey: ['stk', checkout],
    queryFn: () => get<{ status: string; mpesaReceipt: string | null; resultDesc: string | null }>(`/api/payments/stk-push/${checkout}/status`),
    enabled: !!checkout,
    refetchInterval: (q) => (q.state.data && q.state.data.status !== 'pending' ? false : 3000),
  })
  const s = status.data?.status
  useEffect(() => { if (s === 'success') refresh() }, [s]) // eslint-disable-line react-hooks/exhaustive-deps

  const send = () => {
    setError(null)
    const pe = phoneError(phone); if (pe) return setError(pe)
    if (!Number(amount)) return setError('Enter the amount')
    start.mutate()
  }

  return (
    <Modal open={open} onClose={onClose} title="Send M-Pesa prompt" subtitle={unit ? `${unit.unit_number} · ${unit.tenant?.name ?? ''}` : ''}
      footer={checkout ? <Button onClick={onClose}>Close</Button> : <><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={start.isPending} onClick={send}>Send prompt</Button></>}>
      {!checkout ? (
        <div className="space-y-4">
          <p className="text-[15px] text-ink-600">The tenant gets a pop-up on their phone and enters their M-Pesa PIN. The payment is recorded the moment it goes through.</p>
          <Field label="Tenant's M-Pesa number"><PhoneInput value={phone} onChange={setPhone} invalid={!!error && !!phoneError(phone)} /></Field>
          <Field label="Amount"><MoneyInput value={amount} onChange={setAmount} /></Field>
          {error && <div className="border-l-4 border-bad-600 bg-bad-50 px-3.5 py-2.5 text-[14.5px] font-medium text-ink-900">{error}</div>}
        </div>
      ) : (
        <div className="flex flex-col items-center py-6 text-center">
          {(!s || s === 'pending') && <><Loader2 className="h-10 w-10 animate-spin text-ink-500" /><p className="mt-4 text-[15px] font-semibold">Waiting for the tenant to enter their PIN…</p><p className="mt-1 text-[14.5px] text-ink-500">This usually takes under a minute.</p></>}
          {s === 'success' && <><CheckCircle2 className="h-12 w-12 text-ok-600" /><p className="mt-4 text-[15px] font-semibold">Paid — {status.data?.mpesaReceipt}</p><p className="mt-1 text-[14.5px] text-ink-500">Recorded against the tenant.</p></>}
          {s && s !== 'pending' && s !== 'success' && <><XCircle className="h-12 w-12 text-bad-600" /><p className="mt-4 text-[15px] font-semibold">Not paid</p><p className="mt-1 text-[14.5px] text-ink-500">{status.data?.resultDesc ?? 'The tenant cancelled or the prompt expired.'}</p></>}
        </div>
      )}
    </Modal>
  )
}

// ── Add or edit a tenant ──────────────────────────────────────────────────

interface TenantForm {
  propertyId: string; unit_id: string; full_name: string; phone: string; email: string; national_id: string
  emergency_contact: string; lease_start: string; lease_end: string; deposit_amount: string; deposit_paid: boolean | null; opening_balance: string
}

export function TenantModal({ open, onClose, tenant, preset }: {
  open: boolean; onClose: () => void; tenant?: Tenant | null; preset?: { propertyId?: string; unitId?: string }
}) {
  const qc = useQueryClient()
  const refresh = useRefreshMoney()
  const properties = useProperties()
  const editing = !!tenant
  const blank: TenantForm = { propertyId: '', unit_id: '', full_name: '', phone: '', email: '', national_id: '', emergency_contact: '', lease_start: today(), lease_end: '', deposit_amount: '', deposit_paid: null, opening_balance: '' }
  const [f, setF] = useState<TenantForm>(blank)
  const [errors, setErrors] = useState<Partial<Record<keyof TenantForm, string>>>({})
  const [error, setError] = useState<string | null>(null)
  const pay = usePayInfo()
  const [textPay, setTextPay] = useState(true)

  useEffect(() => {
    if (!open) return
    setErrors({}); setError(null); setTextPay(true)
    if (tenant) {
      setF({
        propertyId: tenant.unit?.property?.id ?? '', unit_id: tenant.unit_id, full_name: tenant.full_name, phone: localDigits(tenant.phone),
        email: tenant.email ?? '', national_id: tenant.national_id ?? '', emergency_contact: tenant.emergency_contact ?? '',
        lease_start: tenant.lease_start, lease_end: tenant.lease_end ?? '', deposit_amount: tenant.deposit_amount ? String(tenant.deposit_amount) : '',
        deposit_paid: tenant.deposit_paid, opening_balance: '',
      })
    } else {
      setF({ ...blank, propertyId: preset?.propertyId ?? '', unit_id: preset?.unitId ?? '' })
    }
  }, [open, tenant?.id, preset?.propertyId, preset?.unitId]) // eslint-disable-line react-hooks/exhaustive-deps

  const property = properties.data?.find((p) => p.id === f.propertyId)
  const vacant = useMemo(() => (property?.units ?? []).filter((u) => u.status === 'vacant').sort((a, b) => a.unit_number.localeCompare(b.unit_number, undefined, { numeric: true })), [property])
  const set = <K extends keyof TenantForm>(k: K, v: TenantForm[K]) => { setF((s) => ({ ...s, [k]: v })); setErrors((e) => ({ ...e, [k]: undefined })) }

  const save = useMutation({
    mutationFn: () => {
      const body = {
        full_name: f.full_name.trim(), phone: `+254${f.phone}`, email: f.email.trim() || null, national_id: f.national_id.trim() || null,
        emergency_contact: f.emergency_contact.trim() || null, lease_start: f.lease_start, lease_end: f.lease_end || null,
        deposit_amount: Number(f.deposit_amount) || 0, deposit_paid: !!f.deposit_paid,
      }
      return editing
        ? api.patch(`/api/tenants/${tenant!.id}`, body)
        : api.post<{ payDetailsSent?: boolean }>('/api/tenants', { ...body, unit_id: f.unit_id, opening_balance: Number(f.opening_balance) || 0, send_pay_details: !!pay.data?.paybill && textPay })
    },
    onSuccess: (r) => {
      toast.success(editing ? 'Tenant updated' : 'Tenant added — rent is now billed monthly')
      if (!editing && (r.data as { payDetailsSent?: boolean }).payDetailsSent === false) toast.error('The SMS with payment details did not go. Send it again from the tenant’s page.', { duration: 8000 })
      qc.invalidateQueries({ queryKey: ['properties'] }); qc.invalidateQueries({ queryKey: ['property'] })
      refresh(); onClose()
    },
    onError: (e) => setError(errorMessage(e)),
  })

  const submit = () => {
    setError(null)
    const e: Partial<Record<keyof TenantForm, string>> = {}
    if (!editing && !f.unit_id) e.unit_id = 'Choose a vacant unit'
    if (f.full_name.trim().length < 3) e.full_name = "Enter the tenant's full name"
    const pe = phoneError(f.phone); if (pe) e.phone = pe
    if (f.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) e.email = 'Enter a valid email'
    if (!f.lease_start) e.lease_start = 'Enter the move-in date'
    if (f.lease_end && f.lease_end < f.lease_start) e.lease_end = 'Must be after the move-in date'
    if (!(Number(f.deposit_amount) >= 1)) e.deposit_amount = 'Every tenant must have a deposit'
    if (f.deposit_paid === null) e.deposit_paid = 'Say whether the deposit has been paid'
    setErrors(e)
    if (Object.keys(e).length === 0) save.mutate()
  }

  return (
    <Modal open={open} onClose={onClose} size="lg" title={editing ? 'Edit tenant' : 'Add a tenant'}
      subtitle={editing ? `${tenant?.unit?.property?.name ?? ''} · ${tenant?.unit?.unit_number ?? ''}` : 'Move a tenant into a vacant unit.'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={submit}>{editing ? 'Save changes' : 'Add tenant'}</Button></>}>
      <div className="space-y-4">
        {!editing && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Property">
              <Select value={f.propertyId} onChange={(e) => { set('propertyId', e.target.value); set('unit_id', '') }}>
                <option value="">Choose property</option>
                {properties.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            <Field label="Vacant unit" error={errors.unit_id} hint={property && !vacant.length ? 'No vacant units in this property' : undefined}>
              <Select value={f.unit_id} onChange={(e) => {
                set('unit_id', e.target.value)
                // A month's rent is the usual deposit: fill it in unless already typed
                const u = vacant.find((x) => x.id === e.target.value)
                const rent = property?.unit_type_groups?.find((g) => g.id === u?.unit_type_group_id)?.rent_amount ?? property?.default_rent
                if (rent && !f.deposit_amount) set('deposit_amount', String(rent))
              }} disabled={!property} invalid={!!errors.unit_id}>
                <option value="">{property ? 'Choose unit' : 'Choose a property first'}</option>
                {vacant.map((u) => <option key={u.id} value={u.id}>{u.unit_number}</option>)}
              </Select>
            </Field>
          </div>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Full name" error={errors.full_name}><Input value={f.full_name} onChange={(e) => set('full_name', e.target.value)} invalid={!!errors.full_name} /></Field>
          <Field label="Phone number" error={errors.phone}><PhoneInput value={f.phone} onChange={(v) => set('phone', v)} invalid={!!errors.phone} /></Field>
          <Field label="Email" optional error={errors.email}><Input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} invalid={!!errors.email} /></Field>
          <Field label="ID / passport number" optional><Input value={f.national_id} onChange={(e) => set('national_id', e.target.value.slice(0, 12))} /></Field>
          <Field label="Move-in date" error={errors.lease_start}><Input type="date" value={f.lease_start} onChange={(e) => set('lease_start', e.target.value)} invalid={!!errors.lease_start} /></Field>
          <Field label="Lease ends" optional error={errors.lease_end}><Input type="date" value={f.lease_end} onChange={(e) => set('lease_end', e.target.value)} invalid={!!errors.lease_end} /></Field>
          <Field label="Deposit" error={errors.deposit_amount} hint={!errors.deposit_amount && !editing ? 'Required. Filled with one month’s rent — change it if yours differs.' : undefined}><MoneyInput value={f.deposit_amount} onChange={(v) => set('deposit_amount', v)} invalid={!!errors.deposit_amount} /></Field>
          <Field label="Emergency contact" optional><Input value={f.emergency_contact} onChange={(e) => set('emergency_contact', e.target.value)} /></Field>
        </div>
        <Field label="Has the deposit been paid?" error={errors.deposit_paid}>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {([[true, 'Yes, it is paid', 'Recorded as held.'], [false, 'Not yet', 'Added to the tenant’s balance until paid.']] as const).map(([v, t, h]) => (
              <button key={t} type="button" onClick={() => set('deposit_paid', v)}
                className={cls('rounded-lg border px-3.5 py-2.5 text-left transition', f.deposit_paid === v ? 'border-ink-900 bg-ink-900 text-white' : 'border-ink-300 bg-white hover:border-ink-500')}>
                <div className="text-[15px] font-semibold">{t}</div>
                <div className={cls('text-[13.5px]', f.deposit_paid === v ? 'text-ink-300' : 'text-ink-500')}>{h}</div>
              </button>
            ))}
          </div>
        </Field>
        {!editing && (
          <Field label="Arrears brought forward" optional hint="Anything the tenant already owed before you started using FPESA MarketSync.">
            <MoneyInput value={f.opening_balance} onChange={(v) => set('opening_balance', v)} />
          </Field>
        )}
        {!editing && !!pay.data?.paybill && <Check checked={textPay} onChange={setTextPay} label="Text them how to pay: the paybill and their own account number." />}
        {error && <div className="border-l-4 border-bad-600 bg-bad-50 px-3.5 py-2.5 text-[14.5px] font-medium text-ink-900">{error}</div>}
      </div>
    </Modal>
  )
}

// ── Move a tenant out ─────────────────────────────────────────────────────

export function MoveOutModal({ open, onClose, tenant }: { open: boolean; onClose: () => void; tenant: Tenant | null }) {
  const qc = useQueryClient()
  const refresh = useRefreshMoney()
  const [moveOut, setMoveOut] = useState(today())
  const [refund, setRefund] = useState('')
  const [note, setNote] = useState('')
  useEffect(() => { if (open) { setMoveOut(today()); setRefund(''); setNote('') } }, [open])
  const go = useMutation({
    mutationFn: () => post(`/api/tenants/${tenant!.id}/move-out`, { move_out_date: moveOut, deposit_refunded: Number(refund) || 0, note }),
    onSuccess: () => { toast.success('Tenant moved out — unit is now vacant'); qc.invalidateQueries({ queryKey: ['properties'] }); refresh(); onClose() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  if (!tenant) return null
  return (
    <Modal open={open} onClose={onClose} title={`Move out ${tenant.full_name}`} subtitle={`${tenant.unit?.property?.name ?? ''} · ${tenant.unit?.unit_number ?? ''}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="danger" loading={go.isPending} onClick={() => go.mutate()}>Move out</Button></>}>
      <div className="space-y-4">
        {tenant.balance ? <div className="border-l-4 border-bad-600 bg-bad-50 px-3.5 py-2.5 text-[14.5px] font-medium text-ink-900">This tenant still owes {kes(tenant.balance)}. The balance stays on their statement.</div> : null}
        <Field label="Move-out date"><Input type="date" value={moveOut} onChange={(e) => setMoveOut(e.target.value)} /></Field>
        <Field label="Deposit refunded" hint={tenant.deposit_amount ? `Deposit held: ${kes(tenant.deposit_amount)}` : undefined}><MoneyInput value={refund} onChange={setRefund} /></Field>
        <Field label="Note" optional><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Condition of the unit, deductions…" /></Field>
      </div>
    </Modal>
  )
}

// ── Tenant statement (ledger) ─────────────────────────────────────────────

export function StatementModal({ open, onClose, tenantId }: { open: boolean; onClose: () => void; tenantId: string | null }) {
  const refresh = useRefreshMoney()
  const q = useQuery({ queryKey: ['statement', tenantId], queryFn: () => get<Statement>(`/api/billing/statement/${tenantId}`), enabled: open && !!tenantId })
  const [adding, setAdding] = useState(false)
  const [waiving, setWaiving] = useState<Statement['lines'][number] | null>(null)
  const [desc, setDesc] = useState('')
  const [amt, setAmt] = useState('')
  const add = useMutation({
    mutationFn: () => post('/api/billing/charges', { tenant_id: tenantId, description: desc.trim(), amount: Number(amt) }),
    onSuccess: () => { toast.success('Charge added'); setAdding(false); setDesc(''); setAmt(''); refresh() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const waive = useMutation({
    mutationFn: (id: string) => post(`/api/billing/charges/${id}/waive`),
    onSuccess: () => { toast.success('Charge waived'); setWaiving(null); refresh() },
    onError: (e) => { setWaiving(null); toast.error(errorMessage(e)) },
  })
  const s = q.data
  return (
    <Modal open={open} onClose={onClose} size="xl" title={s ? s.tenant.full_name : 'Statement'}
      subtitle={s ? `${s.property.name} · ${s.unit.unit_number} · Account ${s.unit.account}` : undefined}>
      {!s ? <Loading /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            {[['Billed', s.totals.charged, ''], ['Paid', s.totals.paid, 'text-ok-700'], [s.totals.balance < 0 ? 'In credit' : 'Balance', Math.abs(s.totals.balance), s.totals.balance > 0 ? 'text-bad-700' : 'text-ok-700']].map(([l, v, c]) => (
              <div key={String(l)} className="rounded-lg bg-ink-50 p-3"><div className="text-[13px] text-ink-500">{l}</div><div className={cls('num text-[16px] font-bold sm:text-[18px]', String(c))}>{kes(Number(v))}</div></div>
            ))}
          </div>
          {adding ? (
            <div className="grid grid-cols-1 gap-3 rounded-lg border border-ink-200 p-3 sm:grid-cols-[1fr_180px_auto]">
              <Input placeholder="What is it for? e.g. Broken window" value={desc} onChange={(e) => setDesc(e.target.value)} autoFocus />
              <MoneyInput value={amt} onChange={setAmt} />
              <div className="flex gap-2"><Button variant="secondary" onClick={() => setAdding(false)}>Cancel</Button><Button loading={add.isPending} onClick={() => add.mutate()}>Add</Button></div>
            </div>
          ) : (
            <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>Add a charge</Button>
          )}
          <div className="overflow-hidden rounded-lg border border-ink-200">
            <table className="hidden w-full text-[14.5px] sm:table">
              <thead className="bg-ink-50"><tr><th className="th">Date</th><th className="th">Details</th><th className="th text-right">Charge</th><th className="th text-right">Paid</th><th className="th text-right">Balance</th><th className="th" /></tr></thead>
              <tbody className="divide-y divide-ink-200">
                {s.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="td whitespace-nowrap text-ink-600">{date(l.date)}</td>
                    <td className="td"><div className="font-medium text-ink-900">{l.description}</div>{l.ref && <div className="text-[13px] text-ink-500">{l.ref}</div>}</td>
                    <td className="td num text-right">{l.debit ? kes(l.debit) : ''}</td>
                    <td className="td num text-right text-ok-700">{l.credit ? kes(l.credit) : ''}</td>
                    <td className="td num text-right font-semibold">{kes(l.balance)}</td>
                    <td className="td w-10">{l.kind === 'charge' && l.debit > 0 && <button title="Waive" aria-label={`Waive ${l.description}`} onClick={() => setWaiving(l)} className="rounded-lg p-1.5 text-ink-500 hover:bg-ink-100 hover:text-bad-600"><Trash2 className="h-4 w-4" /></button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="divide-y divide-ink-200 sm:hidden">
              {s.lines.map((l) => (
                <li key={l.id} className="flex items-start justify-between gap-3 p-3">
                  <div className="min-w-0"><div className="text-[14.5px] font-medium">{l.description}</div><div className="text-[13px] text-ink-500">{date(l.date)}{l.ref ? ` · ${l.ref}` : ''}</div></div>
                  <div className="shrink-0 text-right">
                    <div className={cls('num text-[14.5px] font-semibold', l.credit ? 'text-ok-700' : '')}>{l.credit ? `+${kes(l.credit)}` : kes(l.debit)}</div>
                    <div className="num text-[13px] text-ink-500">Bal {kes(l.balance)}</div>
                    {l.kind === 'charge' && l.debit > 0 && <button onClick={() => setWaiving(l)} className="mt-1 py-1 text-[13.5px] font-semibold text-ink-600 underline underline-offset-2">Waive</button>}
                  </div>
                </li>
              ))}
            </ul>
            {s.lines.length === 0 && <p className="p-6 text-center text-[15px] text-ink-500">No charges or payments yet.</p>}
          </div>
          <Confirm open={!!waiving} onClose={() => setWaiving(null)} onConfirm={() => waiving && waive.mutate(waiving.id)} loading={waive.isPending} danger confirmLabel="Waive charge"
            title={`Waive ${kes(waiving?.debit)}?`} text={`${waiving?.description ?? ''} comes off what ${s.tenant.full_name} owes. This cannot be undone.`} />
        </div>
      )}
    </Modal>
  )
}

// ── Add or edit an owner ──────────────────────────────────────────────────

export function OwnerModal({ open, onClose, owner, onSaved }: { open: boolean; onClose: () => void; owner?: Owner | null; onSaved?: (o: Owner) => void }) {
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!open) return
    setName(owner?.full_name ?? ''); setPhone(localDigits(owner?.phone)); setEmail(owner?.email ?? ''); setErrors({}); setError(null)
  }, [open, owner])
  const save = useMutation({
    mutationFn: async () => {
      const body = { full_name: name.trim(), phone: `+254${phone}`, email: email.trim() || null }
      const res = owner ? await api.patch<{ data: Owner }>(`/api/owners/${owner.id}`, body) : await api.post<{ data: Owner }>('/api/owners', body)
      return res.data.data
    },
    onSuccess: (o) => { toast.success(owner ? 'Owner updated' : 'Owner added'); qc.invalidateQueries({ queryKey: ['owners'] }); onSaved?.(o); onClose() },
    onError: (e) => setError(errorMessage(e)),
  })
  const submit = () => {
    const e: Record<string, string> = {}
    if (name.trim().length < 3) e.name = "Enter the owner's full name"
    const pe = phoneError(phone); if (pe) e.phone = pe
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) e.email = 'Enter a valid email'
    setErrors(e)
    if (!Object.keys(e).length) save.mutate()
  }
  return (
    <Modal open={open} onClose={onClose} title={owner ? 'Edit owner' : 'Add an owner'} subtitle="The landlord who receives monthly statements."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={submit}>{owner ? 'Save' : 'Add owner'}</Button></>}>
      <div className="space-y-4">
        <Field label="Full name" error={errors.name}><Input value={name} onChange={(e) => setName(e.target.value)} invalid={!!errors.name} autoFocus /></Field>
        <Field label="Phone number" error={errors.phone} hint="Statements are sent to this number by SMS"><PhoneInput value={phone} onChange={setPhone} invalid={!!errors.phone} /></Field>
        <Field label="Email" optional error={errors.email}><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} invalid={!!errors.email} /></Field>
        {error && <div className="border-l-4 border-bad-600 bg-bad-50 px-3.5 py-2.5 text-[14.5px] font-medium text-ink-900">{error}</div>}
      </div>
    </Modal>
  )
}
