import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ArrowRight, Banknote, Building2, CalendarClock, Check, DoorOpen, Landmark, LogOut, Plus, Smartphone, Users, Wallet } from 'lucide-react'
import { errorMessage, get, getPaged } from '../lib/api'
import type { Overview, Payment } from '../lib/types'
import { usePayInfo, useProfile, useProperties } from '../lib/queries'
import { useAuth } from '../lib/auth'
import { cls, date, dateTime, kes, MONTHS } from '../lib/format'
import { Badge, Button, Card, Empty, ErrorBox, Loading, Stat } from '../components/ui'
import { InstallButton } from '../components/InstallButton'

function greeting() {
  const h = Number(new Date().toLocaleString('en-US', { timeZone: 'Africa/Nairobi', hour: 'numeric', hour12: false }))
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

export default function DashboardPage() {
  const user = useAuth((s) => s.user)
  const overview = useQuery({ queryKey: ['overview'], queryFn: () => get<Overview>('/api/billing/overview'), refetchInterval: 60_000 })
  const recent = useQuery({ queryKey: ['payments', 'recent'], queryFn: () => getPaged<Payment>('/api/payments', { page: 1, pageSize: 6 }), refetchInterval: 60_000 })
  const profile = useProfile()
  const pay = usePayInfo()
  const properties = useProperties()
  const sample = properties.data?.find((p) => p.pay_code && p.units?.length)
  const example = sample ? `${sample.pay_code}${sample.units![0].unit_number.toUpperCase().replace(/[^A-Z0-9]/g, '')}` : 'AB12A1'

  if (overview.isLoading) return <Loading />
  if (!overview.data) return <ErrorBox message={errorMessage(overview.error, 'Could not load your dashboard.')} onRetry={() => overview.refetch()} />
  const o = overview.data
  const rate = o.expected > 0 ? Math.min(100, Math.round((o.collected / o.expected) * 100)) : 0
  const needsPayout = profile.data && !profile.data.agent.payout_account
  const monthName = MONTHS[o.period.month - 1]
  const setup = [
    { title: 'Add the landlord', text: 'Name and phone', to: '/owners?add=1', done: o.owners > 0 },
    { title: 'Add a property', text: 'Units, rent and billing', to: '/properties?add=1', done: o.units > 0 },
    { title: 'Add your tenants', text: 'One by one or from a file', to: '/tenants', done: o.tenants > 0 },
    { title: 'Collect the first rent', text: 'M-Pesa, cash or bank', to: '/rent', done: !!recent.data?.rows.length },
  ]
  const setupDone = recent.isLoading || setup.every((s) => s.done)
  const nextStep = setup.findIndex((s) => !s.done)

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[13px] font-semibold uppercase tracking-wider text-gold-600">{monthName} {o.period.year}</p>
          <h1 className="mt-1 text-[24px] font-bold tracking-tight text-ink-900 sm:text-[28px]">{greeting()}, {user?.firstName}</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/tenants?add=1"><Button variant="secondary" icon={<Plus className="h-4 w-4" />}>Add tenant</Button></Link>
          <Link to="/payments?record=1"><Button icon={<Banknote className="h-4 w-4" />}>Record payment</Button></Link>
        </div>
      </div>

      {!setupDone && (
        <Card title="Get set up" action={<Link to="/help" className="text-[13px] font-semibold text-ink-700 hover:text-ink-900">Read the guide</Link>}>
          <ol className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
            {setup.map((s, i) => (
              <li key={s.to}>
                <Link to={s.to} className={cls('flex h-full items-start gap-3 rounded-xl border p-3.5 transition', s.done ? 'border-ink-100 bg-ink-50' : i === nextStep ? 'border-ink-900 bg-white' : 'border-ink-200 bg-white hover:border-ink-400')}>
                  <span className={cls('num flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] font-bold', s.done ? 'bg-ok-600 text-white' : i === nextStep ? 'bg-ink-900 text-white' : 'bg-ink-100 text-ink-600')}>{s.done ? <Check className="h-3.5 w-3.5" /> : i + 1}</span>
                  <span className="min-w-0"><span className={cls('block text-[14px] font-semibold', s.done ? 'text-ink-500' : 'text-ink-900')}>{s.title}</span><span className="block text-[12.5px] text-ink-500">{s.done ? 'Done' : s.text}</span></span>
                </Link>
              </li>
            ))}
          </ol>
        </Card>
      )}
      {needsPayout && (
        <div className="flex flex-col gap-3 rounded-2xl border border-warn-600/25 bg-warn-50 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex gap-3 text-[14px] text-warn-700">
            <Landmark className="mt-0.5 h-5 w-5 shrink-0" />
            <span><b>Add your payout account.</b> Rent collected for you is held until it is set.</span>
          </div>
          <Link to="/settings#payout"><Button size="sm" variant="primary">Add payout account</Button></Link>
        </div>
      )}
      {o.unmatched_payments > 0 && (
        <Link to="/payments?tab=unmatched" className="flex items-center justify-between gap-3 rounded-2xl border border-bad-600/20 bg-bad-50 p-4 text-[14px] text-bad-700">
          <span className="flex gap-3"><AlertTriangle className="h-5 w-5 shrink-0" /><span><b>{o.unmatched_payments} payment{o.unmatched_payments > 1 ? 's' : ''}</b> came in with an account number we couldn't match. Assign them to a unit.</span></span>
          <ArrowRight className="h-4 w-4 shrink-0" />
        </Link>
      )}

      {/* Collection */}
      <section className="overflow-hidden rounded-2xl bg-ink-900 text-white shadow-pop">
        <div className="grid gap-6 p-5 sm:p-7 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <div>
            <div className="text-[13px] font-medium text-ink-400">Collected this month</div>
            <div className="num mt-1 text-[32px] font-bold tracking-tight sm:text-[40px]">{kes(o.collected)}</div>
            <div className="mt-1 text-[14px] text-ink-400">of {kes(o.expected)} billed · {o.payment_count} payment{o.payment_count === 1 ? '' : 's'}</div>
            <div className="mt-5 h-2.5 overflow-hidden rounded-full bg-white/10">
              <div className="h-full rounded-full bg-gold-400 transition-all" style={{ width: `${rate}%` }} />
            </div>
            <div className="mt-2 flex justify-between text-[12.5px] text-ink-400"><span>{rate}% collected</span><span>{kes(Math.max(o.expected - o.collected, 0))} to go</span></div>
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-1 md:gap-2.5">
            {[
              ['Owing (all months)', kes(o.arrears), `${o.tenants_owing} tenant${o.tenants_owing === 1 ? '' : 's'}`],
              ['Paid out to you', kes(o.paid_out), o.payout_pending ? `${kes(o.payout_pending)} on the way` : 'Up to date'],
            ].map(([l, v, h]) => (
              <div key={l} className="rounded-xl bg-white/[0.06] p-3.5 ring-1 ring-white/[0.06]">
                <div className="text-[12px] text-ink-400">{l}</div>
                <div className="num mt-0.5 whitespace-nowrap text-[15px] font-bold xs:text-[16px] sm:text-[18px]">{v}</div>
                <div className="text-[12px] text-ink-400">{h}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Stat label="Tenants paid" value={`${o.tenants_paid}/${o.tenants}`} hint={o.tenants_partial ? `${o.tenants_partial} part paid` : 'This month'} tone="ok" icon={<Users className="h-4 w-4" />} />
        <Stat label="Occupancy" value={`${o.units ? Math.round((o.occupied / o.units) * 100) : 0}%`} hint={`${o.occupied} of ${o.units} units`} icon={<Building2 className="h-4 w-4" />} />
        <Stat label="Vacant units" value={String(Math.max(o.units - o.occupied, 0))} hint={o.units > o.occupied ? 'Ready to let' : 'Every unit is let'} icon={<DoorOpen className="h-4 w-4" />} />
        <Stat label="Expenses" value={kes(o.expenses)} hint="Repairs this month" icon={<Wallet className="h-4 w-4" />} />
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Card title="Latest payments" pad={false} action={<Link to="/payments" className="text-[13px] font-semibold text-ink-700 hover:text-ink-900">View all</Link>}>
          {recent.isLoading ? <Loading /> : !recent.data?.rows.length ? (
            <Empty icon={<Wallet className="h-5 w-5" />} title="No payments yet" text="Payments appear here the moment a tenant pays." />
          ) : (
            <ul className="divide-y divide-ink-100">
              {recent.data.rows.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                  <div className="min-w-0">
                    <div className="truncate text-[14px] font-semibold text-ink-900">{p.tenant?.full_name ?? p.payer_name ?? 'Payment'}</div>
                    <div className="truncate text-[12.5px] text-ink-500">{p.property?.name} · {p.unit?.unit_number} · {dateTime(p.created_at)}</div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="num text-[14px] font-bold text-ink-900">{kes(p.gross_amount)}</div>
                    {p.is_voided ? <Badge status="failed">Voided</Badge> : <Badge status={p.payout_status} />}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="space-y-5">
          <Card title="How tenants pay">
            {pay.data?.paybill ? (
              <div className="space-y-3 text-[14px] text-ink-700">
                <div className="flex items-center gap-3 rounded-xl bg-ink-50 p-3">
                  <Smartphone className="h-5 w-5 text-gold-600" />
                  <div>
                    <div className="text-[12px] text-ink-500">Paybill, from M-Pesa or a bank app</div>
                    <div className="num text-[20px] font-bold tracking-wide text-ink-900">{pay.data.paybill}</div>
                  </div>
                </div>
                <p>Account number is the property code followed by the unit, e.g. <b className="font-mono">{example}</b>. Find each unit's account on the <Link className="font-semibold underline" to="/rent">rent board</Link>.</p>
                <p className="text-[13px] text-ink-500">Bank app: choose Pay to M-Pesa Paybill, then the same paybill and account.</p>
                {!pay.data.live && <p className="text-[13px] text-warn-700">Live payments are being switched on. Record cash and bank payments meanwhile.</p>}
              </div>
            ) : (
              <p className="text-[14px] text-ink-500">Paybill details will show here once payments are switched on.</p>
            )}
          </Card>

          <Card title="Leases ending soon">
            {o.leases_expiring.length === 0 ? (
              <p className="text-[14px] text-ink-500">No leases end in the next 60 days.</p>
            ) : (
              <ul className="space-y-2.5">
                {o.leases_expiring.slice(0, 5).map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-3 text-[14px]">
                    <span className="flex min-w-0 items-center gap-2"><CalendarClock className="h-4 w-4 shrink-0 text-ink-400" /><span className="truncate">{t.full_name} · {t.unit}</span></span>
                    <span className="shrink-0 text-[13px] font-semibold text-ink-700">{date(t.lease_end)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {o.moving_out?.length > 0 && (
            <Card title="Moving out">
              <ul className="space-y-2.5">
                {o.moving_out.map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-3 text-[14px]">
                    <Link to={`/tenants/${t.id}`} className="flex min-w-0 items-center gap-2 hover:underline"><LogOut className="h-4 w-4 shrink-0 text-ink-400" /><span className="truncate">{t.full_name} · {t.unit}</span></Link>
                    <span className="shrink-0 text-[13px] font-semibold text-warn-700">{date(t.planned_move_out)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <div className="lg:hidden"><InstallButton variant="button" className="w-full" /></div>
        </div>
      </div>
    </div>
  )
}
