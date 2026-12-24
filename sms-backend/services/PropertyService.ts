import { Property, Unit, Owner, Payment, Maintenance, UnitTypeGroup } from '@models/index'
import { pick } from './pick'
import { UnitStatus } from '@models/Unit'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import { newPayCode } from './payCode'
import { billing } from './BillingService'

const BILLING_FIELDS = ['rent_due_day', 'late_fee', 'water_billing', 'water_rate', 'electricity_billing', 'electricity_rate', 'service_charge'] as const

/** Checks and normalises property settings an agent can set. */
function cleanSettings(dto: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (dto.name !== undefined) {
    const name = String(dto.name ?? '').trim()
    if (name.length < 2) throw new AppError('Enter the property name', 400)
    out.name = name.slice(0, 120)
  }
  if (dto.location !== undefined) {
    const location = String(dto.location ?? '').trim()
    if (location.length < 2) throw new AppError('Enter the location', 400)
    out.location = location.slice(0, 200)
  }
  const int = (k: string, min: number, max: number, label: string) => {
    if (dto[k] === undefined || dto[k] === null || dto[k] === '') return
    const n = Math.round(Number(dto[k]))
    if (!Number.isFinite(n) || n < min || n > max) throw new AppError(`${label} must be between ${min} and ${max.toLocaleString()}`, 400)
    out[k] = n
  }
  int('default_rent', 0, 10_000_000, 'Rent')
  int('rent_due_day', 1, 28, 'Rent due day')
  int('late_fee', 0, 1_000_000, 'Late fee')
  int('water_rate', 0, 100_000, 'Water rate')
  int('electricity_rate', 0, 100_000, 'Electricity rate')
  int('service_charge', 0, 1_000_000, 'Service charge')
  for (const k of ['water_billing', 'electricity_billing']) {
    if (dto[k] === undefined) continue
    // 'token': the tenant buys prepaid electricity, so nothing is billed
    if (!['none', 'metered', 'flat', ...(k === 'electricity_billing' ? ['token'] : [])].includes(String(dto[k]))) throw new AppError(`Choose how ${k === 'water_billing' ? 'water' : 'electricity'} is paid`, 400)
    out[k] = dto[k]
  }
  if (dto.color_hex !== undefined && /^[0-9A-Fa-f]{6}$/.test(String(dto.color_hex))) out.color_hex = String(dto.color_hex)
  if (dto.is_active !== undefined) out.is_active = !!dto.is_active
  return out
}

export interface CreatePropertyDto {
  owner_id: string
  name: string
  location: string
  default_rent?: number
  color_hex?: string
  rent_due_day?: number
  late_fee?: number
  water_billing?: string
  water_rate?: number
  electricity_billing?: string
  electricity_rate?: number
  service_charge?: number
}

export type UpdatePropertyDto = Partial<Omit<CreatePropertyDto, 'owner_id'>> & { is_active?: boolean }

export class PropertyService {

  async list(agentId: string): Promise<Property[]> {
    return Property.findAll({
      where: { agent_id: agentId, is_active: true },
      include: [
        { model: Owner, as: 'owner', attributes: ['id', 'full_name', 'phone'] },
        { model: Unit, as: 'units', attributes: ['id', 'unit_number', 'status', 'floor', 'unit_type_group_id', 'electricity_meter', 'electricity_token'] },
        { model: UnitTypeGroup, as: 'unit_type_groups', attributes: ['id', 'name', 'rent_amount'] },
      ],
      order: [['created_at', 'DESC']],
    })
  }

  /**
   * Creates a property shell only. Rent tiers and units are added
   * afterward by the owner via RentService.createUnitTypeGroup —
   * this allows properties with mixed rent amounts (e.g. 20 units
   * @ KES 30, 10 units @ KES 12, 10 units @ KES 50).
   */
  async create(agentId: string, dto: CreatePropertyDto): Promise<Property> {
    const owner = await Owner.findOne({ where: { id: dto.owner_id, agent_id: agentId } })
    if (!owner) throw new AppError('Owner not found or does not belong to you', 404)

    const settings = cleanSettings({ ...dto, name: dto.name ?? '', location: dto.location ?? '' })
    const property = await Property.create({
      ...settings,
      agent_id: agentId,
      owner_id: dto.owner_id,
      default_rent: settings.default_rent ?? 0,
      pay_code: await newPayCode(String(settings.name)),
      is_active: true,
    })

    logger.info(`Property created — id: ${property.id}, owner: ${dto.owner_id}`)
    return this.get(agentId, property.id)
  }

  async get(agentId: string, id: string): Promise<Property> {
    const property = await Property.findOne({
      where: { id, agent_id: agentId },
      include: [
        { model: Owner, as: 'owner', attributes: ['id', 'full_name', 'phone', 'email', 'mpesa_number'] },
        {
          model: UnitTypeGroup, as: 'unit_type_groups',
          attributes: ['id', 'name', 'rent_amount', 'sort_order'],
          order: [['sort_order', 'ASC']],
        },
        {
          model: Unit, as: 'units',
          attributes: ['id', 'unit_number', 'status', 'floor', 'unit_type_group_id', 'electricity_meter', 'electricity_token'],
        },
      ],
    })
    if (!property) throw new AppError('Property not found', 404)
    return property
  }

  async update(agentId: string, id: string, dto: UpdatePropertyDto): Promise<Property> {
    const property = await Property.findOne({ where: { id, agent_id: agentId } })
    if (!property) throw new AppError('Property not found', 404)
    const changes = cleanSettings(pick(dto as Record<string, unknown>, ['name', 'location', 'default_rent', 'color_hex', 'is_active', ...BILLING_FIELDS] as const))
    const ownerId = (dto as { owner_id?: string }).owner_id
    if (ownerId && ownerId !== property.owner_id) {
      const owner = await Owner.findOne({ where: { id: ownerId, agent_id: agentId } })
      if (!owner) throw new AppError('Owner not found', 404)
      changes.owner_id = ownerId
    }
    const repriced = (['default_rent', 'water_billing', 'water_rate', 'electricity_billing', 'electricity_rate', 'service_charge'] as const)
      .some((k) => k in changes && changes[k] !== property[k])
    await property.update(changes)
    // A changed price is on this month's bills straight away
    if (repriced) await billing.refreshMonth(id)
    return this.get(agentId, id)
  }

  async remove(agentId: string, id: string): Promise<void> {
    const property = await Property.findOne({
      where: { id, agent_id: agentId },
      include: [{
        model: Unit, as: 'units',
        where: { status: UnitStatus.OCCUPIED },
        required: false,
      }],
    })
    if (!property) throw new AppError('Property not found', 404)

    const occupiedUnits = (property.units as Unit[]) ?? []
    if (occupiedUnits.length > 0) {
      throw new AppError(
        `Cannot delete property with ${occupiedUnits.length} occupied unit(s) — vacate all tenants first`,
        400
      )
    }

    await property.update({ is_active: false })
    logger.info(`Property deactivated — id: ${id}`)
  }

  /**
   * Per-property collection summary. total_expected sums each occupied
   * unit's rent from its UnitTypeGroup (or default_rent if ungrouped) —
   * correctly handling properties with mixed rent tiers.
   */
  async summary(agentId: string, propertyId: string, month?: string): Promise<object> {
    const property = await Property.findOne({
      where: { id: propertyId, agent_id: agentId },
    })
    if (!property) throw new AppError('Property not found', 404)

    const now = new Date()
    const [year, mon] = month
      ? month.split('-').map(Number)
      : [now.getFullYear(), now.getMonth() + 1]

    const units = await Unit.findAll({
      where: { property_id: propertyId },
      include: [{ model: UnitTypeGroup, as: 'unit_type_group', attributes: ['rent_amount'] }],
    })

    const totalUnits = units.length
    const occupiedUnits = units.filter((u: Unit) => u.status === UnitStatus.OCCUPIED)
    const vacantUnits = totalUnits - occupiedUnits.length

    const totalExpected = occupiedUnits.reduce((sum: number, u: Unit) => {
      const group = u.unit_type_group as UnitTypeGroup | undefined
      return sum + (group?.rent_amount ?? property.default_rent)
    }, 0)

    const payments = await Payment.findAll({
      where: { property_id: propertyId, month: mon, year, is_voided: false },
    })
    const totalCollected = payments.reduce((sum: number, p: Payment) => sum + p.gross_amount, 0)
    const platformFee = payments.reduce((sum: number, p: Payment) => sum + p.platform_fee, 0)

    const maintenance = await Maintenance.findAll({
      where: { property_id: propertyId, month: mon, year },
    })
    const maintenanceCost = maintenance.reduce((sum: number, m: Maintenance) => sum + m.amount, 0)

    return {
      property: { id: property.id, name: property.name },
      period: { month: mon, year },
      units: { total: totalUnits, occupied: occupiedUnits.length, vacant: vacantUnits },
      financials: {
        expected: totalExpected,
        collected: totalCollected,
        platform_fee: platformFee,
        maintenance: maintenanceCost,
        net_to_owner: totalCollected - platformFee - maintenanceCost,
        collection_rate: totalExpected > 0
          ? Math.round((totalCollected / totalExpected) * 100)
          : 0,
      },
    }
  }
}