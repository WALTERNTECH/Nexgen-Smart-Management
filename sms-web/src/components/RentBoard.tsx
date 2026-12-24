import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Banknote, FileText, MoreHorizontal, Smartphone, UserPlus } from 'lucide-react'
import { get } from '../lib/api'
import type { Board, BoardUnit } from '../lib/types'
import { cls, date, kes, monthLabel, thisMonth } from '../lib/format'
import { Link } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { useOutbox } from '../lib/outbox'
import { usePayInfo } from '../lib/queries'
import { Badge, Button, Empty, ErrorBox, Loading, MonthPicker, SearchInput, Tabs } from './ui'
import { RecordPaymentModal, StatementModal, StkModal, TenantModal } from './forms'

type Filter = 'all' | 'owing' | 'paid' | 'vacant'

/** Tags under a tenant: paid ahead, and a notice to vacate. */
function Tags({ u }: { u: BoardUnit }) {
  const user = useAuth((s) => s.user)
  const waiting = useOutbox(user?.id).filter((p) => p.body.unit_id === u.unit_id).reduce((s, p) => s + p.body.gross_amount, 0)
  if (!u.tenant) return null
  const ahead = u.months_ahead > 0 && u.paid_through
  if (!ahead && !u.tenant.moving_out && !waiting && !u.power_token) return null
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {waiting > 0 && <span className="chip bg-gold-50 text-ink-800">{kes(waiting)} waiting to sync</span>}
      {ahead && <span className="chip bg-ok-50 text-ok-700">Paid to {monthLabel(u.paid_through!)}</span>}
      {u.power_token && <span className="chip bg-ink-100 text-ink-600">Tokens{u.electricity_meter ? ` · ${u.electricity_meter}` : ''}</span>}
      {u.tenant.moving_out && <span className="chip bg-warn-50 text-warn-700">Moving out {date(u.tenant.moving_out, { day: 'numeric', month: 'short' })}</span>}
    </div>
  )
}

function Breakdown({ u }: { u: BoardUnit }) {
  const b = u.breakdown
  if (!b) return null
  const parts = Object.entries(b).filter(([k, v]) => v > 0 && k !== 'rent')
  if (!parts.length && !u.brought_forward) return null
  const names: Record<string, string> = { water: 'Water', electricity: 'Power', service: 'Service', penalty: 'Late fee', deposit: 'Deposit', other: 'Other' }
  return (
    <div className="mt-0.5 whitespace-normal text-[11.5px] leading-snug text-ink-500">
      {[...(u.brought_forward > 0 ? [`Arrears ${kes(u.brought_forward)}`] : []), ...parts.map(([k, v]) => `${names[k] ?? k} ${kes(v)}`)]
        .map((t, i) => <span key={t} className="whitespace-nowrap">{i > 0 && ' · '}{t}</span>)}
    </div>
  )
}

export function RentBoard({ propertyId }: { propertyId: string }) {
  const [month, setMonth] = useState(thisMonth())
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [record, setRecord] = useState<BoardUnit | null>(null)
  const [stk, setStk] = useState<BoardUnit | null>(null)
  const [statement, setStatement] = useState<string | null>(null)
  const [addTo, setAddTo] = useState<BoardUnit | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const pay = usePayInfo()
  const q = useQuery({
    queryKey: ['board', propertyId, month],
    queryFn: () => get<Board>(`/api/billing/board/${propertyId}`, { month }),
    refetchInterval: 30_000,
  })

  const units = useMemo(() => {
    const s = search.trim().toLowerCase()
    return (q.data?.units ?? []).filter((u) => {
      if (filter === 'owing' && !(u.status === 'unpaid' || u.status === 'partial')) return false
      if (filter === 'paid' && u.status !== 'paid') return false
      if (filter === 'vacant' && u.status !== 'vacant') return false
      if (s && !`${u.unit_number} ${u.tenant?.name ?? ''} ${u.account}`.toLowerCase().includes(s)) return false
      return true
    })
  }, [q.data, filter, search])

  if (q.isLoading) return <Loading />
  if (!q.data) return <ErrorBox message="Could not load the rent board." onRetry={() => q.refetch()} />
  const sm = q.data.summary
  const rate = sm.total_expected ? Math.round((sm.total_collected / sm.total_expected) * 100) : 0
  const stkOn = pay.data?.live && pay.data.stk

  const actions = (u: BoardUnit) => u.tenant ? (
    <div className="flex items-center justify-end gap-1.5">
      <Button size="sm" variant="secondary" icon={<Banknote className="h-3.5 w-3.5" />} onClick={() => setRecord(u)}>Record</Button>
      <div className="relative">
        <button onClick={() => setMenu(menu === u.unit_id ? null : u.unit_id)} className="flex h-9 w-9 items-center justify-center rounded-lg border border-ink-300 bg-white text-ink-700 hover:bg-ink-50" aria-label="More">
          <MoreHorizontal className="h-4 w-4" />
        </button>
        {menu === u.unit_id && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setMenu(null)} />
            <div className="absolute right-0 z-20 mt-1 w-52 overflow-hidden rounded-xl border border-ink-200 bg-white py-1 text-left shadow-pop">
              <button className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-[13.5px] hover:bg-ink-50" onClick={() => { setStatement(u.tenant!.id); setMenu(null) }}><FileText className="h-4 w-4 text-ink-500" />Statement</button>
              {stkOn && <button className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-[13.5px] hover:bg-ink-50" onClick={() => { setStk(u); setMenu(null) }}><Smartphone className="h-4 w-4 text-ink-500" />Send M-Pesa prompt</button>}
            </div>
          </>
        )}
      </div>
    </div>
  ) : (
    <div className="flex justify-end"><Button size="sm" variant="ghost" icon={<UserPlus className="h-3.5 w-3.5" />} onClick={() => setAddTo(u)}>Add tenant</Button></div>
  )

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <MonthPicker value={month} onChange={setMonth} />
        <div className="grid grid-cols-4 gap-2 text-center md:flex md:gap-2.5">
          {[['Paid', sm.paid, 'text-ok-700'], ['Part', sm.partial, 'text-warn-700'], ['Owing', sm.unpaid, 'text-bad-700'], ['Vacant', sm.vacant, 'text-ink-600']].map(([l, v, c]) => (
            <div key={String(l)} className="rounded-xl border border-ink-200 bg-white px-3 py-2 md:min-w-[76px]">
              <div className={cls('num text-[17px] font-bold', String(c))}>{v}</div>
              <div className="text-[11.5px] text-ink-500">{l}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="card grid grid-cols-3 divide-x divide-ink-100 p-0">
        {[['Billed', sm.total_expected], ['Collected', sm.total_collected], ['Outstanding', sm.total_arrears]].map(([l, v]) => (
          <div key={String(l)} className="p-2.5 xs:p-3 sm:p-4">
            <div className="text-[12px] text-ink-500">{l}</div>
            <div className="num whitespace-nowrap text-[12.5px] font-bold tracking-tight xs:text-[14px] sm:text-[19px]">{kes(Number(v))}</div>
          </div>
        ))}
        <div className="col-span-3 h-1.5 bg-ink-100"><div className="h-full bg-gold-500" style={{ width: `${Math.min(rate, 100)}%` }} /></div>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs value={filter} onChange={setFilter} items={[{ value: 'all', label: 'All units' }, { value: 'owing', label: 'Owing' }, { value: 'paid', label: 'Paid' }, { value: 'vacant', label: 'Vacant' }]} />
        <div className="sm:w-72"><SearchInput value={search} onChange={setSearch} placeholder="Search unit or tenant" /></div>
      </div>

      {units.length === 0 ? (
        <div className="card"><Empty title={q.data.units.length ? 'Nothing matches' : 'No units yet'} text={q.data.units.length ? 'Try another filter.' : 'Add units to this property to start billing.'} /></div>
      ) : (
        <>
          {/* Laptop table */}
          <div className="card hidden overflow-visible p-0 xl:block">
            <table className="w-full text-[14px]">
              <thead className="border-b border-ink-200 bg-ink-50/70">
                <tr><th className="th">Unit</th><th className="th">Tenant</th><th className="th text-right">Billed</th><th className="th text-right">Paid</th><th className="th text-right">Balance</th><th className="th">Status</th><th className="th" /></tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {units.map((u) => (
                  <tr key={u.unit_id} className="hover:bg-ink-50/50">
                    <td className="td"><div className="font-semibold">{u.unit_number} <span className="font-normal text-ink-500">· {u.rent_type}</span></div><div className="font-mono text-[12px] text-ink-500">{u.account}</div></td>
                    <td className="td">{u.tenant ? <><Link to={`/tenants/${u.tenant.id}`} className="font-medium text-ink-900 hover:underline">{u.tenant.name}</Link><div className="text-[12px] text-ink-500">Since {date(u.tenant.move_in)}</div><Tags u={u} /></> : <span className="text-ink-400">—</span>}</td>
                    <td className="td num whitespace-nowrap text-right">{u.tenant ? <>{kes(u.rent_due)}<Breakdown u={u} /></> : '—'}</td>
                    <td className="td num whitespace-nowrap text-right text-ok-700">{u.tenant ? kes(u.amount_paid) : '—'}</td>
                    <td className="td num whitespace-nowrap text-right font-semibold">{u.tenant ? (u.credit ? <span className="text-ok-700">+{kes(u.credit)}</span> : kes(u.balance)) : '—'}</td>
                    <td className="td"><Badge status={u.status} /></td>
                    <td className="td">{actions(u)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Phone cards */}
          <ul className="grid gap-2.5 md:grid-cols-2 xl:hidden">
            {units.map((u) => (
              <li key={u.unit_id} className="card p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2"><span className="text-[15px] font-bold">{u.unit_number}</span><Badge status={u.status} /></div>
                    <div className="mt-0.5 truncate text-[13.5px] text-ink-600">{u.tenant ? <Link to={`/tenants/${u.tenant.id}`} className="hover:underline">{u.tenant.name} · since {date(u.tenant.move_in, { month: 'short', year: 'numeric' })}</Link> : 'Vacant'}</div>
                    <div className="mt-0.5 font-mono text-[12px] text-ink-500">Acc {u.account}</div>
                    <Tags u={u} />
                  </div>
                  {u.tenant && (
                    <div className="shrink-0 text-right">
                      <div className={cls('num text-[16px] font-bold', u.balance > 0 ? 'text-bad-700' : 'text-ok-700')}>{u.credit ? `+${kes(u.credit)}` : kes(u.balance)}</div>
                      <div className="num text-[12px] text-ink-500">paid {kes(u.amount_paid)} / {kes(u.rent_due)}</div>
                    </div>
                  )}
                </div>
                <div className="mt-3 border-t border-ink-100 pt-3">{actions(u)}</div>
              </li>
            ))}
          </ul>
        </>
      )}

      <RecordPaymentModal open={!!record} onClose={() => setRecord(null)} preset={record ? { propertyId, unitId: record.unit_id, amount: record.balance || undefined } : undefined} />
      <StkModal open={!!stk} onClose={() => setStk(null)} unit={stk} />
      <StatementModal open={!!statement} onClose={() => setStatement(null)} tenantId={statement} />
      <TenantModal open={!!addTo} onClose={() => setAddTo(null)} preset={addTo ? { propertyId, unitId: addTo.unit_id } : undefined} />
    </div>
  )
}
