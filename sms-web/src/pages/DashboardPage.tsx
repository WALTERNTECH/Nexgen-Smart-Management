import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { errorMessage, get, getPaged } from '../lib/api'
import type { Overview, Payment } from '../lib/types'
import { usePayInfo, useProfile, useProperties } from '../lib/queries'
import { useAuth } from '../lib/auth'
import { cls, date, dateTime, kes, MONTHS } from '../lib/format'
import { Badge, Button, Card, Empty, ErrorBox, Loading } from '../components/ui'
import { InstallButton } from '../components/InstallButton'
import { ReminderName } from '../components/ReminderName'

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
    { title: 'Add the landlord', to: '/owners?add=1', done: o.owners > 0 },
    { title: 'Add a property', to: '/properties?add=1', done: o.units > 0 },
    { title: 'Add your tenants', to: '/tenants', done: o.tenants > 0 },
    { title: 'Collect the first rent', to: '/rent', done: !!recent.data?.rows.length },
  ]
  const setupDone = recent.isLoading || setup.every((s) => s.done)
  const nextStep = setup.findIndex((s) => !s.done)

  const link = 'text-[14.5px] font-bold text-ink-900 underline decoration-2 underline-offset-4'
  const cells = [
    ['Tenants paid', `${o.tenants_paid} of ${o.tenants}`, o.tenants_partial ? `${o.tenants_partial} part paid` : 'This month'],
    ['Unmatched', String(o.unmatched_payments), o.unmatched_payments ? 'Assign them to a unit' : 'Every payment found its unit'],
    ['Occupancy', `${o.units ? Math.round((o.occupied / o.units) * 100) : 0}%`, `${Math.max(o.units - o.occupied, 0)} of ${o.units} units vacant`],
    ['Repairs', kes(o.expenses), 'This month'],
  ]

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[15px] font-semibold text-ink-600">{monthName} {o.period.year}</p>
          <h1 className="mt-0.5 text-[28px] font-extrabold tracking-[-.025em] text-ink-900 sm:text-[34px]">{greeting()}, {user?.firstName}</h1>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <Link to="/tenants?add=1"><Button variant="secondary" block>Add tenant</Button></Link>
          <Link to="/payments?record=1"><Button block>Record payment</Button></Link>
        </div>
      </div>

      {!setupDone && (
        <Card title="Get set up" action={<Link to="/help" className={link}>Read the guide</Link>} pad={false}>
          <ol className="grid grid-cols-1 divide-y divide-ink-200 sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4">
            {setup.map((x, k) => (
              <li key={x.to}>
                <Link to={x.to} className={cls('block h-full border-l-4 px-5 py-4', k === nextStep ? 'border-gold-300 bg-gold-50' : 'border-transparent hover:bg-ink-50')}>
                  <span className={cls('block text-[14px] font-semibold', x.done ? 'text-ok-700' : 'text-ink-600')}>{x.done ? 'Done' : `Step ${k + 1}`}</span>
                  <span className="mt-0.5 block text-[16px] font-bold text-ink-900">{x.title}</span>
                </Link>
              </li>
            ))}
          </ol>
        </Card>
      )}
      {needsPayout && (
        <div className="flex flex-col gap-3 rounded-xl border-l-4 border-gold-300 bg-white p-5 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[15px] text-ink-800"><b className="block text-[16px] text-ink-900">Add your payout account</b>Rent collected for you is held until it is set.</p>
          <Link to="/settings#payout"><Button>Add payout account</Button></Link>
        </div>
      )}
      {o.unmatched_payments > 0 && (
        <Link to="/payments?tab=unmatched" className="flex items-center justify-between gap-4 rounded-xl border-l-4 border-bad-600 bg-white p-5 text-[15px] text-ink-800">
          <span><b className="block text-[16px] text-ink-900">{o.unmatched_payments} payment{o.unmatched_payments > 1 ? 's' : ''} without a unit</b>The account number was wrong. Assign {o.unmatched_payments > 1 ? 'them' : 'it'} to a tenant.</span>
          <span className={cls(link, 'shrink-0')}>Assign</span>
        </Link>
      )}

      <section className="overflow-hidden rounded-xl bg-ink-900 text-white" aria-label="This month">
        <div className="p-5 sm:p-8">
          <div className="text-[15px] font-semibold text-ink-300">Collected this month</div>
          <div className="num mt-1 text-[38px] font-extrabold leading-none tracking-[-.035em] sm:text-[60px]">{kes(o.collected)}</div>
          <div className="mt-6 h-3.5 bg-ink-700"><div className="h-full bg-gold-300 transition-[width] duration-700" style={{ width: `${rate}%` }} /></div>
          <div className="mt-2.5 flex justify-between gap-4 text-[15px] font-semibold"><span>{rate}% collected</span><span className="num text-ink-300">of {kes(o.expected)}</span></div>
        </div>
        <dl className="grid grid-cols-2 divide-x divide-ink-700 border-t border-ink-700">
          {[
            ['Owing, all months', kes(o.arrears), `${o.tenants_owing} tenant${o.tenants_owing === 1 ? '' : 's'}`],
            ['Paid out to you', kes(o.paid_out), o.payout_pending ? `${kes(o.payout_pending)} on the way` : 'Up to date'],
          ].map(([l, v, h]) => (
            <div key={l} className="px-5 py-4 sm:px-8 sm:py-5">
              <dt className="text-[14px] font-medium text-ink-300">{l}</dt>
              <dd className="num mt-0.5 whitespace-nowrap text-[18px] font-extrabold tracking-[-.02em] sm:text-[25px]">{v}</dd>
              <dd className="text-[14px] text-ink-300">{h}</dd>
            </div>
          ))}
        </dl>
      </section>

      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-ink-200 bg-ink-200 lg:grid-cols-4">
        {cells.map(([l, v, h]) => (
          <div key={l} className="bg-white px-4 py-4 sm:px-6 sm:py-5">
            <dt className="text-[14px] font-semibold text-ink-600">{l}</dt>
            <dd className="num mt-1 text-[22px] font-extrabold tracking-[-.025em] text-ink-900 sm:text-[28px]">{v}</dd>
            <dd className="mt-0.5 text-[13.5px] text-ink-600">{h}</dd>
          </div>
        ))}
      </dl>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Card title="Latest payments" pad={false} action={<Link to="/payments" className={link}>View all</Link>}>
          {recent.isLoading ? <Loading /> : !recent.data?.rows.length ? (
            <Empty title="No payments yet" text="Payments appear here the moment a tenant pays." />
          ) : (
            <ul className="divide-y divide-ink-200">
              {recent.data.rows.map((p) => (
                <li key={p.id} className="flex items-center gap-4 px-4 py-3.5 sm:px-5">
                  <span className="num min-w-[52px] rounded bg-ink-900 px-2 py-1.5 text-center text-[13.5px] font-bold text-white">{p.unit?.unit_number ?? '—'}</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15.5px] font-bold text-ink-900">{p.tenant?.full_name ?? p.payer_name ?? 'Payment'}</div>
                    <div className="truncate text-[13.5px] text-ink-600">{p.property?.name} · {dateTime(p.created_at)}</div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="num text-[15.5px] font-extrabold text-ink-900">{kes(p.gross_amount)}</div>
                    {p.is_voided ? <Badge status="failed">Voided</Badge> : <Badge status={p.payout_status} />}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="space-y-5">
          <section className="overflow-hidden rounded-xl bg-gold-300 text-ink-950" aria-label="How tenants pay">
            {pay.data?.paybill ? (
              <div className="p-5">
                <h2 className="text-[15px] font-bold">Paybill</h2>
                <div className="num text-[38px] font-extrabold leading-tight tracking-[-.03em]">{pay.data.paybill}</div>
                <p className="mt-1 text-[15px] font-medium">Account: property code and unit, like <b className="num">{example}</b>. M-Pesa or bank app.</p>
                <Link to="/rent" className={cls(link, 'mt-3 inline-block')}>See every account number</Link>
                {!pay.data.live && <p className="mt-3 text-[14px] font-medium">Live payments are being switched on. Record cash and bank payments meanwhile.</p>}
              </div>
            ) : (
              <p className="p-5 text-[15px] font-medium">Your paybill shows here once payments are switched on.</p>
            )}
          </section>

          <Card title="Reminders" action={<Link to="/reminders" className={link}>Open</Link>}><ReminderName /></Card>

          <Card title="Leases ending soon">
            {o.leases_expiring.length === 0 ? (
              <p className="text-[15px] text-ink-600">None in the next 60 days.</p>
            ) : (
              <ul className="-my-1 divide-y divide-ink-200">
                {o.leases_expiring.slice(0, 5).map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-3 py-2.5 text-[15px]">
                    <Link to={`/tenants/${t.id}`} className="truncate font-semibold hover:underline">{t.full_name} · {t.unit}</Link>
                    <span className="shrink-0 text-[14px] font-bold">{date(t.lease_end)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {o.moving_out?.length > 0 && (
            <Card title="Moving out">
              <ul className="-my-1 divide-y divide-ink-200">
                {o.moving_out.map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-3 py-2.5 text-[15px]">
                    <Link to={`/tenants/${t.id}`} className="truncate font-semibold hover:underline">{t.full_name} · {t.unit}</Link>
                    <span className="shrink-0 text-[14px] font-bold">{date(t.planned_move_out)}</span>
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
