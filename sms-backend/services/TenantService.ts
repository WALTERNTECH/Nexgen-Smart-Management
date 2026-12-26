import { Op, WhereOptions } from 'sequelize'
import { Tenant, Unit, Property, Payment, Charge, ChargeType, Agent, UnitTypeGroup } from '@models/index'
import { normalizeRef, accountFor } from './payCode'
import { mpesa } from './MpesaService'
import { NotificationService, SmsAccountError } from './NotificationService'
import { inNameOf } from './smsName'
import { redisGet, redisSet } from '@config/redis'
import { nairobiDate } from '../jobs/time'
import { pick } from './pick'
import { UnitStatus } from '@models/Unit'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import bcrypt from 'bcrypt'
import crypto from 'crypto'
import { requireKePhone, toKePhone } from './phone'
import { billing, parseMonth } from './BillingService'
import { sequelize } from '@config/db'

export interface CreateTenantDto {
  unit_id: string
  full_name: string
  phone: string
  email?: string | null
  national_id?: string | null
  emergency_contact?: string | null
  lease_start: string
  lease_end?: string | null
  deposit_amount?: number
  deposit_paid?: boolean
  opening_balance?: number
  notice_date?: string | null
  planned_move_out?: string | null
  /** Text the tenant the paybill and account number */
  send_pay_details?: boolean
}

export interface TenantCreateResult {
  tenant: Tenant
  temporaryPassword: string
  /** Whether the "how to pay" text went out (undefined: not asked for) */
  payDetailsSent?: boolean
}

const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))

function cleanTenantInput(dto: Partial<CreateTenantDto>, creating: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (dto.full_name !== undefined || creating) {
    const name = String(dto.full_name ?? '').trim()
    if (name.length < 3) throw new AppError("Enter the tenant's full name", 400)
    out.full_name = name.slice(0, 120)
  }
  if (dto.phone !== undefined || creating) out.phone = requireKePhone(dto.phone, "Tenant's phone")
  if (dto.email !== undefined) {
    const email = String(dto.email ?? '').trim().toLowerCase()
    if (email && (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) throw new AppError('Enter a valid email address', 400)
    out.email = email || null
  }
  if (dto.national_id !== undefined) {
    const id = String(dto.national_id ?? '').trim()
    if (id && !/^[0-9A-Za-z]{5,12}$/.test(id)) throw new AppError('ID / passport number looks wrong', 400)
    out.national_id = id || null
  }
  if (dto.emergency_contact !== undefined) out.emergency_contact = String(dto.emergency_contact ?? '').trim().slice(0, 120) || null
  if (dto.lease_start !== undefined || creating) {
    if (!isDate(dto.lease_start)) throw new AppError('Enter the move-in date', 400)
    out.lease_start = dto.lease_start
  }
  if (dto.lease_end !== undefined) {
    if (dto.lease_end && !isDate(dto.lease_end)) throw new AppError('Enter a valid lease end date', 400)
    out.lease_end = dto.lease_end || null
  }
  for (const k of ['deposit_amount', 'opening_balance'] as const) {
    if (dto[k] !== undefined && dto[k] !== null && String(dto[k]) !== '') {
      const n = Math.round(Number(dto[k]))
      if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw new AppError(`${k === 'deposit_amount' ? 'Deposit' : 'Opening balance'} must be 0 or more`, 400)
      out[k] = n
    }
  }
  // Every tenancy has a deposit: required when moving a tenant in, and it can't be removed later
  if ((creating || dto.deposit_amount !== undefined) && !(Number(out.deposit_amount) >= 1)) {
    throw new AppError('Enter the deposit amount — every tenant must have a deposit', 400)
  }
  if (dto.deposit_paid !== undefined) out.deposit_paid = dto.deposit_paid === true || String(dto.deposit_paid).toLowerCase() === 'true' || String(dto.deposit_paid).toLowerCase() === 'yes'
  for (const k of ['notice_date', 'planned_move_out'] as const) {
    if (dto[k] === undefined) continue
    if (dto[k] && !isDate(dto[k])) throw new AppError(k === 'notice_date' ? 'Enter a valid notice date' : 'Enter a valid move-out date', 400)
    out[k] = dto[k] || null
  }
  if (typeof out.lease_start === 'string' && (out.lease_start < '2000-01-01' || out.lease_start > '2100-01-01')) throw new AppError('The move-in date looks wrong', 400)
  if (out.lease_start && out.lease_end && String(out.lease_end) < String(out.lease_start)) {
    throw new AppError('Lease end must be after the move-in date', 400)
  }
  return out
}

const nairobiToday = () => { const d = nairobiDate(); return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}` }

export class TenantService {
  private async assertAgentOwnsUnit(agentId: string, unitId: string): Promise<Unit> {
    const unit = await Unit.findByPk(unitId, { include: [{ model: Property, as: 'property' }] })
    if (!unit || (unit.property as Property).agent_id !== agentId) throw new AppError('Unit not found', 404)
    return unit
  }

  /**
   * Tenants of this agent. Filters: status (active|former|all), propertyId,
   * search (name, phone, unit). Sort: recent (latest move-in first, default),
   * earliest, name. Paged when page is given.
   */
  async list(agentId: string, f: Record<string, unknown>) {
    const where: Record<string | symbol, unknown> = {}
    const status = String(f.status ?? (f.isActive === 'false' ? 'former' : f.isActive === 'true' ? 'active' : 'active'))
    if (status === 'active') where.is_active = true
    else if (status === 'former') where.is_active = false
    const search = typeof f.search === 'string' ? f.search.trim() : ''
    if (search) {
      const phone = toKePhone(search)
      where[Op.or] = [
        { full_name: { [Op.iLike]: `%${search}%` } },
        { phone: { [Op.iLike]: `%${phone ?? search}%` } },
        { '$unit.unit_number$': { [Op.iLike]: `%${search}%` } },
      ]
    }
    const propertyWhere: Record<string, unknown> = { agent_id: agentId }
    if (f.propertyId) propertyWhere.id = f.propertyId
    const sort = String(f.sort ?? 'recent')
    const order: Array<[string, string]> = sort === 'earliest' ? [['lease_start', 'ASC'], ['created_at', 'ASC']]
      : sort === 'name' ? [['full_name', 'ASC']]
      : [['lease_start', 'DESC'], ['created_at', 'DESC']]
    const paged = f.page !== undefined
    const pageSize = Math.min(Math.max(Number(f.pageSize) || 50, 1), 500)
    const page = Math.max(Number(f.page) || 1, 1)
    const { rows, count } = await Tenant.findAndCountAll({
      where: where as WhereOptions,
      include: [{
        model: Unit, as: 'unit', required: true, attributes: ['id', 'unit_number', 'property_id'],
        include: [{ model: Property, as: 'property', required: true, where: propertyWhere, attributes: ['id', 'name', 'pay_code'] }],
      }],
      order,
      subQuery: false,
      ...(paged ? { limit: pageSize, offset: (page - 1) * pageSize } : { limit: 2000 }),
    })
    // Current balances for the active tenants on this page
    const { year, month } = parseMonth()
    const active = rows.filter(t => t.is_active).map(t => t.id)
    const totals = active.length ? await billing.tenantTotals({ agentId }, year, month) : new Map()
    const data = rows.map(t => ({
      ...(t.toJSON() as Record<string, unknown>),
      balance: t.is_active ? Math.max(totals.get(t.id)?.balance ?? 0, 0) : null,
    }))
    return { rows: data, meta: { page, pageSize: paged ? pageSize : count, total: count } }
  }

  /**
   * Texts tenants the paybill, their own account number, the rent and due day
   * (and their electricity meter when they buy tokens). One tenant, or a whole
   * building: there, anyone texted in the last day is left out.
   */
  async sendPayDetails(agentId: string, target: { tenantId?: string; propertyId?: string }): Promise<{ sent: number; failed: number; skipped: number; remaining: number }> {
    if (!target.tenantId && !target.propertyId) throw new AppError('Choose a tenant or a property', 400)
    const config = await mpesa.config().catch(() => null)
    const paybill = config?.source === 'console' ? config.shortcode : ''
    if (!paybill) throw new AppError('The paybill is not switched on yet, so there is nothing to send', 400)
    const list = await Tenant.findAll({
      where: { is_active: true, ...(target.tenantId ? { id: target.tenantId } : {}) },
      attributes: ['id', 'full_name', 'phone', 'unit_id'],
      include: [{ model: Unit, as: 'unit', required: true, include: [
        { model: UnitTypeGroup, as: 'unit_type_group', attributes: ['rent_amount'] },
        { model: Property, as: 'property', required: true, where: { agent_id: agentId, ...(target.propertyId ? { id: target.propertyId } : {}) },
          include: [{ model: Agent, as: 'agent', attributes: ['business_name', 'reminder_name'] }] },
      ] }],
      order: [['created_at', 'ASC']],
    })
    if (!list.length) throw new AppError(target.tenantId ? 'Tenant not found' : 'This property has no tenants yet', 404)
    const due: Tenant[] = []
    for (const t of list) if (!(await redisGet(`paydetails:${t.id}`))) due.push(t)
    if (target.tenantId && !due.length) throw new AppError('These details were just sent to this tenant', 429)
    const batch = due.slice(0, 120)
    const sms = new NotificationService()
    const result = { sent: 0, failed: 0, skipped: list.length - due.length, remaining: due.length - batch.length }
    const queue = [...batch]
    let down: SmsAccountError | null = null
    await Promise.all(Array.from({ length: Math.min(6, queue.length) }, async () => {
      for (let t = queue.shift(); t; t = queue.shift()) {
        const unit = t.unit as Unit
        const p = unit.property as Property
        const rent = (unit.unit_type_group as UnitTypeGroup | undefined)?.rent_amount ?? p.default_rent ?? 0
        const token = p.electricity_billing === 'token' || unit.electricity_token
        const text = inNameOf(p.agent as Agent | undefined, `Dear ${t.full_name.trim().split(/\s+/)[0]}, pay your rent for ${unit.unit_number}, ${p.name} by M-Pesa or bank app: Paybill ${paybill}, Account ${accountFor(p.pay_code, unit.unit_number)}.`
          + (rent > 0 ? ` Rent is KES ${rent.toLocaleString('en-KE')}, due by day ${p.rent_due_day ?? 5} of each month.` : '')
          + (token && unit.electricity_meter ? ` Your electricity token meter is ${unit.electricity_meter}.` : ''))
        try {
          await sms.sendSms(t.phone, text)
          await redisSet(`paydetails:${t.id}`, '1', target.tenantId ? 600 : 86400)
          result.sent++
        } catch (err) {
          if (err instanceof SmsAccountError) { down = err; queue.length = 0; return }
          result.failed++
          logger.warn(`Payment details not sent to tenant ${t.id}: ${(err as Error).message}`)
        }
      }
    }))
    const halt = down as SmsAccountError | null
    if (halt && !result.sent) throw halt
    if (halt) result.remaining = list.length - result.skipped - result.sent - result.failed
    if (target.tenantId && result.failed) throw new AppError('The SMS could not be sent. Check the phone number and try again.', 502)
    return result
  }

  async create(agentId: string, dto: CreateTenantDto): Promise<TenantCreateResult> {
    const unit = await this.assertAgentOwnsUnit(agentId, dto.unit_id)
    const values = cleanTenantInput(dto, true)
    const temporaryPassword = crypto.randomInt(100000, 999999).toString()
    const password_hash = await bcrypt.hash(temporaryPassword, 10)
    const tenant = await sequelize.transaction(async (transaction) => {
      // Lock the unit row so two people can't move into the same unit at once
      const locked = await Unit.findByPk(unit.id, { transaction, lock: transaction.LOCK.UPDATE })
      if (locked?.status === UnitStatus.OCCUPIED) {
        throw new AppError('This unit is already occupied — move the current tenant out first', 400)
      }
      const created = await Tenant.create({
        ...values,
        unit_id: unit.id,
        is_active: true,
        password_hash,
        must_change_password: true,
      }, { transaction })
      await Unit.update({ status: UnitStatus.OCCUPIED }, { where: { id: unit.id }, transaction })
      return created
    })
    await this.billDeposit(tenant, unit, unit.property as Property)
    // Bill from the start: this month's rent (and opening balance) right away
    const { year, month } = parseMonth()
    await billing.ensureCharges({ tenantId: tenant.id }, year, month).catch(err => logger.error('Initial billing failed', err))
    logger.info(`Tenant created — unit ${unit.id}, tenant ${tenant.id}`)
    // Asked for on the form; a failed text never undoes the move-in
    let payDetailsSent: boolean | undefined
    if (dto.send_pay_details === true) {
      payDetailsSent = await this.sendPayDetails(agentId, { tenantId: tenant.id }).then(() => true, () => false)
    }
    return { tenant, temporaryPassword, payDetailsSent }
  }

  /**
   * A deposit not yet paid at move-in goes on the tenant's account, so the
   * tenant can pay it through the paybill like rent and it shows as owed
   * until it is.
   */
  private async billDeposit(tenant: Tenant, unit: Unit, property: Property, transaction?: import('sequelize').Transaction): Promise<void> {
    if (!(tenant.deposit_amount > 0) || tenant.deposit_paid) return
    const { year, month } = nairobiDate()
    await Charge.findOrCreate({
      where: { tenant_id: tenant.id, type: ChargeType.DEPOSIT },
      defaults: {
        agent_id: property.agent_id, property_id: property.id, unit_id: unit.id, tenant_id: tenant.id,
        type: ChargeType.DEPOSIT, year, month, amount: tenant.deposit_amount, description: 'Security deposit',
      },
      transaction,
    }).catch(err => logger.error('Deposit charge not created', err))
  }

  /**
   * Adds many tenants to one property from a spreadsheet. Every row is
   * checked first; with dryRun nothing is saved. Rows that fail are listed
   * with the reason and the rest are added. Up to 500 rows per call.
   */
  async importMany(agentId: string, input: { propertyId?: string; rows?: Array<Record<string, unknown>>; dryRun?: boolean }) {
    const property = await Property.findOne({ where: { id: input.propertyId ?? '', agent_id: agentId } })
    if (!property) throw new AppError('Choose a property', 400)
    const rows = Array.isArray(input.rows) ? input.rows : []
    if (!rows.length) throw new AppError('The file has no tenant rows', 400)
    if (rows.length > 500) throw new AppError('Import at most 500 tenants at a time', 400)
    const units = await Unit.findAll({ where: { property_id: property.id }, attributes: ['id', 'unit_number', 'status'] })
    const byRef = new Map(units.map(u => [normalizeRef(u.unit_number), u]))
    const taken = new Set<string>()
    const errors: Array<{ row: number; unit: string; message: string }> = []
    const ready: Array<{ row: number; unit: Unit; values: Record<string, unknown> }> = []
    rows.forEach((r, i) => {
      const rowNo = i + 2 // row 1 is the header in the spreadsheet
      const unitRef = String(r.unit ?? r.unit_number ?? '').trim()
      try {
        if (!unitRef) throw new AppError('Unit is missing', 400)
        const unit = byRef.get(normalizeRef(unitRef))
        if (!unit) throw new AppError(`No unit "${unitRef}" in ${property.name}`, 400)
        if (unit.status === 'occupied') throw new AppError(`Unit ${unit.unit_number} already has a tenant`, 400)
        if (taken.has(unit.id)) throw new AppError(`Unit ${unit.unit_number} appears twice in the file`, 400)
        const values = cleanTenantInput({
          full_name: r.full_name as string, phone: r.phone as string, email: (r.email as string) || undefined,
          national_id: (r.national_id as string) || undefined, lease_start: r.lease_start as string,
          lease_end: (r.lease_end as string) || undefined, deposit_amount: r.deposit_amount as number,
          deposit_paid: r.deposit_paid as boolean, opening_balance: r.opening_balance as number,
        }, true)
        taken.add(unit.id)
        ready.push({ row: rowNo, unit, values })
      } catch (err) {
        errors.push({ row: rowNo, unit: unitRef, message: (err as Error).message })
      }
    })
    if (input.dryRun || !ready.length) return { created: 0, ready: ready.length, errors }

    const created = await sequelize.transaction(async (transaction) => {
      // Re-check vacancy under lock: someone may have added a tenant meanwhile
      const locked = await Unit.findAll({ where: { id: ready.map(r => r.unit.id) }, transaction, lock: transaction.LOCK.UPDATE })
      const nowTaken = new Set(locked.filter(u => u.status === 'occupied').map(u => u.id))
      const go = ready.filter(r => {
        if (!nowTaken.has(r.unit.id)) return true
        errors.push({ row: r.row, unit: r.unit.unit_number, message: `Unit ${r.unit.unit_number} was just taken` })
        return false
      })
      const tenants = await Tenant.bulkCreate(go.map(r => ({ ...r.values, unit_id: r.unit.id, is_active: true, must_change_password: true })), { transaction })
      await Unit.update({ status: UnitStatus.OCCUPIED }, { where: { id: go.map(r => r.unit.id) }, transaction })
      for (let i = 0; i < tenants.length; i++) await this.billDeposit(tenants[i], go[i].unit, property, transaction)
      return tenants.length
    })
    const { year, month } = parseMonth()
    await billing.ensureCharges({ propertyId: property.id }, year, month).catch(err => logger.error('Billing after import failed', err))
    logger.info(`Tenants imported — property ${property.id}: ${created} added, ${errors.length} rejected`)
    return { created, ready: ready.length, errors: errors.sort((a, b) => a.row - b.row) }
  }

  async get(agentId: string, id: string): Promise<Tenant> {
    const tenant = await Tenant.findByPk(id, {
      include: [
        { model: Unit, as: 'unit', include: [{ model: Property, as: 'property' }] },
        { model: Payment, as: 'payments', separate: true, limit: 12, order: [['created_at', 'DESC']] },
      ],
    })
    if (!tenant || ((tenant.unit as Unit).property as Property).agent_id !== agentId) throw new AppError('Tenant not found', 404)
    return tenant
  }

  async update(agentId: string, id: string, data: Partial<CreateTenantDto>): Promise<Tenant> {
    const tenant = await this.get(agentId, id)
    const allowed = pick(data, ['full_name', 'phone', 'email', 'national_id', 'emergency_contact', 'lease_start', 'lease_end', 'deposit_amount', 'deposit_paid', 'notice_date', 'planned_move_out'] as const)
    await tenant.update(cleanTenantInput(allowed as Partial<CreateTenantDto>, false))
    return tenant.reload()
  }

  /**
   * Moves a tenant out: the unit becomes vacant, billing stops, and the
   * deposit refund (if any) is recorded. The account history stays.
   */
  async vacate(agentId: string, id: string, input: { move_out_date?: string; deposit_refunded?: number; note?: string } = {}): Promise<void> {
    const tenant = await this.get(agentId, id)
    if (!tenant.is_active) throw new AppError('This tenant has already moved out', 400)
    const unit = tenant.unit as Unit
    const property = unit.property as Property
    const moveOut = isDate(input.move_out_date) ? input.move_out_date! : nairobiToday()
    const refund = Math.max(0, Math.round(Number(input.deposit_refunded ?? 0)) || 0)
    if (refund > (tenant.deposit_amount ?? 0) && tenant.deposit_amount > 0) throw new AppError('Refund is more than the deposit held', 400)
    await sequelize.transaction(async (transaction) => {
      await tenant.update({
        is_active: false, lease_end: moveOut, move_out_date: moveOut, planned_move_out: null,
        deposit_refunded: refund, move_out_note: input.note?.trim().slice(0, 500) || null,
      }, { transaction })
      await Unit.update({ status: UnitStatus.VACANT }, { where: { id: unit.id }, transaction })
    })
    logger.info(`Tenant moved out — tenant ${id}, unit ${unit.id}`)
    try {
      const { OwnerService } = await import('@services/OwnerService')
      await new OwnerService().notifyVacancy(property.owner_id, unit.unit_number, property.name, tenant.full_name)
    } catch (err) {
      logger.warn('Vacancy SMS to owner not sent: ' + (err as Error).message)
    }
  }

  // ── Tenant mobile app authentication ──────────────────────────────────────

  /**
   * Tenant login — by phone number + password.
   * Phone is the unique identifier since tenants don't have email.
   */
  async login(phone: string, password: string): Promise<Tenant> {
    const tenant = await Tenant.findOne({
      where: { phone: toKePhone(phone) ?? phone, is_active: true },
      include: [{ model: Unit, as: 'unit', include: [{ model: Property, as: 'property' }] }],
    })
    if (!tenant || !tenant.password_hash) {
      throw new AppError('Invalid phone number or password', 401)
    }

    const valid = await bcrypt.compare(password, tenant.password_hash)
    if (!valid) throw new AppError('Invalid phone number or password', 401)

    await tenant.update({ last_login_at: new Date() })
    logger.info(`Tenant login — tenantId: ${tenant.id}, phone: ${phone}`)
    return tenant
  }

  /**
   * Tenant changes their own password — required on first login.
   */
  async changePassword(tenantId: string, currentPassword: string, newPassword: string): Promise<void> {
    const tenant = await Tenant.findByPk(tenantId)
    if (!tenant || !tenant.password_hash) throw new AppError('Tenant not found', 404)

    const valid = await bcrypt.compare(currentPassword, tenant.password_hash)
    if (!valid) throw new AppError('Current password is incorrect', 401)

    if (newPassword.length < 6) {
      throw new AppError('New password must be at least 6 characters', 400)
    }

    const password_hash = await bcrypt.hash(newPassword, 12)
    await tenant.update({ password_hash, must_change_password: false })
    logger.info(`Tenant changed password — tenantId: ${tenantId}`)
  }

  /**
   * Get tenant's own profile + lease info for mobile app home screen.
   */
  async getOwnProfile(tenantId: string): Promise<Tenant> {
    const tenant = await Tenant.findByPk(tenantId, {
      attributes: { exclude: ["password_hash"] },
      include: [
        {
          model: Unit, as: 'unit',
          include: [{ model: Property, as: 'property' }],
        },
      ],
    })
    if (!tenant) throw new AppError('Tenant not found', 404)
    return tenant
  }

  /**
   * Get tenant's own payment history for mobile app.
   */
  async getOwnPayments(tenantId: string): Promise<Payment[]> {
    return Payment.findAll({
      where: { tenant_id: tenantId, is_voided: false },
      order: [['created_at', 'DESC']],
      limit: 50,
    })
  }
}
