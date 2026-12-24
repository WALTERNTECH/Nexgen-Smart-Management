import { QueryTypes, Op } from 'sequelize'
import { sequelize, DB_SCHEMA } from '@config/db'
import { Charge, ChargeType, MeterReading, Property, Tenant, Unit, Payment, UnitTypeGroup } from '@models/index'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import { nairobiDate } from '../jobs/time'

const S = `"${DB_SCHEMA}"`

export interface Scope { agentId?: string; propertyId?: string; tenantId?: string }

export type BoardStatus = 'paid' | 'partial' | 'unpaid' | 'vacant'

function scopeSql(scope: Scope, alias = { p: 'p', t: 't' }): string {
  const parts: string[] = []
  if (scope.agentId) parts.push(`${alias.p}.agent_id = :agentId`)
  if (scope.propertyId) parts.push(`${alias.p}.id = :propertyId`)
  if (scope.tenantId) parts.push(`${alias.t}.id = :tenantId`)
  return parts.length ? ' AND ' + parts.join(' AND ') : ''
}

export function parseMonth(month?: unknown): { year: number; month: number } {
  if (typeof month === 'string' && /^\d{4}-\d{1,2}$/.test(month)) {
    const [y, m] = month.split('-').map(Number)
    if (m >= 1 && m <= 12) return { year: y, month: m }
  }
  const now = nairobiDate()
  return { year: now.year, month: now.month }
}

const ym = (y: number, m: number) => y * 12 + m
const pad2 = (n: number) => String(n).padStart(2, '0')
/** "2027-06" for a month offset from a given month */
export function addMonths(year: number, month: number, n: number): string {
  const i = year * 12 + (month - 1) + n
  return `${Math.floor(i / 12)}-${pad2((i % 12) + 1)}`
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/** "2027-06" → "June 2027" */
export function monthLabel(period: string): string {
  const [y, m] = period.split('-').map(Number)
  return `${MONTH_NAMES[(m || 1) - 1]} ${y}`
}

/** What a tenant is billed every month: rent, flat-rate utilities and the service charge. */
const MONTHLY_SQL = `(COALESCE(g.rent_amount, p.default_rent, 0)
  + CASE WHEN p.water_billing = 'flat' THEN COALESCE(p.water_rate, 0) ELSE 0 END
  + CASE WHEN p.electricity_billing = 'flat' AND u.electricity_token IS NOT TRUE THEN COALESCE(p.electricity_rate, 0) ELSE 0 END
  + COALESCE(p.service_charge, 0))`

export interface TenantTotal {
  chargedMonth: number; paidMonth: number; broughtForward: number; balance: number
  breakdown: Record<string, number>; lastPaidAt: string | null
  /** Billed every month (rent + flat utilities + service charge) */
  monthly: number
  /** Whole future months already covered by credit */
  monthsAhead: number
  /** Last month fully paid ("2027-06"), or null when something is owed */
  paidThrough: string | null
  /** Credit left over after the whole months, towards the next one */
  towardNext: number
}

/**
 * Turns a credit balance into months paid ahead. A tenant who pays six
 * months' rent in January is paid through June: each month, the new rent
 * charge is covered by the credit until it runs out.
 */
export function aheadOf(balance: number, monthly: number, year: number, month: number) {
  if (balance > 0) return { monthsAhead: 0, paidThrough: null, towardNext: 0 }
  const credit = -balance
  const monthsAhead = monthly > 0 ? Math.floor(credit / monthly) : 0
  return {
    monthsAhead,
    paidThrough: addMonths(year, month, monthsAhead),
    towardNext: monthly > 0 ? credit - monthsAhead * monthly : credit,
  }
}

export class BillingService {
  /**
   * Creates every automatic charge that is due up to the given month for the
   * active tenants in scope: rent, flat-rate water/electricity, the service
   * charge, and each tenant's opening balance. Safe to run any number of
   * times — a unique index allows one of each per tenant per month.
   *
   * Billing starts the month the tenant was added (or their lease start, if
   * later), so adding an existing tenant does not invent past arrears; those
   * go in as the opening balance.
   */
  async ensureCharges(scope: Scope, year: number, month: number): Promise<void> {
    // Never bill ahead: future months are charged when they arrive, so money
    // paid in advance shows as credit that covers them one by one.
    const now = nairobiDate()
    if (ym(year, month) > ym(now.year, now.month)) { year = now.year; month = now.month }
    const replacements = { ...scope, year, month }
    const filter = scopeSql(scope)
    await sequelize.query(`
      WITH base AS (
        SELECT t.id AS tenant_id, u.id AS unit_id, p.id AS property_id, p.agent_id,
               COALESCE(g.rent_amount, p.default_rent, 0) AS rent,
               CASE WHEN p.water_billing = 'flat' THEN p.water_rate ELSE 0 END AS water_flat,
               CASE WHEN p.electricity_billing = 'flat' AND u.electricity_token IS NOT TRUE THEN p.electricity_rate ELSE 0 END AS power_flat,
               COALESCE(p.service_charge, 0) AS service,
               GREATEST(date_trunc('month', t.lease_start::timestamp),
                        date_trunc('month', t.created_at AT TIME ZONE 'Africa/Nairobi')) AS start_month
        FROM ${S}.tenants t
        JOIN ${S}.units u ON u.id = t.unit_id
        JOIN ${S}.properties p ON p.id = u.property_id
        LEFT JOIN ${S}.unit_type_groups g ON g.id = u.unit_type_group_id
        WHERE t.is_active = true AND p.is_active = true ${filter}
      ), months AS (
        SELECT base.*, extract(year FROM d)::int AS y, extract(month FROM d)::int AS m
        FROM base, generate_series(base.start_month, make_date(:year, :month, 1)::timestamp, interval '1 month') d
      )
      INSERT INTO ${S}.charges (id, agent_id, property_id, unit_id, tenant_id, type, year, month, amount, description, created_at, updated_at)
      SELECT gen_random_uuid(), agent_id, property_id, unit_id, tenant_id, v.kind, y, m, v.amt, v.label, now(), now()
      FROM months
      CROSS JOIN LATERAL (VALUES
        ('rent', rent, 'Rent'),
        ('water', water_flat, 'Water (flat rate)'),
        ('electricity', power_flat, 'Electricity (flat rate)'),
        ('service', service, 'Service charge')
      ) AS v(kind, amt, label)
      WHERE v.amt > 0
        -- A service charge or fixed bill switched on today starts this month: months
        -- already billed (they have their rent charge) are not billed again for it
        AND (v.kind = 'rent' OR (y = :nowYear AND m = :nowMonth) OR NOT EXISTS (
          SELECT 1 FROM ${S}.charges done WHERE done.tenant_id = months.tenant_id AND done.type = 'rent' AND done.year = y AND done.month = m))
      ON CONFLICT DO NOTHING`, { replacements: { ...replacements, nowYear: now.year, nowMonth: now.month } })

    await sequelize.query(`
      INSERT INTO ${S}.charges (id, agent_id, property_id, unit_id, tenant_id, type, year, month, amount, description, created_at, updated_at)
      SELECT gen_random_uuid(), p.agent_id, p.id, u.id, t.id, 'opening',
             extract(year FROM s)::int, extract(month FROM s)::int, t.opening_balance, 'Balance brought forward', now(), now()
      FROM ${S}.tenants t
      JOIN ${S}.units u ON u.id = t.unit_id
      JOIN ${S}.properties p ON p.id = u.property_id
      CROSS JOIN LATERAL (SELECT GREATEST(date_trunc('month', t.lease_start::timestamp),
                                          date_trunc('month', t.created_at AT TIME ZONE 'Africa/Nairobi')) AS s) x
      WHERE t.is_active = true AND t.opening_balance > 0 ${filter}
      ON CONFLICT DO NOTHING`, { replacements })
  }

  /**
   * After a price change: this month's automatic bills take the new amounts,
   * and a fixed bill that was switched off comes off. Waived bills, meter
   * bills and earlier months stay as they are.
   */
  async refreshMonth(propertyId: string): Promise<void> {
    const { year, month } = parseMonth()
    const replacements = { propertyId, year, month }
    await sequelize.query(`
      WITH price AS (
        SELECT t.id AS tenant_id, v.kind, v.label, v.amt
        FROM ${S}.tenants t
        JOIN ${S}.units u ON u.id = t.unit_id
        JOIN ${S}.properties p ON p.id = u.property_id
        LEFT JOIN ${S}.unit_type_groups g ON g.id = u.unit_type_group_id
        CROSS JOIN LATERAL (VALUES
          ('rent', 'Rent', COALESCE(g.rent_amount, p.default_rent, 0)),
          ('water', 'Water (flat rate)', CASE WHEN p.water_billing = 'flat' THEN COALESCE(p.water_rate, 0) ELSE 0 END),
          ('electricity', 'Electricity (flat rate)', CASE WHEN p.electricity_billing = 'flat' AND u.electricity_token IS NOT TRUE THEN COALESCE(p.electricity_rate, 0) ELSE 0 END),
          ('service', 'Service charge', COALESCE(p.service_charge, 0))
        ) AS v(kind, label, amt)
        WHERE t.is_active = true AND p.id = :propertyId
      ), gone AS (
        DELETE FROM ${S}.charges c USING price
        WHERE c.tenant_id = price.tenant_id AND c.type::text = price.kind AND c.description = price.label
          AND c.year = :year AND c.month = :month AND price.amt <= 0 AND price.kind <> 'rent'
      )
      UPDATE ${S}.charges c SET amount = price.amt, updated_at = now()
      FROM price
      WHERE c.tenant_id = price.tenant_id AND c.type::text = price.kind AND c.description = price.label
        AND c.year = :year AND c.month = :month AND price.amt > 0 AND c.amount <> price.amt`, { replacements })
    await this.ensureCharges({ propertyId }, year, month)
  }

  /**
   * Adds the property's late fee for this month to every active tenant who
   * still owes money after the rent due day. Once per tenant per month.
   */
  async applyLateFees(scope: Scope, year: number, month: number, day: number): Promise<number> {
    const [, meta] = await sequelize.query(`
      WITH owing AS (
        SELECT t.id AS tenant_id, u.id AS unit_id, p.id AS property_id, p.agent_id, p.late_fee,
               COALESCE((SELECT sum(c.amount) FROM ${S}.charges c
                          WHERE c.tenant_id = t.id AND c.year * 12 + c.month <= :ym), 0)
             - COALESCE((SELECT sum(x.gross_amount) FROM ${S}.payments x
                          WHERE x.tenant_id = t.id AND x.is_voided IS NOT TRUE), 0) AS balance
        FROM ${S}.tenants t
        JOIN ${S}.units u ON u.id = t.unit_id
        JOIN ${S}.properties p ON p.id = u.property_id
        WHERE t.is_active = true AND p.is_active = true AND p.late_fee > 0 AND :day > p.rent_due_day
          ${scopeSql(scope)}
      )
      INSERT INTO ${S}.charges (id, agent_id, property_id, unit_id, tenant_id, type, year, month, amount, description, created_at, updated_at)
      SELECT gen_random_uuid(), agent_id, property_id, unit_id, tenant_id, 'penalty', :year, :month, late_fee, 'Late payment fee', now(), now()
      FROM owing WHERE balance > 0
      ON CONFLICT DO NOTHING`, { replacements: { ...scope, year, month, day, ym: ym(year, month) } })
    return Number((meta as { rowCount?: number })?.rowCount ?? 0)
  }

  /** Daily job: bill everyone for the current month and apply late fees. */
  async runDaily(): Promise<{ lateFees: number }> {
    const { year, month, day } = nairobiDate()
    await this.ensureCharges({}, year, month)
    const lateFees = await this.applyLateFees({}, year, month, day)
    logger.info(`[Billing] daily run ${year}-${month}: ${lateFees} late fees`)
    return { lateFees }
  }

  /** Per-tenant totals for one month, for tenants in scope. */
  async tenantTotals(scope: Scope, year: number, month: number) {
    const rows = await sequelize.query<{
      tenant_id: string; charged_to_date: string; charged_month: string
      rent: string; water: string; electricity: string; service: string; penalty: string; other: string; deposit: string
      paid_to_date: string; paid_month: string; last_paid_at: string | null; monthly: string
    }>(`
      SELECT t.id AS tenant_id,
        COALESCE(c.to_date, 0) AS charged_to_date, COALESCE(c.this_month, 0) AS charged_month,
        COALESCE(c.rent, 0) AS rent, COALESCE(c.water, 0) AS water, COALESCE(c.electricity, 0) AS electricity,
        COALESCE(c.service, 0) AS service, COALESCE(c.penalty, 0) AS penalty, COALESCE(c.other, 0) AS other, COALESCE(c.deposit, 0) AS deposit,
        COALESCE(x.to_date, 0) AS paid_to_date, COALESCE(x.this_month, 0) AS paid_month, x.last_paid_at,
        ${MONTHLY_SQL} AS monthly
      FROM ${S}.tenants t
      JOIN ${S}.units u ON u.id = t.unit_id
      JOIN ${S}.properties p ON p.id = u.property_id
      LEFT JOIN ${S}.unit_type_groups g ON g.id = u.unit_type_group_id
      LEFT JOIN LATERAL (
        SELECT sum(amount) FILTER (WHERE year * 12 + month <= :ym) AS to_date,
               sum(amount) FILTER (WHERE year * 12 + month = :ym) AS this_month,
               sum(amount) FILTER (WHERE year * 12 + month = :ym AND type = 'rent') AS rent,
               sum(amount) FILTER (WHERE year * 12 + month = :ym AND type = 'water') AS water,
               sum(amount) FILTER (WHERE year * 12 + month = :ym AND type = 'electricity') AS electricity,
               sum(amount) FILTER (WHERE year * 12 + month = :ym AND type = 'service') AS service,
               sum(amount) FILTER (WHERE year * 12 + month = :ym AND type = 'penalty') AS penalty,
               sum(amount) FILTER (WHERE year * 12 + month = :ym AND type IN ('other', 'opening')) AS other,
               sum(amount) FILTER (WHERE year * 12 + month = :ym AND type = 'deposit') AS deposit
        FROM ${S}.charges WHERE tenant_id = t.id
      ) c ON true
      LEFT JOIN LATERAL (
        SELECT sum(gross_amount) FILTER (WHERE year * 12 + month <= :ym) AS to_date,
               sum(gross_amount) FILTER (WHERE year * 12 + month = :ym) AS this_month,
               max(created_at) AS last_paid_at
        FROM ${S}.payments WHERE tenant_id = t.id AND is_voided IS NOT TRUE
      ) x ON true
      WHERE t.is_active = true ${scopeSql(scope)}`,
    { replacements: { ...scope, ym: ym(year, month) }, type: QueryTypes.SELECT })

    const map = new Map<string, TenantTotal>()
    for (const r of rows) {
      const chargedToDate = Number(r.charged_to_date), chargedMonth = Number(r.charged_month)
      const paidToDate = Number(r.paid_to_date), paidMonth = Number(r.paid_month)
      const balance = chargedToDate - paidToDate
      const monthly = Number(r.monthly)
      map.set(r.tenant_id, {
        monthly,
        ...aheadOf(balance, monthly, year, month),
        chargedMonth,
        paidMonth,
        broughtForward: (chargedToDate - chargedMonth) - (paidToDate - paidMonth),
        balance,
        breakdown: {
          rent: Number(r.rent), water: Number(r.water), electricity: Number(r.electricity),
          service: Number(r.service), penalty: Number(r.penalty), other: Number(r.other), deposit: Number(r.deposit),
        },
        lastPaidAt: r.last_paid_at,
      })
    }
    return map
  }

  /**
   * paid: nothing owed. partial: owes, but something was paid this month or
   * credit carried over from an earlier payment covered part of it.
   * unpaid: nothing paid towards what is owed.
   */
  static statusOf(t: { balance: number; paidMonth: number; broughtForward: number } | undefined): BoardStatus {
    if (!t || t.balance <= 0) return 'paid'
    if (t.paidMonth > 0 || t.broughtForward < 0) return 'partial'
    return 'unpaid'
  }

  /**
   * The rent board for a property and month: every unit with its tenant,
   * what is due this month (rent + utilities + fees), arrears brought
   * forward, what was paid, and the balance.
   */
  async board(agentId: string, propertyId: string, monthParam?: unknown) {
    const property = await Property.findOne({ where: { id: propertyId, agent_id: agentId } })
    if (!property) throw new AppError('Property not found', 404)
    const { year, month } = parseMonth(monthParam)
    await this.ensureCharges({ propertyId }, year, month)

    const units = await Unit.findAll({
      where: { property_id: propertyId },
      include: [
        { model: UnitTypeGroup, as: 'unit_type_group', attributes: ['id', 'name', 'rent_amount'] },
        { model: Tenant, as: 'tenants', where: { is_active: true }, required: false,
          attributes: ['id', 'full_name', 'phone', 'lease_start', 'planned_move_out'] },
      ],
    })
    units.sort((a, b) => a.unit_number.localeCompare(b.unit_number, undefined, { numeric: true }))
    const totals = await this.tenantTotals({ propertyId }, year, month)
    // Payments to units that had no tenant at the time
    const unassigned = await Payment.findAll({
      where: { property_id: propertyId, month, year, tenant_id: { [Op.is]: null }, is_voided: false },
      attributes: ['unit_id', 'gross_amount'],
    })
    const looseByUnit = new Map<string, number>()
    for (const p of unassigned) looseByUnit.set(p.unit_id, (looseByUnit.get(p.unit_id) ?? 0) + p.gross_amount)

    const rows = units.map(unit => {
      const group = unit.unit_type_group as UnitTypeGroup | undefined
      const tenant = (unit.tenants as Tenant[] | undefined)?.[0]
      const rent = group?.rent_amount ?? property.default_rent
      const t = tenant ? totals.get(tenant.id) : undefined
      const due = t?.chargedMonth ?? 0
      const paid = (t?.paidMonth ?? 0) + (looseByUnit.get(unit.id) ?? 0)
      const balance = t?.balance ?? 0
      return {
        unit_id: unit.id,
        unit_number: unit.unit_number,
        account: `${property.pay_code ?? ''}${unit.unit_number.toUpperCase().replace(/[^A-Z0-9]/g, '')}`,
        floor: unit.floor,
        rent_type: group?.name ?? 'Standard',
        power_token: property.electricity_billing === 'token' || !!unit.electricity_token,
        electricity_meter: unit.electricity_meter ?? null,
        rent,
        rent_due: due,
        brought_forward: t?.broughtForward ?? 0,
        amount_paid: paid,
        balance: Math.max(balance, 0),
        credit: balance < 0 ? -balance : 0,
        breakdown: t?.breakdown ?? null,
        last_paid_at: t?.lastPaidAt ?? null,
        status: (tenant ? BillingService.statusOf(t) : 'vacant') as BoardStatus,
        months_ahead: t?.monthsAhead ?? 0,
        paid_through: t?.paidThrough ?? null,
        tenant: tenant ? { id: tenant.id, name: tenant.full_name, phone: tenant.phone, move_in: tenant.lease_start, moving_out: tenant.planned_move_out ?? null } : null,
      }
    })
    const occupied = rows.filter(r => r.status !== 'vacant')
    return {
      property: { id: property.id, name: property.name, pay_code: property.pay_code },
      period: { month, year },
      summary: {
        total_units: rows.length,
        paid: rows.filter(r => r.status === 'paid').length,
        partial: rows.filter(r => r.status === 'partial').length,
        unpaid: rows.filter(r => r.status === 'unpaid').length,
        vacant: rows.filter(r => r.status === 'vacant').length,
        total_expected: occupied.reduce((s, r) => s + r.rent_due, 0),
        total_collected: rows.reduce((s, r) => s + r.amount_paid, 0),
        total_arrears: occupied.reduce((s, r) => s + r.balance, 0),
      },
      units: rows,
    }
  }

  /** Charges and payments for one tenant, oldest first, with a running balance. */
  async statement(agentId: string, tenantId: string) {
    const tenant = await Tenant.findByPk(tenantId, {
      attributes: { exclude: ['password_hash'] },
      include: [{ model: Unit, as: 'unit', include: [{ model: Property, as: 'property' }] }],
    })
    const property = (tenant?.unit as Unit | undefined)?.property as Property | undefined
    if (!tenant || !property || property.agent_id !== agentId) throw new AppError('Tenant not found', 404)
    if (tenant.is_active) {
      const now = nairobiDate()
      await this.ensureCharges({ tenantId }, now.year, now.month)
    }
    const [charges, payments] = await Promise.all([
      Charge.findAll({ where: { tenant_id: tenantId }, order: [['year', 'ASC'], ['month', 'ASC'], ['created_at', 'ASC']] }),
      Payment.findAll({ where: { tenant_id: tenantId, is_voided: false }, order: [['created_at', 'ASC']] }),
    ])
    type Line = { date: string; period: string; kind: 'charge' | 'payment'; type: string; description: string; debit: number; credit: number; ref: string | null; id: string; sort: [number, number, number] }
    const pad = (n: number) => String(n).padStart(2, '0')
    const lines: Line[] = [
      ...charges.map(c => ({
        id: c.id, kind: 'charge' as const, type: c.type,
        date: `${c.year}-${pad(c.month)}-01`, period: `${c.year}-${pad(c.month)}`,
        description: c.description ?? c.type, debit: c.amount, credit: 0, ref: null,
        sort: [ym(c.year, c.month), 0, new Date(c.created_at).getTime()] as [number, number, number],
      })),
      ...payments.map(p => ({
        id: p.id, kind: 'payment' as const, type: p.payment_method,
        date: new Date(p.created_at).toISOString().slice(0, 10), period: `${p.year}-${pad(p.month)}`,
        description: `Payment — ${({ paybill: 'M-Pesa paybill', mpesa_stk: 'M-Pesa prompt', cash: 'Cash', bank: 'Bank', kopokopo: 'M-Pesa' } as Record<string, string>)[p.payment_method] ?? p.payment_method}`,
        debit: 0, credit: p.gross_amount, ref: p.mpesa_receipt,
        sort: [ym(p.year, p.month), 1, new Date(p.created_at).getTime()] as [number, number, number],
      })),
    ].sort((a, b) => a.sort[0] - b.sort[0] || a.sort[1] - b.sort[1] || a.sort[2] - b.sort[2])
    let running = 0
    const withBalance = lines.map(({ sort: _s, ...l }) => {
      running += l.debit - l.credit
      return { ...l, balance: running }
    })
    return {
      tenant: {
        id: tenant.id, full_name: tenant.full_name, phone: tenant.phone, email: tenant.email,
        lease_start: tenant.lease_start, is_active: tenant.is_active, deposit_amount: tenant.deposit_amount,
        deposit_paid: tenant.deposit_paid,
      },
      unit: { id: tenant.unit_id, unit_number: (tenant.unit as Unit).unit_number,
        account: `${property.pay_code ?? ''}${(tenant.unit as Unit).unit_number.toUpperCase().replace(/[^A-Z0-9]/g, '')}` },
      property: { id: property.id, name: property.name, location: property.location },
      lines: withBalance,
      totals: {
        charged: lines.reduce((s, l) => s + l.debit, 0),
        paid: lines.reduce((s, l) => s + l.credit, 0),
        balance: running,
      },
    }
  }

  /**
   * Month by month for one tenant: what each month cost, how much of it is
   * covered, and its status. Payments settle the oldest months first (the
   * same rule as the balance), and credit left over is carried forward over
   * the coming months, so six months paid at once shows six months as paid.
   */
  async months(agentId: string, tenantId: string) {
    const { tenant, property } = await this.tenantInScope(agentId, tenantId)
    const now = nairobiDate()
    if (tenant.is_active) await this.ensureCharges({ tenantId }, now.year, now.month)
    const [charges, paidRows, monthlyRows] = await Promise.all([
      sequelize.query<{ y: number; m: number; amount: string }>(`
        SELECT year AS y, month AS m, sum(amount) AS amount FROM ${S}.charges
        WHERE tenant_id = :tenantId GROUP BY year, month ORDER BY year, month`,
      { replacements: { tenantId }, type: QueryTypes.SELECT }),
      sequelize.query<{ y: number; m: number; amount: string }>(`
        SELECT year AS y, month AS m, sum(gross_amount) AS amount FROM ${S}.payments
        WHERE tenant_id = :tenantId AND is_voided IS NOT TRUE GROUP BY year, month`,
      { replacements: { tenantId }, type: QueryTypes.SELECT }),
      sequelize.query<{ monthly: string }>(`
        SELECT ${MONTHLY_SQL} AS monthly FROM ${S}.tenants t
        JOIN ${S}.units u ON u.id = t.unit_id JOIN ${S}.properties p ON p.id = u.property_id
        LEFT JOIN ${S}.unit_type_groups g ON g.id = u.unit_type_group_id WHERE t.id = :tenantId`,
      { replacements: { tenantId }, type: QueryTypes.SELECT }),
    ])
    const monthly = Number(monthlyRows[0]?.monthly ?? 0)
    const paidIn = new Map(paidRows.map(r => [ym(r.y, r.m), Number(r.amount)]))
    let pool = paidRows.reduce((s, r) => s + Number(r.amount), 0)
    const totalPaid = pool
    type Month = { period: string; due: number; covered: number; paid_in_month: number; status: 'paid' | 'partial' | 'unpaid' | 'ahead' | 'upcoming' }
    const rows: Month[] = []
    for (const c of charges) {
      const due = Number(c.amount)
      const covered = Math.min(due, Math.max(pool, 0))
      pool -= covered
      rows.push({
        period: `${c.y}-${pad2(c.m)}`, due, covered, paid_in_month: paidIn.get(ym(c.y, c.m)) ?? 0,
        status: due <= 0 || covered >= due ? 'paid' : covered > 0 ? 'partial' : 'unpaid',
      })
    }
    // Credit left after every billed month covers the months to come
    let monthsAhead = 0
    if (tenant.is_active && monthly > 0) {
      const last = charges.length ? ym(charges[charges.length - 1].y, charges[charges.length - 1].m) : ym(now.year, now.month)
      // Months covered by credit, then the next two that are not
      let notCovered = 0
      for (let i = 1; i <= 36 && notCovered < 2; i++) {
        const covered = Math.min(monthly, Math.max(pool, 0))
        pool -= covered
        if (covered >= monthly) monthsAhead++
        else notCovered++
        const idx = last - 1 + i
        rows.push({
          period: `${Math.floor(idx / 12)}-${pad2((idx % 12) + 1)}`, due: monthly, covered, paid_in_month: 0,
          status: covered >= monthly ? 'ahead' : covered > 0 ? 'partial' : 'upcoming',
        })
      }
    }
    const charged = charges.reduce((s, c) => s + Number(c.amount), 0)
    const balance = charged - totalPaid
    const ahead = aheadOf(balance, monthly, now.year, now.month)
    return {
      tenant: { id: tenant.id, full_name: tenant.full_name, lease_start: tenant.lease_start, is_active: tenant.is_active },
      property: { id: property.id, name: property.name },
      monthly,
      balance,
      months_paid: rows.filter(r => r.status === 'paid' && r.due > 0).length + monthsAhead,
      months_ahead: monthsAhead,
      paid_through: tenant.is_active ? ahead.paidThrough : null,
      toward_next: ahead.towardNext,
      months: rows,
    }
  }

  private async tenantInScope(agentId: string, tenantId: string): Promise<{ tenant: Tenant; unit: Unit; property: Property }> {
    const tenant = await Tenant.findByPk(tenantId, {
      include: [{ model: Unit, as: 'unit', include: [{ model: Property, as: 'property' }] }],
    })
    const unit = tenant?.unit as Unit | undefined
    const property = unit?.property as Property | undefined
    if (!tenant || !unit || !property || property.agent_id !== agentId) throw new AppError('Tenant not found', 404)
    return { tenant, unit, property }
  }

  /** One-off charge (repairs, key replacement, ...) on a tenant's account. */
  async addCharge(agentId: string, userId: string, input: { tenant_id: string; amount: number; description: string; month?: string }) {
    const { tenant, unit, property } = await this.tenantInScope(agentId, input.tenant_id)
    const amount = Math.round(Number(input.amount))
    if (!Number.isFinite(amount) || amount < 1 || amount > 10_000_000) throw new AppError('Enter an amount of at least KES 1', 400)
    const description = String(input.description ?? '').trim()
    if (description.length < 2) throw new AppError('Describe the charge', 400)
    const { year, month } = parseMonth(input.month)
    return Charge.create({
      agent_id: agentId, property_id: property.id, unit_id: unit.id, tenant_id: tenant.id,
      type: ChargeType.OTHER, year, month, amount, description: description.slice(0, 255), created_by: userId,
    })
  }

  /** Waive a charge: one-off charges are removed; automatic ones are set to 0 so they are not re-created. */
  async waiveCharge(agentId: string, chargeId: string) {
    const charge = await Charge.findOne({ where: { id: chargeId, agent_id: agentId } })
    if (!charge) throw new AppError('Charge not found', 404)
    if (charge.type === ChargeType.OTHER) {
      await charge.destroy()
      return { removed: true }
    }
    await charge.update({ amount: 0, description: `${charge.description ?? charge.type} (waived)` })
    return { waived: true }
  }

  // ── Meter readings (metered water / electricity) ─────────────────────────

  private async ownedProperty(agentId: string, propertyId: string): Promise<Property> {
    const property = await Property.findOne({ where: { id: propertyId, agent_id: agentId } })
    if (!property) throw new AppError('Property not found', 404)
    return property
  }

  /** Units with their last reading and this month's reading, ready for entry. */
  async readingSheet(agentId: string, propertyId: string, utility: string, monthParam?: unknown) {
    if (utility !== 'water' && utility !== 'electricity') throw new AppError('Utility must be water or electricity', 400)
    const property = await this.ownedProperty(agentId, propertyId)
    const { year, month } = parseMonth(monthParam)
    const rate = utility === 'water' ? property.water_rate : property.electricity_rate
    const billing = utility === 'water' ? property.water_billing : property.electricity_billing
    const units = await Unit.findAll({
      where: { property_id: propertyId },
      include: [{ model: Tenant, as: 'tenants', where: { is_active: true }, required: false, attributes: ['id', 'full_name'] }],
    })
    const readings = await sequelize.query<{ unit_id: string; prev: string | null; cur_id: string | null; cur_prev: string | null; cur: string | null; amount: number | null }>(`
      SELECT u.id AS unit_id,
        (SELECT r.current_reading FROM ${S}.meter_readings r
          WHERE r.unit_id = u.id AND r.utility = :utility AND r.year * 12 + r.month < :ym
          ORDER BY r.year DESC, r.month DESC LIMIT 1) AS prev,
        cur.id AS cur_id, cur.previous_reading AS cur_prev, cur.current_reading AS cur, cur.amount
      FROM ${S}.units u
      LEFT JOIN ${S}.meter_readings cur ON cur.unit_id = u.id AND cur.utility = :utility AND cur.year = :year AND cur.month = :month
      WHERE u.property_id = :propertyId`,
    { replacements: { utility, propertyId, year, month, ym: ym(year, month) }, type: QueryTypes.SELECT })
    // A2 comes before A10
    units.sort((a, b) => a.unit_number.localeCompare(b.unit_number, undefined, { numeric: true }))
    const byUnit = new Map(readings.map(r => [r.unit_id, r]))
    return {
      property: { id: property.id, name: property.name },
      utility, billing, rate, period: { year, month },
      units: units.map(u => {
        const r = byUnit.get(u.id)
        const tenant = (u.tenants as Tenant[] | undefined)?.[0]
        return {
          unit_id: u.id,
          unit_number: u.unit_number,
          // On tokens the tenant pays the power company: there is nothing to read or bill
          token: utility === 'electricity' && (billing === 'token' || !!u.electricity_token),
          meter: utility === 'electricity' ? u.electricity_meter ?? null : null,
          tenant: tenant ? { id: tenant.id, name: tenant.full_name } : null,
          previous_reading: r?.cur_prev != null ? Number(r.cur_prev) : r?.prev != null ? Number(r.prev) : null,
          current_reading: r?.cur != null ? Number(r.cur) : null,
          amount: r?.amount ?? null,
          saved: !!r?.cur_id,
        }
      }),
    }
  }

  /**
   * Saves readings and bills each occupied unit: (current − previous) × rate.
   * Re-saving a month corrects the reading and its charge.
   */
  async saveReadings(agentId: string, propertyId: string, input: {
    utility: string; month?: string; rate?: number
    readings: Array<{ unit_id: string; previous_reading?: number | null; current_reading: number }>
  }) {
    const { utility } = input
    if (utility !== 'water' && utility !== 'electricity') throw new AppError('Utility must be water or electricity', 400)
    const property = await this.ownedProperty(agentId, propertyId)
    const { year, month } = parseMonth(input.month)
    const rate = Math.round(Number(input.rate ?? (utility === 'water' ? property.water_rate : property.electricity_rate)))
    if (!Number.isFinite(rate) || rate < 0) throw new AppError('Enter a valid rate per unit', 400)
    if (utility === 'electricity' && property.electricity_billing === 'token') {
      throw new AppError('Tenants here buy their own tokens, so there are no readings to bill. To bill by meter, change Electricity under Billing settings on the property first.', 400)
    }
    // Remember the rate and switch the property to metered billing
    await property.update(utility === 'water'
      ? { water_rate: rate, water_billing: 'metered' }
      : { electricity_rate: rate, electricity_billing: 'metered' })

    const sheet = await this.readingSheet(agentId, propertyId, utility, `${year}-${month}`)
    const sheetByUnit = new Map(sheet.units.map(u => [u.unit_id, u]))
    let billed = 0
    let total = 0
    await sequelize.transaction(async (tx) => {
      for (const row of input.readings ?? []) {
        const unit = sheetByUnit.get(row.unit_id)
        if (!unit) throw new AppError('A reading refers to a unit outside this property', 400)
        if (row.current_reading === null || row.current_reading === undefined || String(row.current_reading) === '' || unit.token) continue
        const current = Number(row.current_reading)
        const previous = Number(row.previous_reading ?? unit.previous_reading ?? 0)
        if (!Number.isFinite(current) || !Number.isFinite(previous) || current < 0 || previous < 0) {
          throw new AppError(`Unit ${unit.unit_number}: readings must be numbers`, 400)
        }
        if (current < previous) throw new AppError(`Unit ${unit.unit_number}: the current reading is lower than the previous one`, 400)
        const consumption = Math.round((current - previous) * 100) / 100
        const amount = Math.round(consumption * rate)

        let chargeId: string | null = null
        if (unit.tenant) {
          const existing = await Charge.findOne({ where: { tenant_id: unit.tenant.id, type: utility, year, month }, transaction: tx })
          const description = `${utility === 'water' ? 'Water' : 'Electricity'}: ${consumption} units × KES ${rate}`
          if (existing) {
            await existing.update({ amount, description }, { transaction: tx })
            chargeId = existing.id
          } else if (amount > 0) {
            const c = await Charge.create({
              agent_id: agentId, property_id: propertyId, unit_id: unit.unit_id, tenant_id: unit.tenant.id,
              type: utility, year, month, amount, description,
            }, { transaction: tx })
            chargeId = c.id
          }
          billed++
          total += amount
        }
        const existingReading = await MeterReading.findOne({ where: { unit_id: unit.unit_id, utility, year, month }, transaction: tx })
        const data = {
          property_id: propertyId, unit_id: unit.unit_id, tenant_id: unit.tenant?.id ?? null, utility, year, month,
          previous_reading: previous, current_reading: current, consumption, rate, amount, charge_id: chargeId,
        }
        if (existingReading) await existingReading.update(data, { transaction: tx })
        else await MeterReading.create(data, { transaction: tx })
      }
    })
    logger.info(`Meter readings saved — property ${propertyId}, ${utility} ${year}-${month}: ${billed} billed, KES ${total}`)
    return { billed, total, period: { year, month } }
  }

  /** Agent-wide numbers for the dashboard. */
  async overview(agentId: string) {
    const { year, month } = parseMonth()
    await this.ensureCharges({ agentId }, year, month)
    const [row] = await sequelize.query<Record<string, string | null>>(`
      SELECT
        (SELECT count(*) FROM ${S}.properties p WHERE p.agent_id = :agentId AND p.is_active) AS properties,
        (SELECT count(*) FROM ${S}.units u JOIN ${S}.properties p ON p.id = u.property_id WHERE p.agent_id = :agentId AND p.is_active) AS units,
        (SELECT count(*) FROM ${S}.units u JOIN ${S}.properties p ON p.id = u.property_id WHERE p.agent_id = :agentId AND p.is_active AND u.status = 'occupied') AS occupied,
        (SELECT count(*) FROM ${S}.owners o WHERE o.agent_id = :agentId) AS owners,
        (SELECT COALESCE(sum(amount), 0) FROM ${S}.charges c WHERE c.agent_id = :agentId AND c.year = :year AND c.month = :month) AS expected,
        (SELECT COALESCE(sum(gross_amount), 0) FROM ${S}.payments x WHERE x.agent_id = :agentId AND x.year = :year AND x.month = :month AND x.is_voided IS NOT TRUE) AS collected,
        (SELECT COALESCE(sum(platform_fee), 0) FROM ${S}.payments x WHERE x.agent_id = :agentId AND x.year = :year AND x.month = :month AND x.is_voided IS NOT TRUE) AS fees,
        (SELECT count(*) FROM ${S}.payments x WHERE x.agent_id = :agentId AND x.year = :year AND x.month = :month AND x.is_voided IS NOT TRUE) AS payment_count,
        (SELECT COALESCE(sum(agent_amount), 0) FROM ${S}.payments x WHERE x.agent_id = :agentId AND x.payout_status = 'sent' AND x.year = :year AND x.month = :month) AS paid_out,
        (SELECT COALESCE(sum(agent_amount), 0) FROM ${S}.payments x WHERE x.agent_id = :agentId AND x.payout_status IN ('pending', 'processing', 'failed', 'held', 'queued', 'batched') AND x.is_voided IS NOT TRUE) AS payout_pending,
        (SELECT count(*) FROM ${S}.suspense_payments s WHERE s.agent_id = :agentId AND s.status = 'open') AS unmatched,
        (SELECT COALESCE(sum(m.amount), 0) FROM ${S}.maintenance_items m JOIN ${S}.properties p ON p.id = m.property_id WHERE p.agent_id = :agentId AND m.year = :year AND m.month = :month) AS expenses`,
    { replacements: { agentId, year, month }, type: QueryTypes.SELECT })

    const totals = await this.tenantTotals({ agentId }, year, month)
    let arrears = 0, owing = 0, paidUp = 0, partial = 0
    for (const t of totals.values()) {
      if (t.balance > 0) { arrears += t.balance; owing++ }
      const st = BillingService.statusOf(t)
      if (st === 'paid') paidUp++
      if (st === 'partial') partial++
    }
    const expiring = await Tenant.findAll({
      where: { is_active: true, lease_end: { [Op.ne]: null, [Op.lte]: new Date(Date.now() + 60 * 86400_000).toISOString().slice(0, 10) } },
      include: [{ model: Unit, as: 'unit', required: true, attributes: ['id', 'unit_number'],
        include: [{ model: Property, as: 'property', required: true, where: { agent_id: agentId }, attributes: ['id', 'name'] }] }],
      attributes: ['id', 'full_name', 'lease_end'],
      order: [['lease_end', 'ASC']],
      limit: 8,
    })
    const movingOut = await Tenant.findAll({
      where: { is_active: true, planned_move_out: { [Op.ne]: null } },
      include: [{ model: Unit, as: 'unit', required: true, attributes: ['id', 'unit_number'],
        include: [{ model: Property, as: 'property', required: true, where: { agent_id: agentId }, attributes: ['id', 'name'] }] }],
      attributes: ['id', 'full_name', 'planned_move_out'],
      order: [['planned_move_out', 'ASC']],
      limit: 8,
    })
    const n = (k: string) => Number(row?.[k] ?? 0)
    return {
      period: { year, month },
      properties: n('properties'), units: n('units'), occupied: n('occupied'), owners: n('owners'),
      tenants: totals.size,
      expected: n('expected'), collected: n('collected'), fees: n('fees'), payment_count: n('payment_count'),
      paid_out: n('paid_out'), payout_pending: n('payout_pending'),
      arrears, tenants_owing: owing, tenants_paid: paidUp, tenants_partial: partial,
      unmatched_payments: n('unmatched'), expenses: n('expenses'),
      moving_out: movingOut.map(t => ({
        id: t.id, full_name: t.full_name, planned_move_out: t.planned_move_out,
        unit: (t.unit as Unit).unit_number, property: ((t.unit as Unit).property as Property).name,
      })),
      leases_expiring: expiring.map(t => ({
        id: t.id, full_name: t.full_name, lease_end: t.lease_end,
        unit: (t.unit as Unit).unit_number, property: ((t.unit as Unit).property as Property).name,
      })),
    }
  }

  async balanceOf(tenantId: string): Promise<number> {
    const { year, month } = parseMonth()
    const t = (await this.tenantTotals({ tenantId }, year, month)).get(tenantId)
    return t?.balance ?? 0
  }
}

export const billing = new BillingService()
