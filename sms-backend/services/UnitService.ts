import { Unit, Property, Tenant, Payment, StkRequest, UnitTypeGroup, Charge, MeterReading } from '@models/index'
import { unitKey } from './PaymentEngine'
import { pick } from './pick'
import { sequelize } from '@config/db'
import { UnitStatus } from '@models/Unit'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import { billing } from './BillingService'

export interface GenerateUnitsDto {
  count: number
  prefix?: string
  startNumber?: number
  floor?: string
}

export class UnitService {
  private async assertAgentOwnsProperty(agentId: string, propertyId: string): Promise<Property> {
    const property = await Property.findOne({ where: { id: propertyId, agent_id: agentId } })
    if (!property) throw new AppError('Property not found or access denied', 404)
    return property
  }

  async list(agentId: string, propertyId: string, month?: string): Promise<Unit[]> {
    await this.assertAgentOwnsProperty(agentId, propertyId)

    return Unit.findAll({
      where: { property_id: propertyId },
      include: [
        {
          model: Tenant,
          as: 'tenants',
          where: { is_active: true },
          required: false,
          attributes: ['id', 'full_name', 'phone'],
        },
      ],
      order: [['unit_number', 'ASC']],
    })
  }

  async generate(agentId: string, propertyId: string, dto: GenerateUnitsDto): Promise<Unit[]> {
    await this.assertAgentOwnsProperty(agentId, propertyId)

    const { count, prefix = 'Unit', startNumber = 1, floor } = dto
    const units: Unit[] = []

    for (let i = 0; i < count; i++) {
      const unit_number = `${prefix} ${startNumber + i}`
      const existing = await Unit.findAll({ where: { property_id: propertyId }, attributes: ['unit_number'] })
      const clash = existing.find(u => unitKey(u.unit_number) === unitKey(unit_number) && u.unit_number !== unit_number)
      if (clash) throw new AppError(`${clash.unit_number} already exists in this property — use another prefix or starting number`, 400)
      const [unit] = await Unit.findOrCreate({
        where: { property_id: propertyId, unit_number },
        defaults: {
          property_id: propertyId,
          unit_number,
          floor: floor ?? null,
          status: UnitStatus.VACANT,
        },
      })
      units.push(unit)
    }

    logger.info(`Generated ${units.length} units for property ${propertyId}`)
    return units
  }

  async get(agentId: string, id: string): Promise<Unit> {
    const unit = await Unit.findByPk(id, {
      include: [
        { model: Property, as: 'property' },
        {
          model: Tenant,
          as: 'tenants',
          where: { is_active: true },
          required: false,
        },
        { model: Payment, as: 'payments', limit: 6, order: [['created_at', 'DESC']] },
      ],
    })
    if (!unit) throw new AppError('Unit not found', 404)

    const property = unit.property as Property
    if (property.agent_id !== agentId) throw new AppError('Access denied', 403)

    return unit
  }

  async update(agentId: string, id: string, data: Partial<Unit>): Promise<Unit> {
    const unit = await Unit.findByPk(id, {
      include: [{ model: Property, as: 'property' }],
    })
    if (!unit) throw new AppError('Unit not found', 404)

    const property = unit.property as Property
    if (property.agent_id !== agentId) throw new AppError('Access denied', 403)

    const changes = pick(data, ['unit_number', 'floor', 'status', 'unit_type_group_id'] as const)
    if (changes.unit_number !== undefined) {
      // The unit number is half of the M-Pesa account: two units in one building can't share it
      const name = String(changes.unit_number).trim().slice(0, 20)
      if (!/[A-Za-z0-9]/.test(name)) throw new AppError('Enter the unit number', 400)
      const others = await Unit.findAll({ where: { property_id: unit.property_id }, attributes: ['id', 'unit_number'] })
      const clash = others.find(o => o.id !== unit.id && unitKey(o.unit_number) === unitKey(name))
      if (clash) throw new AppError(`${clash.unit_number} already exists in this property — tenants could not be told apart when they pay`, 400)
      changes.unit_number = name
    }
    if (changes.unit_type_group_id) {
      const group = await UnitTypeGroup.findOne({ where: { id: changes.unit_type_group_id as string, property_id: unit.property_id } })
      if (!group) throw new AppError('Rent tier not found on this property', 400)
    }
    await unit.update(changes)
    return unit.reload()
  }

  /** Electricity meter numbers for a building, and which units buy tokens. */
  async saveMeters(agentId: string, propertyId: string, rows: unknown): Promise<{ saved: number }> {
    await this.assertAgentOwnsProperty(agentId, propertyId)
    if (!Array.isArray(rows) || rows.length > 1000) throw new AppError('Nothing to save', 400)
    const units = new Map((await Unit.findAll({ where: { property_id: propertyId } })).map(u => [u.id, u]))
    const seen = new Map<string, string>()
    const changes: Array<[Unit, Partial<Unit>]> = []
    for (const r of rows as Array<{ unit_id?: string; electricity_meter?: string | null; electricity_token?: boolean }>) {
      const unit = units.get(String(r?.unit_id))
      if (!unit) throw new AppError('A meter refers to a unit outside this property', 400)
      const change: Partial<Unit> = {}
      if (r.electricity_meter !== undefined) {
        const meter = String(r.electricity_meter ?? '').toUpperCase().replace(/[\s-]/g, '')
        if (meter && !/^[0-9A-Z]{4,20}$/.test(meter)) throw new AppError(`Unit ${unit.unit_number}: enter the meter number as printed on the meter`, 400)
        // Two tenants with one number would top up each other's lights
        if (meter && seen.has(meter)) throw new AppError(`Units ${seen.get(meter)} and ${unit.unit_number} have the same meter number`, 400)
        if (meter) seen.set(meter, unit.unit_number)
        change.electricity_meter = meter || null
      }
      if (r.electricity_token !== undefined) change.electricity_token = r.electricity_token === true
      changes.push([unit, change])
    }
    // Against units not in this save too
    const saving = new Set(changes.map(([u]) => u.id))
    for (const u of units.values()) {
      if (u.electricity_meter && !saving.has(u.id) && seen.has(u.electricity_meter)) throw new AppError(`Units ${u.unit_number} and ${seen.get(u.electricity_meter)} have the same meter number`, 400)
    }
    const switched = changes.some(([u, c]) => c.electricity_token !== undefined && c.electricity_token !== !!u.electricity_token)
    await sequelize.transaction(async (transaction) => { for (const [u, c] of changes) await u.update(c, { transaction }) })
    if (switched) await billing.refreshMonth(propertyId)
    return { saved: changes.length }
  }

  async remove(agentId: string, id: string): Promise<void> {
    const unit = await Unit.findByPk(id, {
      include: [
        { model: Property, as: 'property' },
        { model: Tenant, as: 'tenants', where: { is_active: true }, required: false },
      ],
    })
    if (!unit) throw new AppError('Unit not found', 404)

    const property = unit.property as Property
    if (property.agent_id !== agentId) throw new AppError('Access denied', 403)

    const activeTenants = (unit.tenants as Tenant[]) ?? []
    if (activeTenants.length > 0) {
      throw new AppError('Cannot delete unit with active tenant — vacate first', 400)
    }

    const paymentCount = await Payment.count({ where: { unit_id: id } })
    if (paymentCount > 0) {
      throw new AppError(
        `Cannot delete unit — it has ${paymentCount} payment record(s) on file. ` +
        `Units with payment history are kept for accounting records.`,
        400
      )
    }

    // Past (vacated) tenants and STK attempts still point at the unit. With no
    // payments on file they carry no accounting history, so they go with it.
    await sequelize.transaction(async (transaction) => {
      await StkRequest.destroy({ where: { unit_id: id }, transaction })
      await MeterReading.destroy({ where: { unit_id: id }, transaction })
      await Charge.destroy({ where: { unit_id: id }, transaction })
      await Tenant.destroy({ where: { unit_id: id, is_active: false }, transaction })
      await unit.destroy({ transaction })
    })
    logger.info(`Unit deleted — id: ${id}`)
  }
}
