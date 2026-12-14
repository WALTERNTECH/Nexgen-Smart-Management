import { Maintenance, Property, Unit } from '@models/index'
import { pick } from './pick'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'

export interface CreateMaintenanceDto {
  property_id: string
  unit_id?: string
  description: string
  amount: number
  month: number
  year: number
  receipt_url?: string
}

export class MaintenanceService {
  private async assertOwnership(agentId: string, propertyId: string): Promise<void> {
    const property = await Property.findOne({ where: { id: propertyId, agent_id: agentId } })
    if (!property) throw new AppError('Property not found or access denied', 404)
  }

  async list(agentId: string, filters: Record<string, unknown>): Promise<Maintenance[]> {
    const where: Record<string, unknown> = {}

    if (filters.propertyId) {
      await this.assertOwnership(agentId, filters.propertyId as string)
      where['property_id'] = filters.propertyId
    }
    if (filters.month) where['month'] = filters.month
    if (filters.year) where['year'] = filters.year

    // Filter by agent's properties
    const agentProperties = await Property.findAll({
      where: { agent_id: agentId },
      attributes: ['id'],
    })
    const propertyIds = agentProperties.map((p) => p.id)

    return Maintenance.findAll({
      where: { ...where, property_id: propertyIds },
      include: [{ model: Property, as: 'property', attributes: ['id', 'name'] }, { model: Unit, as: 'unit', attributes: ['id', 'unit_number'] }],
      order: [['created_at', 'DESC']],
      limit: 500,
    })
  }

  async create(agentId: string, userId: string, dto: CreateMaintenanceDto): Promise<Maintenance> {
    await this.assertOwnership(agentId, dto.property_id)
    const amount = Math.round(Number(dto.amount))
    if (!Number.isFinite(amount) || amount < 1) throw new AppError('Enter the amount spent', 400)
    const description = String(dto.description ?? '').trim()
    if (description.length < 2) throw new AppError('Describe the expense', 400)
    const now = new Date()
    const month = Number(dto.month) || now.getMonth() + 1
    const year = Number(dto.year) || now.getFullYear()
    if (month < 1 || month > 12) throw new AppError('Invalid month', 400)
    if (dto.unit_id) {
      const unit = await Unit.findOne({ where: { id: dto.unit_id, property_id: dto.property_id } })
      if (!unit) throw new AppError('Unit not found on this property', 400)
    }
    const item = await Maintenance.create({
      property_id: dto.property_id, unit_id: dto.unit_id || null, description: description.slice(0, 255),
      amount, month, year, receipt_url: dto.receipt_url || null, created_by: userId,
    })
    logger.info(`Expense recorded — property ${dto.property_id}, KES ${amount}`)
    return item
  }

  async update(
    agentId: string,
    id: string,
    data: Partial<CreateMaintenanceDto>
  ): Promise<Maintenance> {
    const item = await Maintenance.findByPk(id, {
      include: [{ model: Property, as: 'property' }],
    })

    if (!item) throw new AppError('Maintenance item not found', 404)
    await this.assertOwnership(agentId, item.property_id)

    const changes = pick(data, ['description', 'amount', 'month', 'year', 'receipt_url', 'unit_id'] as const)
    if (changes.unit_id) {
      const unit = await Unit.findOne({ where: { id: changes.unit_id as string, property_id: item.property_id } })
      if (!unit) throw new AppError('Unit not found on this property', 400)
    }
    await item.update(changes)
    return item.reload()
  }

  async remove(agentId: string, id: string): Promise<void> {
    const item = await Maintenance.findByPk(id)
    if (!item) throw new AppError('Maintenance item not found', 404)
    await this.assertOwnership(agentId, item.property_id)
    await item.destroy()
    logger.info(`Maintenance item deleted — id: ${id}`)
  }
}
