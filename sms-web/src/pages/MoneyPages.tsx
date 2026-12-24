import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { AlertTriangle, Banknote, ChevronLeft, ChevronRight, Download, Droplets, Plus, Trash2, Wallet, Wrench, Zap } from 'lucide-react'
import { api, errorMessage, get, getPaged, post } from '../lib/api'
import type { Board, Expense, Payment, ReadingSheet, Unmatched } from '../lib/types'
import { useProperties, useProperty } from '../lib/queries'
import { cls, date, dateTime, downloadCsv, kes, monthLabel, plural, thisMonth } from '../lib/format'
import { Badge, Button, Card, Confirm, Empty, ErrorBox, Field, Input, Loading, Modal, MoneyInput, MonthPicker, PageHeader, SearchInput, Select, Stat, Tabs } from '../components/ui'
import { RecordPaymentModal, useRefreshMoney } from '../components/forms'
import { TokenMeters } from '../components/TokenMeters'

const METHOD: Record<string, string> = { paybill: 'M-Pesa', mpesa_stk: 'M-Pesa prompt', cash: 'Cash', bank: 'Bank', kopokopo: 'M-Pesa' }

// ── Payments ──────────────────────────────────────────────────────────────

export function PaymentsPage() {
  const [params, setParams] = useSearchParams()
  const tab = (params.get('tab') as 'all' | 'unmatched') ?? 'all'
  const unmatched = useQuery({ queryKey: ['unmatched'], queryFn: () => get<Unmatched[]>('/api/payments/unmatched'), refetchInterval: 60_000 })
  const recording = params.get('record') === '1'
  return (
    <div>
      <PageHeader title="Payments" subtitle="Every payment is recorded against the tenant the moment it arrives."
        actions={<Button icon={<Banknote className="h-4 w-4" />} onClick={() => setParams({ record: '1' })}>Record payment</Button>} />
      <div className="mb-4">
        <Tabs value={tab} onChange={(v) => setParams(v === 'all' ? {} : { tab: v })} items={[
          { value: 'all', label: 'All payments' },
          { value: 'unmatched', label: <span className="flex items-center gap-1.5">Unmatched {!!unmatched.data?.length && <span className="rounded-full bg-bad-600 px-1.5 text-[11px] text-white">{unmatched.data.length}</span>}</span> },
        ]} />
      </div>
      {tab === 'all' ? <PaymentList /> : <UnmatchedList rows={unmatched.data} loading={unmatched.isLoading} />}
      <RecordPaymentModal open={recording} onClose={() => setParams(tab === 'all' ? {} : { tab })} />
    </div>
  )
}

function PaymentList() {
  const properties = useProperties()
  const refresh = useRefreshMoney()
  const [month, setMonth] = useState(thisMonth())
  const [propertyId, setPropertyId] = useState('')
  const [method, setMethod] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [voiding, setVoiding] = useState<Payment | null>(null)
  const [reason, setReason] = useState('')
  useEffect(() => setPage(1), [month, propertyId, method, search])

  const summary = useQuery({
    queryKey: ['payment-summary', month],
    queryFn: () => get<{ financials: { gross_collected: number; platform_fee: number; agent_earnings: number; paid_out: number; payout_pending: number }; payments: { count: number } }>('/api/payments/summary', { month }),
  })
  const list = useQuery({
    queryKey: ['payments', month, propertyId, method, search, page],
    queryFn: () => getPaged<Payment>('/api/payments', { month, propertyId: propertyId || undefined, payment_method: method || undefined, search: search.trim() || undefined, page, pageSize: 50 }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  })
  const voidIt = useMutation({
    mutationFn: () => api.patch(`/api/payments/${voiding!.id}/void`, { reason }),
    onSuccess: () => { toast.success('Payment voided'); setVoiding(null); setReason(''); refresh() },
    onError: (e) => toast.error(errorMessage(e)),
  })

  const rows = list.data?.rows ?? []
  const pages = Math.max(1, Math.ceil((list.data?.meta.total ?? 0) / 50))
  const f = summary.data?.financials

  const exportCsv = () => downloadCsv(`payments-${month}.csv`, [
    ['Date', 'Tenant', 'Property', 'Unit', 'Method', 'Receipt', 'Amount', 'Platform fee', 'To agent', 'Payout', 'Voided'],
    ...rows.map((p) => [dateTime(p.created_at), p.tenant?.full_name ?? p.payer_name, p.property?.name, p.unit?.unit_number, METHOD[p.payment_method], p.mpesa_receipt, p.gross_amount, p.platform_fee, p.agent_amount, p.payout_status, p.is_voided ? 'yes' : '']),
  ])

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <MonthPicker value={month} onChange={setMonth} />
        <Button variant="secondary" icon={<Download className="h-4 w-4" />} onClick={exportCsv} disabled={!rows.length}>Export</Button>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Collected" value={kes(f?.gross_collected)} hint={plural(summary.data?.payments.count ?? 0, 'payment', 'payments')} />
        <Stat label="Platform fee (0.5%)" value={kes(f?.platform_fee)} />
        <Stat label="Paid to your bank" value={kes(f?.paid_out)} tone="ok" />
        <Stat label="Payout on the way" value={kes(f?.payout_pending)} tone={f?.payout_pending ? 'warn' : 'ink'} />
      </div>
      <div className="grid gap-2.5 sm:grid-cols-[1fr_200px_180px]">
        <SearchInput value={search} onChange={setSearch} placeholder="Search tenant, unit, phone or receipt" />
        <Select value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
          <option value="">All properties</option>
          {properties.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <Select value={method} onChange={(e) => setMethod(e.target.value)}>
          <option value="">All methods</option>
          <option value="paybill">M-Pesa paybill</option>
          <option value="mpesa_stk">M-Pesa prompt</option>
          <option value="cash">Cash</option>
          <option value="bank">Bank</option>
        </Select>
      </div>

      {list.isLoading ? <Loading /> : (list.isError && !list.data) ? <ErrorBox message="Could not load payments." onRetry={() => list.refetch()} /> : rows.length === 0 ? (
        <div className="card"><Empty icon={<Wallet className="h-5 w-5" />} title="No payments" text={`Nothing recorded for ${monthLabel(month)} with these filters.`} /></div>
      ) : (
        <>
          <div className="card hidden p-0 md:block">
            <table className="w-full text-[14px]">
              <thead className="border-b border-ink-200 bg-ink-50/70"><tr><th className="th">Date</th><th className="th">Tenant</th><th className="th">Method</th><th className="th text-right">Amount</th><th className="th text-right">To you</th><th className="th">Status</th><th className="th" /></tr></thead>
              <tbody className="divide-y divide-ink-100">
                {rows.map((p) => (
                  <tr key={p.id} className={cls(p.is_voided && 'opacity-50')}>
                    <td className="td whitespace-nowrap text-ink-600">{dateTime(p.created_at)}</td>
                    <td className="td"><div className={cls('font-semibold', p.is_voided && 'line-through')}>{p.tenant?.full_name ?? p.payer_name ?? '—'}</div><div className="text-[12.5px] text-ink-500">{p.property?.name} · {p.unit?.unit_number}</div></td>
                    <td className="td"><div>{METHOD[p.payment_method] ?? p.payment_method}</div>{p.mpesa_receipt && <div className="font-mono text-[12px] text-ink-500">{p.mpesa_receipt}</div>}</td>
                    <td className="td num text-right font-semibold">{kes(p.gross_amount)}</td>
                    <td className="td num text-right text-ink-600">{kes(p.agent_amount)}</td>
                    <td className="td">{p.is_voided ? <Badge status="failed">Voided</Badge> : <span title={p.payout_error ?? undefined}><Badge status={p.payout_status} /></span>}</td>
                    <td className="td text-right">{!p.is_voided && p.payout_status === 'none' && <button className="text-[12.5px] font-semibold text-ink-500 hover:text-bad-700" onClick={() => setVoiding(p)}>Void</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-2.5 md:hidden">
            {rows.map((p) => (
              <li key={p.id} className={cls('card p-4', p.is_voided && 'opacity-60')}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className={cls('truncate text-[15px] font-bold', p.is_voided && 'line-through')}>{p.tenant?.full_name ?? p.payer_name ?? '—'}</div>
                    <div className="text-[13px] text-ink-600">{p.property?.name} · {p.unit?.unit_number}</div>
                    <div className="text-[12px] text-ink-500">{dateTime(p.created_at)} · {METHOD[p.payment_method]}{p.mpesa_receipt ? ` · ${p.mpesa_receipt}` : ''}</div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="num text-[16px] font-bold">{kes(p.gross_amount)}</div>
                    {p.is_voided ? <Badge status="failed">Voided</Badge> : <Badge status={p.payout_status} />}
                  </div>
                </div>
                {!p.is_voided && p.payout_status === 'none' && <button className="mt-2 text-[12.5px] font-semibold text-ink-500" onClick={() => setVoiding(p)}>Void this entry</button>}
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <div className="flex items-center justify-between text-[13.5px] text-ink-600">
              <span>Page {page} of {pages}</span>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)} icon={<ChevronLeft className="h-4 w-4" />}>Prev</Button>
                <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next<ChevronRight className="h-4 w-4" /></Button>
              </div>
            </div>
          )}
        </>
      )}
      <Modal open={!!voiding} onClose={() => setVoiding(null)} title="Void this payment?" subtitle={voiding ? `${kes(voiding.gross_amount)} · ${voiding.tenant?.full_name ?? ''}` : ''}
        footer={<><Button variant="secondary" onClick={() => setVoiding(null)}>Cancel</Button><Button variant="danger" loading={voidIt.isPending} disabled={reason.trim().length < 3} onClick={() => voidIt.mutate()}>Void payment</Button></>}>
        <p className="mb-3 text-[14px] text-ink-600">Use this for an entry made by mistake. It stays in the records, crossed out, and no longer counts toward the tenant's balance.</p>
        <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Entered twice" autoFocus /></Field>
      </Modal>
    </div>
  )
}

function UnmatchedList({ rows, loading }: { rows?: Unmatched[]; loading: boolean }) {
  const properties = useProperties()
  const refresh = useRefreshMoney()
  const [assign, setAssign] = useState<Unmatched | null>(null)
  const [propertyId, setPropertyId] = useState('')
  const [unitId, setUnitId] = useState('')
  const board = useQuery({ queryKey: ['board', propertyId, thisMonth()], queryFn: () => get<Board>(`/api/billing/board/${propertyId}`), enabled: !!propertyId })
  const go = useMutation({
    mutationFn: () => post(`/api/payments/unmatched/${assign!.id}/assign`, { unitId }),
    onSuccess: () => { toast.success('Payment assigned'); setAssign(null); refresh() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  if (loading) return <Loading />
  if (!rows?.length) return <div className="card"><Empty icon={<Wallet className="h-5 w-5" />} title="All payments matched" text="When a tenant types a wrong account number, the payment waits here for you to assign it." /></div>
  return (
    <div className="space-y-3">
      <div className="flex gap-2.5 rounded-xl bg-warn-50 px-4 py-3 text-[13.5px] text-warn-700"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />These payments reached the paybill with an account number that didn't match a unit. Assign each to the right unit — it's then recorded and paid out like any other.</div>
      {rows.map((s) => (
        <div key={s.id} className="card flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="num text-[17px] font-bold">{kes(s.amount)}</div>
            <div className="text-[13px] text-ink-600">{s.payer_name ?? 'Unknown payer'} · typed <b className="font-mono">{s.bill_ref || '(blank)'}</b></div>
            <div className="text-[12px] text-ink-500">{s.trans_id} · {dateTime(s.trans_time ?? s.created_at)}</div>
            {!!s.suggestions?.length && <div className="mt-1 text-[12.5px] text-ink-700">Probably unit {s.suggestions.slice(0, 3).map((x) => x.unit).join(' or ')} of {s.suggestions[0].property}</div>}
          </div>
          <Button onClick={() => {
            setAssign(s); setUnitId('')
            // Pre-select the building the account points to
            const p = properties.data?.find((x) => x.name === s.suggestions?.[0]?.property)
            setPropertyId(p?.id ?? '')
          }}>Assign to unit</Button>
        </div>
      ))}
      <Modal open={!!assign} onClose={() => setAssign(null)} title="Assign payment" subtitle={assign ? `${kes(assign.amount)} from ${assign.payer_name ?? 'unknown'}` : ''}
        footer={<><Button variant="secondary" onClick={() => setAssign(null)}>Cancel</Button><Button disabled={!unitId} loading={go.isPending} onClick={() => go.mutate()}>Assign</Button></>}>
        <div className="space-y-4">
          <Field label="Property"><Select value={propertyId} onChange={(e) => { setPropertyId(e.target.value); setUnitId('') }}><option value="">Choose property</option>{properties.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          <Field label="Unit"><Select value={unitId} onChange={(e) => setUnitId(e.target.value)} disabled={!propertyId}><option value="">Choose unit</option>{board.data?.units.filter((u) => u.tenant).map((u) => <option key={u.unit_id} value={u.unit_id}>{u.unit_number} — {u.tenant?.name}</option>)}</Select></Field>
        </div>
      </Modal>
    </div>
  )
}

// ── Water & electricity ───────────────────────────────────────────────────

export function UtilitiesPage() {
  const qc = useQueryClient()
  const properties = useProperties()
  const [propertyId, setPropertyId] = useState('')
  const [utility, setUtility] = useState<'water' | 'electricity'>('water')
  const [month, setMonth] = useState(thisMonth())
  const [rate, setRate] = useState('')
  const [values, setValues] = useState<Record<string, { prev: string; cur: string }>>({})
  useEffect(() => { if (!propertyId && properties.data?.length) setPropertyId(properties.data[0].id) }, [properties.data, propertyId])
  const property = useProperty(propertyId || undefined)

  const sheet = useQuery({
    queryKey: ['readings', propertyId, utility, month],
    queryFn: () => get<ReadingSheet>(`/api/billing/readings/${propertyId}`, { utility, month }),
    enabled: !!propertyId,
  })
  useEffect(() => {
    if (!sheet.data) return
    setRate(sheet.data.rate ? String(sheet.data.rate) : '')
    setValues(Object.fromEntries(sheet.data.units.map((u) => [u.unit_id, { prev: u.previous_reading != null ? String(u.previous_reading) : '', cur: u.current_reading != null ? String(u.current_reading) : '' }])))
  }, [sheet.data])

  const save = useMutation({
    mutationFn: () => post<{ billed: number; total: number }>(`/api/billing/readings/${propertyId}`, {
      utility, month, rate: Number(rate),
      readings: Object.entries(values).filter(([, v]) => v.cur !== '').map(([unit_id, v]) => ({ unit_id, previous_reading: v.prev === '' ? 0 : Number(v.prev), current_reading: Number(v.cur) })),
    }),
    onSuccess: (r) => {
      toast.success(`${r.billed} tenant${r.billed === 1 ? '' : 's'} billed ${kes(r.total)}`)
      for (const k of ['readings', 'board', 'overview', 'tenants', 'statement', 'property', 'properties']) qc.invalidateQueries({ queryKey: [k] })
    },
    onError: (e) => toast.error(errorMessage(e)),
  })

  const r = Number(rate) || 0
  const totals = useMemo(() => Object.values(values).reduce((s, v) => {
    const c = Number(v.cur), p = Number(v.prev || 0)
    return v.cur !== '' && c >= p ? s + Math.round((c - p) * r) : s
  }, 0), [values, r])
  const mode = utility === 'water' ? property.data?.water_billing : property.data?.electricity_billing
  const allTokens = utility === 'electricity' && sheet.data?.billing === 'token'
  const unitLabel = utility === 'water' ? 'm³' : 'kWh'

  return (
    <div>
      <PageHeader title="Water & electricity" subtitle="Meter readings, and meter numbers for tenants who buy their own tokens." />
      {properties.data?.length === 0 ? <div className="card"><Empty title="No properties yet" /></div> : (
        <div className="space-y-4">
          <div className="flex flex-col gap-2.5 lg:flex-row lg:flex-wrap lg:items-center">
            <Select value={propertyId} onChange={(e) => setPropertyId(e.target.value)} className="lg:w-64">{properties.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
            <Tabs className="shrink-0 self-start lg:self-auto" value={utility} onChange={setUtility} items={[{ value: 'water', label: <span className="flex items-center gap-1.5"><Droplets className="h-4 w-4" />Water</span> }, { value: 'electricity', label: <span className="flex items-center gap-1.5"><Zap className="h-4 w-4" />Electricity</span> }]} />
            <MonthPicker value={month} onChange={setMonth} />
          </div>
          {mode === 'flat' && <div className="rounded-xl bg-ink-100 px-4 py-3 text-[13.5px] text-ink-700">This property bills {utility} at a fixed amount each month. Saving readings here switches it to billing by meter.</div>}
          {mode === 'none' && <div className="rounded-xl bg-ink-100 px-4 py-3 text-[13.5px] text-ink-700">{utility === 'water' ? 'Water' : 'Electricity'} is currently included in rent here. Saving readings switches this property to billing by meter.</div>}
          {allTokens && <div className="rounded-xl bg-ink-100 px-4 py-3 text-[13.5px] text-ink-700">Tenants here buy prepaid tokens. To bill electricity another way, change it under <Link className="font-semibold underline" to={`/properties/${propertyId}?tab=settings`}>Billing settings</Link>.</div>}
          {sheet.isLoading ? <Loading /> : !sheet.data ? <ErrorBox message="Could not load readings." onRetry={() => sheet.refetch()} /> : allTokens ? null : (
            <Card pad={false} title={`${monthLabel(month)} readings`} action={
              <div className="flex items-center gap-2"><span className="hidden text-[13px] text-ink-500 sm:inline">Price per {unitLabel}</span><div className="w-36"><MoneyInput value={rate} onChange={setRate} /></div></div>}>
              <div className="divide-y divide-ink-100">
                <div className="hidden grid-cols-[1fr_1.2fr_1fr_1fr_.8fr_1fr] gap-3 bg-ink-50/70 px-5 py-2.5 md:grid">
                  {['Unit', 'Tenant', 'Previous', 'Current', 'Used', 'Amount'].map((h) => <div key={h} className="text-[11px] font-semibold uppercase tracking-wide text-ink-500">{h}</div>)}
                </div>
                {sheet.data.units.map((u) => {
                  const v = values[u.unit_id] ?? { prev: '', cur: '' }
                  const used = v.cur !== '' ? Number(v.cur) - Number(v.prev || 0) : null
                  const bad = used !== null && used < 0
                  if (u.token) return (
                    <div key={u.unit_id} className="grid grid-cols-2 items-center gap-3 px-4 py-3 md:grid-cols-[1fr_1.2fr_1fr_1fr_.8fr_1fr] md:px-5">
                      <div className="font-semibold">{u.unit_number}</div>
                      <div className="truncate text-right text-[13.5px] text-ink-600 md:text-left">{u.tenant?.name ?? <span className="text-ink-400">Vacant</span>}</div>
                      <div className="col-span-2 text-[13.5px] text-ink-500 md:col-span-4">Buys tokens, nothing to bill</div>
                    </div>
                  )
                  return (
                    <div key={u.unit_id} className="grid grid-cols-2 items-center gap-3 px-4 py-3 md:grid-cols-[1fr_1.2fr_1fr_1fr_.8fr_1fr] md:px-5">
                      <div className="font-semibold">{u.unit_number}{u.saved && <span className="ml-2 text-[11px] font-semibold text-ok-700">saved</span>}</div>
                      <div className="truncate text-right text-[13.5px] text-ink-600 md:text-left">{u.tenant?.name ?? <span className="text-ink-400">Vacant</span>}</div>
                      <Input inputMode="decimal" className="h-10" placeholder="Previous" value={v.prev} onChange={(e) => setValues({ ...values, [u.unit_id]: { ...v, prev: e.target.value.replace(/[^\d.]/g, '') } })} />
                      <Input inputMode="decimal" className={cls('h-10', bad && 'input-invalid')} placeholder="Current" value={v.cur} onChange={(e) => setValues({ ...values, [u.unit_id]: { ...v, cur: e.target.value.replace(/[^\d.]/g, '') } })} />
                      <div className="num text-[13.5px] text-ink-600">{used === null ? '—' : bad ? <span className="text-bad-700">Lower than previous</span> : `${Math.round(used * 100) / 100} ${unitLabel}`}</div>
                      <div className="num text-right font-semibold md:text-left">{used !== null && !bad && u.tenant ? kes(Math.round(used * r)) : '—'}</div>
                    </div>
                  )
                })}
              </div>
              <div className="flex flex-col gap-3 border-t border-ink-200 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div className="text-[14px]">Total to bill: <b className="num">{kes(totals)}</b></div>
                <Button loading={save.isPending} disabled={!r} onClick={() => save.mutate()}>Save & bill tenants</Button>
              </div>
            </Card>
          )}
          {utility === 'electricity' && sheet.data?.utility === 'electricity' && sheet.data.units.length > 0 && <TokenMeters key={propertyId} sheet={sheet.data} propertyId={propertyId} />}
        </div>
      )}
    </div>
  )
}

// ── Expenses (repairs and maintenance) ────────────────────────────────────

export function ExpensesPage() {
  const qc = useQueryClient()
  const properties = useProperties()
  const [month, setMonth] = useState(thisMonth())
  const [propertyId, setPropertyId] = useState('')
  const [adding, setAdding] = useState(false)
  const [del, setDel] = useState<Expense | null>(null)
  const [form, setForm] = useState({ property_id: '', unit_id: '', description: '', amount: '' })
  const [y, m] = month.split('-').map(Number)
  const list = useQuery({
    queryKey: ['expenses', month, propertyId],
    queryFn: () => get<Expense[]>('/api/maintenance', { month: m, year: y, propertyId: propertyId || undefined }),
  })
  const formProperty = useProperty(form.property_id || undefined)
  const save = useMutation({
    mutationFn: () => post('/api/maintenance', { ...form, unit_id: form.unit_id || undefined, amount: Number(form.amount), month: m, year: y }),
    onSuccess: () => { toast.success('Expense recorded'); setAdding(false); qc.invalidateQueries({ queryKey: ['expenses'] }); qc.invalidateQueries({ queryKey: ['overview'] }); qc.invalidateQueries({ queryKey: ['reports'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const remove = useMutation({
    mutationFn: () => api.delete(`/api/maintenance/${del!.id}`),
    onSuccess: () => { toast.success('Expense removed'); setDel(null); qc.invalidateQueries({ queryKey: ['expenses'] }); qc.invalidateQueries({ queryKey: ['overview'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const total = (list.data ?? []).reduce((s, e) => s + e.amount, 0)
  return (
    <div>
      <PageHeader title="Expenses" subtitle="Repairs and costs paid on behalf of owners. They're deducted on the owner statement."
        actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => { setForm({ property_id: propertyId || properties.data?.[0]?.id || '', unit_id: '', description: '', amount: '' }); setAdding(true) }}>Record expense</Button>} />
      <div className="mb-4 flex flex-col gap-2.5 sm:flex-row sm:items-center">
        <MonthPicker value={month} onChange={setMonth} />
        <Select value={propertyId} onChange={(e) => setPropertyId(e.target.value)} className="sm:w-64"><option value="">All properties</option>{properties.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
        <div className="text-[14px] text-ink-600 sm:ml-auto">Total: <b className="num text-ink-900">{kes(total)}</b></div>
      </div>
      {list.isLoading ? <Loading /> : !list.data?.length ? (
        <div className="card"><Empty icon={<Wrench className="h-5 w-5" />} title="No expenses this month" /></div>
      ) : (
        <div className="card divide-y divide-ink-100 p-0">
          {list.data.map((e) => (
            <div key={e.id} className="flex items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
              <div className="min-w-0"><div className="truncate font-semibold">{e.description}</div><div className="text-[12.5px] text-ink-500">{e.property?.name}{e.unit ? ` · ${e.unit.unit_number}` : ''} · {date(e.created_at)}</div></div>
              <div className="flex shrink-0 items-center gap-2"><span className="num font-bold">{kes(e.amount)}</span><button onClick={() => setDel(e)} className="rounded-lg p-2 text-ink-400 hover:bg-ink-100 hover:text-bad-600" aria-label="Remove"><Trash2 className="h-4 w-4" /></button></div>
            </div>
          ))}
        </div>
      )}
      <Modal open={adding} onClose={() => setAdding(false)} title="Record an expense" subtitle={monthLabel(month)}
        footer={<><Button variant="secondary" onClick={() => setAdding(false)}>Cancel</Button><Button loading={save.isPending} onClick={() => save.mutate()}>Save</Button></>}>
        <div className="space-y-4">
          <Field label="Property"><Select value={form.property_id} onChange={(e) => setForm({ ...form, property_id: e.target.value, unit_id: '' })}>{properties.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          <Field label="Unit" optional><Select value={form.unit_id} onChange={(e) => setForm({ ...form, unit_id: e.target.value })}><option value="">Whole property</option>{[...(formProperty.data?.units ?? [])].sort((a, b) => a.unit_number.localeCompare(b.unit_number, undefined, { numeric: true })).map((u) => <option key={u.id} value={u.id}>{u.unit_number}</option>)}</Select></Field>
          <Field label="What was it for?"><Input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="e.g. Plumbing repair, Unit A3" /></Field>
          <Field label="Amount"><MoneyInput value={form.amount} onChange={(v) => setForm({ ...form, amount: v })} /></Field>
        </div>
      </Modal>
      <Confirm open={!!del} onClose={() => setDel(null)} onConfirm={() => remove.mutate()} loading={remove.isPending} danger confirmLabel="Remove" title="Remove this expense?" text={del ? `${del.description} — ${kes(del.amount)}` : ''} />
    </div>
  )
}
