import { pick } from './pick'
import { Owner, Property } from '@models/index'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import { NotificationService } from '@services/NotificationService'
import { requireKePhone } from './phone'

type OwnerInput = { full_name?: string; phone?: string; email?: string | null; mpesa_number?: string | null }

function cleanOwner(dto: OwnerInput, creating: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (dto.full_name !== undefined || creating) {
    const name = String(dto.full_name ?? '').trim()
    if (name.length < 3) throw new AppError("Enter the owner's full name", 400)
    out.full_name = name.slice(0, 120)
  }
  if (dto.phone !== undefined || creating) out.phone = requireKePhone(dto.phone, "Owner's phone")
  if (dto.email !== undefined) {
    const email = String(dto.email ?? '').trim().toLowerCase()
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError('Enter a valid email address', 400)
    out.email = email || null
  }
  if (dto.mpesa_number !== undefined) out.mpesa_number = dto.mpesa_number ? requireKePhone(dto.mpesa_number, 'M-Pesa number') : null
  return out
}

const notif = new NotificationService()

export class OwnerService {
  // ── Notifications ──────────────────────────────────────────────────────────

  /**
   * Called by TenantService.vacate() — notifies owner via SMS when
   * their tenant leaves.
   */
  async notifyVacancy(ownerId: string, unitNumber: string, propertyName: string, tenantName: string): Promise<void> {
    const owner = await Owner.findByPk(ownerId)
    if (!owner?.phone) return

    const message =
      `FPESA MarketSync: Your tenant ${tenantName} has vacated unit ${unitNumber} ` +
      `at ${propertyName}. The unit is now vacant. ` +
      `Contact your agent for details.`

    try {
      await notif.sendSms(owner.phone, message)
      logger.info(`Vacancy SMS sent to owner ${ownerId} for unit ${unitNumber}`)
    } catch (err) {
      logger.error(`Failed to send vacancy SMS to owner ${ownerId}:`, err)
    }
  }

  // ── Agent-facing owner management ─────────────────────────────────────────

  async list(agentId: string): Promise<Owner[]> {
    return Owner.findAll({
      where: { agent_id: agentId },
      attributes: { exclude: ['password_hash'] },
      include: [{ model: Property, as: 'properties', attributes: ['id', 'name'], where: { is_active: true }, required: false }],
      order: [['created_at', 'DESC']],
    })
  }

  async create(agentId: string, dto: {
    full_name: string
    phone: string
    email?: string
    mpesa_number?: string
  }): Promise<Owner> {
    const owner = await Owner.create({
      ...cleanOwner(dto, true),
      agent_id: agentId,
      must_change_password: true,
    })
    logger.info(`Owner created — ownerId: ${owner.id}, agentId: ${agentId}`)
    return owner.reload()
  }

  async update(agentId: string, ownerId: string, dto: {
    full_name?: string
    phone?: string
    email?: string
    mpesa_number?: string
  }): Promise<Owner> {
    const owner = await Owner.findOne({ where: { id: ownerId, agent_id: agentId } })
    if (!owner) throw new AppError('Owner not found', 404)
    await owner.update(cleanOwner(pick(dto, ['full_name', 'phone', 'email', 'mpesa_number'] as const) as OwnerInput, false))
    return owner.reload()
  }
}
