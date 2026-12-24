import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { CheckCircle2, Download, ExternalLink, FileText, Printer, RefreshCw, Send } from 'lucide-react'
import { API_URL, errorMessage, fetchBlob, get, getPaged, post, printBlob, saveBlob } from '../lib/api'
import type { Report, Tenant } from '../lib/types'
import { useOwners, useProperties } from '../lib/queries'
import { cls, date, dateTime, downloadCsv, kes, monthLabel, prettyPhone, shiftMonth, thisMonth } from '../lib/format'
import { Badge, Button, Empty, ErrorBox, Loading, MonthPicker, PageHeader, Select, Tabs } from '../components/ui'

/** Runs tasks a few at a time. */
async function pool<T>(items: T[], size: number, fn: (t: T) => Promise<unknown>) {
  const queue = [...items]
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift()!)
  }))
}

// ── Owner statements ──────────────────────────────────────────────────────

export function ReportsPage() {
  const qc = useQueryClient()
  const properties = useProperties()
  const [month, setMonth] = useState(shiftMonth(thisMonth(), -1))
  const [busy, setBusy] = useState<string | null>(null)
  const [y, m] = month.split('-').map(Number)

  // Opening the page brings every property's statement for the month up to date and saves it.
  const reports = useQuery({
    queryKey: ['reports', month, properties.data?.map((p) => p.id).join(',')],
    enabled: !!properties.data,
    queryFn: async () => {
      await pool(properties.data ?? [], 4, (p) => post('/api/reports/generate', { propertyId: p.id, monthYear: month }).catch(() => null))
      return get<Report[]>('/api/reports', { month: m, year: y })
    },
    staleTime: 60_000,
  })

  const send = useMutation({
    mutationFn: (r: Report) => post<{ sentTo: string }>(`/api/reports/${r.id}/send`),
    onSuccess: (d) => { toast.success(`Statement sent to ${prettyPhone(d.sentTo)}`); qc.invalidateQueries({ queryKey: ['reports'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })

  const pdf = async (r: Report, action: 'download' | 'print') => {
    setBusy(`${r.id}:${action}`)
    try {
      const { blob, filename } = await fetchBlob(`/api/reports/${r.id}/pdf`)
      if (action === 'download') saveBlob(blob, filename)
      else printBlob(blob)
    } catch (e) {
      toast.error(errorMessage(e, 'Could not create the PDF'))
    } finally {
      setBusy(null)
    }
  }

  const rows = reports.data ?? []
  const totals = rows.reduce((s, r) => ({ collected: s.collected + r.total_collected, net: s.net + r.net_to_owner, expected: s.expected + r.total_expected }), { collected: 0, net: 0, expected: 0 })

  const exportCsv = () => downloadCsv(`owner-statements-${month}.csv`, [
    ['Property', 'Month', 'Expected', 'Collected', 'Collection %', 'Platform fee', 'Management fee', 'Expenses', 'Net to owner', 'Sent'],
    ...rows.map((r) => [r.property?.name, monthLabel(month), r.total_expected, r.total_collected, r.collection_rate, r.platform_fee_total, r.agent_fee_amount, r.maintenance_total, r.net_to_owner, r.sent_at ? dateTime(r.sent_at) : '']),
  ])

  return (
    <div>
      <PageHeader title="Owner statements" subtitle="Saved automatically from live payments and expenses. Owners get theirs by SMS on your send day."
        actions={<>
          <Button variant="secondary" icon={<RefreshCw className={cls('h-4 w-4', reports.isFetching && 'animate-spin')} />} onClick={() => reports.refetch()} disabled={reports.isFetching}>Refresh</Button>
          <Button variant="secondary" icon={<Download className="h-4 w-4" />} onClick={exportCsv} disabled={!rows.length}>Export CSV</Button>
        </>} />
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <MonthPicker value={month} onChange={setMonth} />
        {rows.length > 0 && (
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-[13.5px] text-ink-600">
            <span className="whitespace-nowrap">Collected <b className="num text-ink-900">{kes(totals.collected)}</b></span>
            <span className="whitespace-nowrap">Net to owners <b className="num text-ink-900">{kes(totals.net)}</b></span>
          </div>
        )}
      </div>

      {properties.isLoading || reports.isLoading ? <Loading label="Preparing statements…" /> : (reports.isError && !reports.data) ? <ErrorBox message="Could not load statements." onRetry={() => reports.refetch()} /> : rows.length === 0 ? (
        <div className="card"><Empty icon={<FileText className="h-5 w-5" />} title="No statements" text="Add a property to start producing owner statements." /></div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {rows.map((r) => (
            <div key={r.id} className="card p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate text-[16px] font-bold">{r.property?.name}</h3>
                  <p className="text-[12.5px] text-ink-500">{monthLabel(month)} · saved {dateTime(r.updated_at ?? r.created_at)}</p>
                </div>
                {r.sent_at ? <Badge status="delivered"><CheckCircle2 className="h-3 w-3" />Sent {date(r.sent_at, { day: 'numeric', month: 'short' })}</Badge> : <Badge status="vacant">Not sent</Badge>}
              </div>
              <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl bg-ink-50 px-1 py-2.5 sm:px-2.5"><div className="text-[11.5px] text-ink-500">Collected</div><div className="num whitespace-nowrap text-[12px] font-bold tracking-tight xs:text-[13px] sm:text-[14px]">{kes(r.total_collected)}</div></div>
                <div className="rounded-xl bg-ink-50 px-1 py-2.5 sm:px-2.5"><div className="text-[11.5px] text-ink-500">Rate</div><div className="num text-[12px] font-bold xs:text-[13px] sm:text-[14px]">{r.collection_rate}%</div></div>
                <div className="rounded-xl bg-ink-900 px-1 py-2.5 text-white sm:px-2.5"><div className="text-[11.5px] text-ink-400">Net to owner</div><div className="num whitespace-nowrap text-[12px] font-bold tracking-tight xs:text-[13px] sm:text-[14px]">{kes(r.net_to_owner)}</div></div>
              </div>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-500">
                <span>Fees {kes(r.platform_fee_total + r.agent_fee_amount)}</span><span>Expenses {kes(r.maintenance_total)}</span><span>Expected {kes(r.total_expected)}</span>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
                <Button size="sm" icon={<Download className="h-3.5 w-3.5" />} loading={busy === `${r.id}:download`} onClick={() => pdf(r, 'download')}>Download PDF</Button>
                <Button size="sm" variant="secondary" icon={<Printer className="h-3.5 w-3.5" />} loading={busy === `${r.id}:print`} onClick={() => pdf(r, 'print')}>Print</Button>
                <Button size="sm" variant="secondary" icon={<Send className="h-3.5 w-3.5" />} loading={send.isPending && send.variables?.id === r.id} onClick={() => send.mutate(r)}>{r.sent_at ? 'Send again' : 'Send to owner'}</Button>
                {r.owner_token && <a href={`${API_URL}/owner/report/${r.owner_token}`} target="_blank" rel="noreferrer"><Button size="sm" variant="ghost" icon={<ExternalLink className="h-3.5 w-3.5" />} className="w-full">Owner view</Button></a>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Records & exports ─────────────────────────────────────────────────────

type Entity = 'tenants' | 'properties' | 'owners'
type Order = 'recent' | 'earliest'

export function RecordsPage() {
  const [entity, setEntity] = useState<Entity>('tenants')
  const [order, setOrder] = useState<Order>('recent')
  const [status, setStatus] = useState<'active' | 'former' | 'all'>('active')
  const [propertyId, setPropertyId] = useState('')
  const properties = useProperties()
  const owners = useOwners()
  const tenants = useQuery({
    queryKey: ['tenants', 'records', status, propertyId, order],
    queryFn: () => getPaged<Tenant>('/api/tenants', { status, propertyId: propertyId || undefined, sort: order, page: 1, pageSize: 500 }),
    enabled: entity === 'tenants',
  })

  const table = useMemo(() => {
    const cmp = (a: string, b: string) => (order === 'recent' ? b.localeCompare(a) : a.localeCompare(b))
    if (entity === 'tenants') {
      return {
        head: ['Tenant', 'Phone', 'Property', 'Unit', 'Moved in', 'Moved out', 'Balance'],
        rows: (tenants.data?.rows ?? []).map((t) => [t.full_name, prettyPhone(t.phone), t.unit?.property?.name ?? '', t.unit?.unit_number ?? '', date(t.lease_start), t.move_out_date ? date(t.move_out_date) : t.is_active ? '' : '—', t.balance === null ? '' : kes(t.balance)]),
        raw: (tenants.data?.rows ?? []).map((t) => [t.full_name, t.phone, t.unit?.property?.name, t.unit?.unit_number, t.lease_start, t.move_out_date, t.balance]),
      }
    }
    if (entity === 'properties') {
      const list = [...(properties.data ?? [])].sort((a, b) => cmp(a.created_at, b.created_at))
      return {
        head: ['Property', 'Location', 'Code', 'Owner', 'Units', 'Occupied', 'Added'],
        rows: list.map((p) => [p.name, p.location, p.pay_code ?? '', p.owner?.full_name ?? '', String(p.units?.length ?? 0), String((p.units ?? []).filter((u) => u.status === 'occupied').length), date(p.created_at)]),
        raw: list.map((p) => [p.name, p.location, p.pay_code, p.owner?.full_name, p.units?.length ?? 0, (p.units ?? []).filter((u) => u.status === 'occupied').length, p.created_at.slice(0, 10)]),
      }
    }
    const list = [...(owners.data ?? [])].sort((a, b) => cmp(a.created_at, b.created_at))
    return {
      head: ['Owner', 'Phone', 'Email', 'Properties', 'Added'],
      rows: list.map((o) => [o.full_name, prettyPhone(o.phone), o.email ?? '', (o.properties ?? []).map((p) => p.name).join(', '), date(o.created_at)]),
      raw: list.map((o) => [o.full_name, o.phone, o.email, (o.properties ?? []).map((p) => p.name).join('; '), o.created_at.slice(0, 10)]),
    }
  }, [entity, order, tenants.data, properties.data, owners.data])

  const loading = entity === 'tenants' ? tenants.isLoading : entity === 'properties' ? properties.isLoading : owners.isLoading
  const title = { tenants: 'Tenants', properties: 'Properties', owners: 'Owners' }[entity]
  const dateCol = { tenants: 'move-in', properties: 'date added', owners: 'date added' }[entity]

  return (
    <div>
      <PageHeader title="Records & exports" subtitle="Lists of tenants, properties and owners, newest or oldest first."
        actions={<>
          <Button variant="secondary" icon={<Printer className="h-4 w-4" />} onClick={() => window.print()} disabled={!table.rows.length}>Print</Button>
          <Button icon={<Download className="h-4 w-4" />} disabled={!table.rows.length} onClick={() => downloadCsv(`${entity}-${order}.csv`, [table.head, ...table.raw])}>Download CSV</Button>
        </>} />
      <div className="no-print mb-4 space-y-2.5">
        <Tabs value={entity} onChange={setEntity} items={[{ value: 'tenants', label: 'Tenants' }, { value: 'properties', label: 'Properties' }, { value: 'owners', label: 'Owners' }]} />
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <Select value={order} onChange={(e) => setOrder(e.target.value as Order)} className="sm:w-64">
            <option value="recent">Latest {dateCol} first</option>
            <option value="earliest">Earliest {dateCol} first</option>
          </Select>
          {entity === 'tenants' && <>
            <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="sm:w-48"><option value="active">Current tenants</option><option value="former">Moved out</option><option value="all">All tenants</option></Select>
            <Select value={propertyId} onChange={(e) => setPropertyId(e.target.value)} className="sm:w-60"><option value="">All properties</option>{properties.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
          </>}
        </div>
      </div>
      <div className="mb-3 hidden print:block"><h2 className="text-[18px] font-bold">FPESA MarketSync — {title}</h2><p className="text-[12px]">Printed {dateTime(new Date())}</p></div>
      {loading ? <Loading /> : table.rows.length === 0 ? <div className="card"><Empty title={`No ${title.toLowerCase()}`} /></div> : (
        <div className="card overflow-x-auto p-0">
          <table className="w-full min-w-[640px] text-[13.5px]">
            <thead className="border-b border-ink-200 bg-ink-50/70"><tr>{table.head.map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-ink-100">
              {table.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={cls('td', j === 0 && 'font-semibold')}>{c}</td>)}</tr>)}
            </tbody>
          </table>
          <div className="border-t border-ink-100 px-4 py-2.5 text-[12.5px] text-ink-500">{table.rows.length} {title.toLowerCase()}</div>
        </div>
      )}
    </div>
  )
}
