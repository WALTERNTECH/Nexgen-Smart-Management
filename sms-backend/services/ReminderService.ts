import { Op } from 'sequelize'
import { Tenant, Unit, Property, ReminderLog, Agent } from '@models/index'
import { ReminderChannel, ReminderStatus, ReminderTrigger } from '@models/ReminderLog'
import { NotificationService } from './NotificationService'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import { billing, parseMonth } from './BillingService'
import { mpesa } from './MpesaService'
import { accountFor } from './payCode'

export interface SendReminderInput {
  tenantIds: string[]
  channel: ReminderChannel
  customMessage?: string
  trigger?: ReminderTrigger
}

export interface ReminderResult {
  sent: number
  failed: number
  skipped: number
  details: Array<{ tenantId: string; status: string; error?: string }>
}

export const DEFAULT_SMS_TEMPLATE =
  'Dear [Tenant Name], your balance for [Unit Number] at [Property Name] is [Amount Due]. ' +
  'Pay via M-Pesa Paybill [Paybill], Account [Account]. Thank you.'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function render(template: string, v: Record<string, string>): string {
  return template
    .replace(/\[Tenant Name\]/gi, v.tenantName)
    .replace(/\[Unit Number\]/gi, v.unitNumber)
    .replace(/\[Property Name\]/gi, v.propertyName)
    .replace(/\[Amount Due\]/gi, v.amountDue)
    .replace(/\[Month\]/gi, v.month)
    .replace(/\[Paybill\]/gi, v.paybill)
    .replace(/\[Account\]/gi, v.account)
}

export class ReminderService {
  private notif = new NotificationService()

  /** Sends to specific tenants of this agent, quoting each tenant's real balance. */
  async send(agentId: string, input: SendReminderInput): Promise<ReminderResult> {
    const agent = await Agent.findByPk(agentId)
    if (!agent) throw new AppError('Agent not found', 404)
    const ids = [...new Set((input.tenantIds ?? []).filter(Boolean))]
    if (!ids.length) throw new AppError('Choose at least one tenant', 400)
    const result: ReminderResult = { sent: 0, failed: 0, skipped: 0, details: [] }

    const tenants = await Tenant.findAll({
      where: { id: ids, is_active: true },
      include: [{ model: Unit, as: 'unit', required: true,
        include: [{ model: Property, as: 'property', required: true, where: { agent_id: agentId } }] }],
    })
    const found = new Set(tenants.map(t => t.id))
    for (const id of ids) {
      if (!found.has(id)) {
        result.skipped++
        result.details.push({ tenantId: id, status: 'skipped', error: 'Tenant not found' })
      }
    }
    if (!tenants.length) return result

    const { year, month } = parseMonth()
    const totals = await billing.tenantTotals({ agentId }, year, month)
    const config = await mpesa.config().catch(() => null)
    const paybill = config?.shortcode ?? ''
    const template = agent.reminder_template_sms?.trim() || DEFAULT_SMS_TEMPLATE

    for (const tenant of tenants) {
      const unit = tenant.unit as Unit
      const property = unit.property as Property
      const balance = Math.max(totals.get(tenant.id)?.balance ?? 0, 0)
      const message = input.customMessage?.trim() || render(template, {
        tenantName: tenant.full_name,
        unitNumber: unit.unit_number,
        propertyName: property.name,
        amountDue: `KES ${balance.toLocaleString('en-KE')}`,
        month: `${MONTHS[month - 1]} ${year}`,
        paybill,
        account: accountFor(property.pay_code, unit.unit_number),
      })
      const log = await ReminderLog.create({
        tenant_id: tenant.id,
        unit_id: unit.id,
        property_id: property.id,
        channel: ReminderChannel.SMS,
        status: ReminderStatus.PENDING,
        triggered_by: input.trigger ?? ReminderTrigger.MANUAL,
        message_body: message.slice(0, 1000),
      })
      try {
        const sent = await this.notif.sendSms(tenant.phone, message)
        await log.update({ status: ReminderStatus.DELIVERED, provider_message_id: sent.messageId })
        result.sent++
        result.details.push({ tenantId: tenant.id, status: 'sent' })
      } catch (err) {
        const errorMsg = (err as Error).message
        await log.update({ status: ReminderStatus.FAILED, error_message: errorMsg.slice(0, 500) })
        result.failed++
        result.details.push({ tenantId: tenant.id, status: 'failed', error: errorMsg })
      }
    }
    logger.info(`Reminders — agent ${agentId}: sent ${result.sent}, failed ${result.failed}, skipped ${result.skipped}`)
    return result
  }

  /**
   * Reminds every tenant who owes money. Tenants already reminded today are
   * skipped, so the daily job and the button can't double-message anyone.
   */
  async sendBulkOverdue(agentId: string, _month?: string, trigger: ReminderTrigger = ReminderTrigger.MANUAL): Promise<ReminderResult> {
    const { year, month } = parseMonth()
    await billing.ensureCharges({ agentId }, year, month)
    const totals = await billing.tenantTotals({ agentId }, year, month)
    const owing = [...totals.entries()].filter(([, t]) => t.balance > 0).map(([id]) => id)
    if (!owing.length) return { sent: 0, failed: 0, skipped: 0, details: [] }

    const since = new Date(Date.now() - 20 * 3600_000)
    const recent = await ReminderLog.findAll({
      where: { tenant_id: owing, created_at: { [Op.gte]: since }, status: { [Op.ne]: ReminderStatus.FAILED } },
      attributes: ['tenant_id'],
    })
    const done = new Set(recent.map(r => r.tenant_id))
    const due = owing.filter(id => !done.has(id)).slice(0, 150)
    if (!due.length) return { sent: 0, failed: 0, skipped: owing.length, details: [] }
    const res = await this.send(agentId, { tenantIds: due, channel: ReminderChannel.SMS, trigger })
    res.skipped += owing.length - due.length
    return res
  }

  async logs(agentId: string, filters: Record<string, unknown>): Promise<ReminderLog[]> {
    const where: Record<string, unknown> = {}
    if (filters.status) where.status = filters.status
    if (filters.channel) where.channel = filters.channel
    return ReminderLog.findAll({
      where,
      include: [
        { model: Property, as: 'property', attributes: [], where: { agent_id: agentId }, required: true },
        { model: Tenant, as: 'tenant', attributes: ['id', 'full_name', 'phone'] },
        { model: Unit, as: 'unit', attributes: ['id', 'unit_number'] },
      ],
      order: [['created_at', 'DESC']],
      limit: 200,
    })
  }

  private async ownedLog(agentId: string, logId: string): Promise<ReminderLog> {
    const log = await ReminderLog.findByPk(logId, {
      include: [{ model: Property, as: 'property', attributes: ['agent_id'] }],
    })
    if (!log || (log.property as Property | undefined)?.agent_id !== agentId) throw new AppError('Reminder not found', 404)
    return log
  }

  async retry(agentId: string, logId: string): Promise<ReminderResult> {
    const log = await this.ownedLog(agentId, logId)
    if (log.status !== ReminderStatus.FAILED) throw new AppError('Only failed reminders can be retried', 400)
    return this.send(agentId, { tenantIds: [log.tenant_id], channel: ReminderChannel.SMS })
  }

  async deleteLog(agentId: string, logId: string): Promise<void> {
    const log = await this.ownedLog(agentId, logId)
    await log.destroy()
  }
}
