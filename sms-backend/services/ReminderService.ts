import { Op } from 'sequelize'
import { Tenant, Unit, Property, ReminderLog, Agent } from '@models/index'
import { ReminderChannel, ReminderStatus, ReminderTrigger } from '@models/ReminderLog'
import { NotificationService, SmsAccountError } from './NotificationService'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import { billing, parseMonth, BillingService, TenantTotal } from './BillingService'
import { mpesa } from './MpesaService'
import { accountFor } from './payCode'
import { payLinkFor } from './payLink'
import { inNameOf } from './smsName'
import { redisExists, redisSet } from '@config/redis'
import { nairobiDate } from '../jobs/time'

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
  /** Tenants in the group still waiting for this run (sent in the next call) */
  remaining?: number
  details: Array<{ tenantId: string; status: string; error?: string }>
}

/** Who a group reminder goes to */
export type ReminderGroup = 'unpaid' | 'partial' | 'owing'

/** To tenants who have paid nothing towards what they owe */
export const DEFAULT_UNPAID_TEMPLATE =
  'Dear [First Name], we have not received your rent for [Month] for [Unit Number], [Property Name]. ' +
  'Amount due: [Amount Due][Arrears Note]. Pay by M-Pesa or bank app: Paybill [Paybill], Account [Account], or tap [Pay Link]'

/** To tenants who have paid part of what they owe */
export const DEFAULT_PARTIAL_TEMPLATE =
  'Dear [First Name], thank you for your payment of [Amount Paid] for [Unit Number], [Property Name]. ' +
  'Your remaining balance is [Amount Due]. Pay by M-Pesa or bank app: Paybill [Paybill], Account [Account], or tap [Pay Link]'

/** A few days before rent is due, for agents who switch it on */
export const DEFAULT_UPCOMING_TEMPLATE =
  'Dear [First Name], your rent for [Month] for [Unit Number], [Property Name] is due on [Due Date]. ' +
  'Amount: [Amount Due]. Pay by M-Pesa or bank app: Paybill [Paybill], Account [Account], or tap [Pay Link]'

/** Kept for older imports */
export const DEFAULT_SMS_TEMPLATE = DEFAULT_UNPAID_TEMPLATE

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const kes = (n: number) => `KES ${Math.round(n).toLocaleString('en-KE')}`

export interface ReminderVars {
  tenantName: string; unitNumber: string; propertyName: string; month: string; paybill: string; account: string
  amountDue: number; amountPaid: number; arrears: number; monthCharge: number
  payLink?: string; dueDate?: string
}

/** Fills a template with one tenant's own figures. */
export function renderReminder(template: string, v: ReminderVars): string {
  const first = v.tenantName.trim().split(/\s+/)[0] ?? v.tenantName
  // Until the platform paybill is set, name it in words ("Paybill [Paybill]" → "the FPESA paybill")
  const base = v.paybill ? template : template.replace(/(M-?Pesa\s+)?Paybill\s+(no\.?\s*|number\s*)?\[Paybill\]/gi, 'the FPESA paybill')
  const out = base
    .replace(/\[Tenant Name\]/gi, v.tenantName)
    .replace(/\[First Name\]/gi, first)
    .replace(/\[Unit Number\]/gi, v.unitNumber)
    .replace(/\[Property Name\]/gi, v.propertyName)
    .replace(/\[Amount Due\]|\[Balance\]/gi, kes(v.amountDue))
    .replace(/\[Amount Paid\]/gi, kes(v.amountPaid))
    .replace(/\[Arrears Note\]/gi, v.arrears > 0 ? ` (including ${kes(v.arrears)} from earlier months)` : '')
    .replace(/\[Arrears\]/gi, kes(Math.max(v.arrears, 0)))
    .replace(/\[Month Charge\]|\[Rent\]/gi, kes(v.monthCharge))
    .replace(/\[Month\]/gi, v.month)
    .replace(/\[Paybill\]/gi, v.paybill || 'the FPESA paybill')
    .replace(/\[Account\]/gi, v.account)
    .replace(/\[Due Date\]/gi, v.dueDate ?? '')
    .replace(v.payLink ? /\[Pay Link\]/gi : /,? (or tap:? )?\[Pay Link\]/gi, v.payLink ?? '')
  // Older templates wrote "KES [Amount Due]"
  return out.replace(/KES\s+KES/g, 'KES').replace(/\s{2,}/g, ' ').trim()
}

/** How much a part-paying tenant has put towards what they owe now. */
function amountPaidOf(t: TenantTotal): number {
  return t.paidMonth > 0 ? t.paidMonth : Math.max(-t.broughtForward, 0)
}

type Recipient = {
  tenant: Tenant; unit: Unit; property: Property
  status: 'unpaid' | 'partial'; totals: TenantTotal; message: string
}

export class ReminderService {
  private notif = new NotificationService()

  /**
   * Every tenant of this agent in the group, each with the exact message
   * they would get: their own balance, what they have paid, and arrears
   * from earlier months.
   */
  private async recipients(agentId: string, opts: { group: ReminderGroup; propertyId?: string; tenantIds?: string[]; customMessage?: string }): Promise<Recipient[]> {
    const agent = await Agent.findByPk(agentId)
    if (!agent) throw new AppError('Agent not found', 404)
    const { year, month } = parseMonth()
    const scope = { agentId, ...(opts.propertyId ? { propertyId: opts.propertyId } : {}) }
    await billing.ensureCharges(scope, year, month)
    const totals = await billing.tenantTotals(scope, year, month)

    const wanted: string[] = []
    for (const [id, t] of totals) {
      const st = BillingService.statusOf(t)
      if (st === 'paid') continue
      if (opts.group === 'owing' || opts.group === st) wanted.push(id)
    }
    const filtered = opts.tenantIds ? wanted.filter(id => opts.tenantIds!.includes(id)) : wanted
    if (!filtered.length) return []

    const tenants = await Tenant.findAll({
      where: { id: filtered, is_active: true },
      attributes: ['id', 'full_name', 'phone', 'unit_id'],
      include: [{ model: Unit, as: 'unit', required: true, attributes: ['id', 'unit_number', 'property_id'],
        include: [{ model: Property, as: 'property', required: true, where: { agent_id: agentId }, attributes: ['id', 'name', 'pay_code'] }] }],
    })
    const config = await mpesa.config().catch(() => null)
    const paybill = config?.source === 'console' ? config.shortcode : ''
    const unpaidTpl = agent.reminder_template_sms?.trim() || DEFAULT_UNPAID_TEMPLATE
    const partialTpl = agent.reminder_template_partial?.trim() || DEFAULT_PARTIAL_TEMPLATE

    return tenants.map(tenant => {
      const unit = tenant.unit as Unit
      const property = unit.property as Property
      const t = totals.get(tenant.id)!
      const status = BillingService.statusOf(t) as 'unpaid' | 'partial'
      const vars: ReminderVars = {
        tenantName: tenant.full_name, unitNumber: unit.unit_number, propertyName: property.name,
        month: `${MONTHS[month - 1]} ${year}`, paybill, account: accountFor(property.pay_code, unit.unit_number),
        amountDue: Math.max(t.balance, 0), amountPaid: amountPaidOf(t), arrears: Math.max(t.broughtForward, 0), monthCharge: t.chargedMonth,
        payLink: payLinkFor(tenant.id, property.pay_code, unit.unit_number),
      }
      const message = inNameOf(agent, renderReminder(opts.customMessage?.trim() || (status === 'partial' ? partialTpl : unpaidTpl), vars))
      return { tenant, unit, property, status, totals: t, message }
    }).sort((a, b) => a.property.name.localeCompare(b.property.name) || a.unit.unit_number.localeCompare(b.unit.unit_number, undefined, { numeric: true }))
  }

  /**
   * Tenants reminded in the last 20 hours: not texted again by a group send.
   * One whose text failed can be sent again by the agent at once; the daily
   * job leaves them, so a wrong number is not tried every 15 minutes.
   */
  private async remindedRecently(ids: string[], countFailed = false): Promise<Set<string>> {
    if (!ids.length) return new Set()
    const recent = await ReminderLog.findAll({
      where: {
        tenant_id: ids, created_at: { [Op.gte]: new Date(Date.now() - 20 * 3600_000) },
        ...(countFailed ? {} : { status: { [Op.ne]: ReminderStatus.FAILED } }),
      },
      attributes: ['tenant_id'],
    })
    return new Set(recent.map(r => r.tenant_id))
  }

  /** What a group send would do, tenant by tenant, before anything is sent. */
  async preview(agentId: string, q: { group?: string; propertyId?: string }) {
    const group = (['unpaid', 'partial', 'owing'].includes(String(q.group)) ? q.group : 'owing') as ReminderGroup
    const list = await this.recipients(agentId, { group, propertyId: q.propertyId || undefined })
    const recent = await this.remindedRecently(list.map(r => r.tenant.id))
    return {
      group,
      counts: {
        total: list.length,
        unpaid: list.filter(r => r.status === 'unpaid').length,
        partial: list.filter(r => r.status === 'partial').length,
        reminded_today: list.filter(r => recent.has(r.tenant.id)).length,
      },
      tenants: list.map(r => ({
        tenant_id: r.tenant.id, name: r.tenant.full_name, phone: r.tenant.phone,
        unit: r.unit.unit_number, property: r.property.name, status: r.status,
        balance: Math.max(r.totals.balance, 0), paid: amountPaidOf(r.totals), arrears: Math.max(r.totals.broughtForward, 0),
        reminded_today: recent.has(r.tenant.id), message: r.message,
      })),
    }
  }

  private async deliver(r: Recipient, trigger: ReminderTrigger): Promise<{ ok: boolean; error?: string }> {
    const log = await ReminderLog.create({
      tenant_id: r.tenant.id, unit_id: r.unit.id, property_id: r.property.id,
      channel: ReminderChannel.SMS, status: ReminderStatus.PENDING, triggered_by: trigger,
      message_body: r.message.slice(0, 1000),
    })
    try {
      const sent = await this.notif.sendSms(r.tenant.phone, r.message)
      await log.update({ status: ReminderStatus.DELIVERED, provider_message_id: sent.messageId })
      return { ok: true }
    } catch (err) {
      if (err instanceof SmsAccountError) {
        // Nobody can be texted: this tenant was not tried, so the next run still reaches them
        await log.destroy()
        throw err
      }
      const error = (err as Error).message
      await log.update({ status: ReminderStatus.FAILED, error_message: error.slice(0, 500) })
      return { ok: false, error }
    }
  }

  /** Sends to a list of recipients, a few at a time. */
  private async deliverAll(list: Recipient[], trigger: ReminderTrigger, result: ReminderResult): Promise<void> {
    let i = 0
    let stopped: SmsAccountError | null = null
    const worker = async () => {
      while (i < list.length && !stopped) {
        const r = list[i++]
        let res: { ok: boolean; error?: string }
        try { res = await this.deliver(r, trigger) } catch (err) {
          if (!(err instanceof SmsAccountError)) throw err
          stopped = err
          return
        }
        if (res.ok) result.sent++
        else result.failed++
        result.details.push({ tenantId: r.tenant.id, status: res.ok ? 'sent' : 'failed', ...(res.error ? { error: res.error } : {}) })
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, list.length) }, worker))
    const halt = stopped as SmsAccountError | null
    if (halt) {
      logger.error(`Reminders stopped: ${halt.reason}. Sent ${result.sent} of ${list.length}`)
      if (!result.sent) throw halt
      result.remaining = (result.remaining ?? 0) + list.length - result.sent - result.failed
    }
  }

  /** Sends to specific tenants of this agent, each message tailored to their status. */
  async send(agentId: string, input: SendReminderInput): Promise<ReminderResult> {
    const ids = [...new Set((input.tenantIds ?? []).filter(Boolean).map(String))]
    if (!ids.length) throw new AppError('Choose at least one tenant', 400)
    const result: ReminderResult = { sent: 0, failed: 0, skipped: 0, details: [] }
    const list = await this.recipients(agentId, { group: 'owing', tenantIds: ids, customMessage: input.customMessage })
    const found = new Set(list.map(r => r.tenant.id))
    for (const id of ids) {
      if (found.has(id)) continue
      result.skipped++
      result.details.push({ tenantId: id, status: 'skipped', error: 'Nothing owed, or tenant not found' })
    }
    if (ids.length === 1 && !list.length) throw new AppError('This tenant owes nothing — no reminder needed', 400)
    await this.deliverAll(list, input.trigger ?? ReminderTrigger.MANUAL, result)
    logger.info(`Reminders — agent ${agentId}: sent ${result.sent}, failed ${result.failed}, skipped ${result.skipped}`)
    return result
  }

  /**
   * Reminds a group — tenants who have not paid at all, those who paid part,
   * or both — each with their own figures. Tenants reminded in the last 20
   * hours are skipped, so the daily job and the button never double-text.
   * Sends at most `limit` per call; `remaining` says how many are left.
   */
  async sendGroup(agentId: string, opts: {
    group?: string; propertyId?: string; tenantIds?: string[]; trigger?: ReminderTrigger; limit?: number
  }): Promise<ReminderResult> {
    const group = (['unpaid', 'partial', 'owing'].includes(String(opts.group)) ? opts.group : 'owing') as ReminderGroup
    const tenantIds = Array.isArray(opts.tenantIds) ? opts.tenantIds.map(String).slice(0, 5000) : undefined
    const list = await this.recipients(agentId, { group, propertyId: opts.propertyId || undefined, tenantIds })
    const recent = await this.remindedRecently(list.map(r => r.tenant.id), opts.trigger === ReminderTrigger.AUTO)
    const due = list.filter(r => !recent.has(r.tenant.id))
    const limit = Math.min(Math.max(Number(opts.limit) || 150, 1), 200)
    const batch = due.slice(0, limit)
    const result: ReminderResult = { sent: 0, failed: 0, skipped: list.length - due.length, remaining: due.length - batch.length, details: [] }
    await this.deliverAll(batch, opts.trigger ?? ReminderTrigger.MANUAL, result)
    logger.info(`Group reminders (${group}) — agent ${agentId}: sent ${result.sent}, failed ${result.failed}, skipped ${result.skipped}, remaining ${result.remaining}`)
    return result
  }

  /**
   * The nudge before rent is due: tenants whose due day is `daysBefore` days
   * away and who have not covered that month yet. Money already paid ahead is
   * taken off; older arrears are left to the other reminders.
   */
  async sendUpcoming(agentId: string, daysBefore: number, limit = 150): Promise<ReminderResult> {
    const result: ReminderResult = { sent: 0, failed: 0, skipped: 0, remaining: 0, details: [] }
    const now = nairobiDate()
    const due = new Date(Date.UTC(now.year, now.month - 1, now.day + daysBefore))
    const year = due.getUTCFullYear(), month = due.getUTCMonth() + 1, day = due.getUTCDate()
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
    const properties = (await Property.findAll({ where: { agent_id: agentId, is_active: true }, attributes: ['id', 'name', 'pay_code', 'rent_due_day'] }))
      .filter(p => Math.min(Number(p.rent_due_day) || 5, lastDay) === day)
    if (!properties.length) return result
    const agent = await Agent.findByPk(agentId, { attributes: ['business_name', 'reminder_name'] })
    const config = await mpesa.config().catch(() => null)
    const paybill = config?.source === 'console' ? config.shortcode : ''
    const thisMonth = year === now.year && month === now.month
    const iso = due.toISOString().slice(0, 10)
    const list: Recipient[] = []
    for (const property of properties) {
      await billing.ensureCharges({ propertyId: property.id }, now.year, now.month)
      const totals = await billing.tenantTotals({ propertyId: property.id }, now.year, now.month)
      const tenants = await Tenant.findAll({
        where: { is_active: true }, attributes: ['id', 'full_name', 'phone', 'unit_id', 'lease_start', 'lease_end'],
        include: [{ model: Unit, as: 'unit', required: true, where: { property_id: property.id }, attributes: ['id', 'unit_number', 'property_id'] }],
      })
      for (const tenant of tenants) {
        const t = totals.get(tenant.id)
        if (!t || (tenant.lease_end && String(tenant.lease_end) < iso) || String(tenant.lease_start ?? '').slice(0, 7) > iso.slice(0, 7)) continue
        const amount = thisMonth ? Math.min(t.balance, t.chargedMonth) : t.monthly + Math.min(t.balance, 0)
        if (amount <= 0) continue
        const unit = tenant.unit as Unit
        const message = inNameOf(agent, renderReminder(DEFAULT_UPCOMING_TEMPLATE, {
          tenantName: tenant.full_name, unitNumber: unit.unit_number, propertyName: property.name,
          month: `${MONTHS[month - 1]} ${year}`, dueDate: `${day} ${MONTHS[month - 1]}`, paybill,
          account: accountFor(property.pay_code, unit.unit_number), payLink: payLinkFor(tenant.id, property.pay_code, unit.unit_number),
          amountDue: amount, amountPaid: 0, arrears: 0, monthCharge: t.monthly,
        }))
        list.push({ tenant, unit, property, status: 'unpaid', totals: t, message })
      }
    }
    const recent = await this.remindedRecently(list.map(r => r.tenant.id), true)
    const todo = list.filter(r => !recent.has(r.tenant.id))
    result.skipped = list.length - todo.length
    result.remaining = Math.max(todo.length - limit, 0)
    await this.deliverAll(todo.slice(0, limit), ReminderTrigger.AUTO, result)
    logger.info(`Before-due reminders — agent ${agentId}: sent ${result.sent}, failed ${result.failed}, skipped ${result.skipped}, remaining ${result.remaining}`)
    return result
  }

  /** Kept for the daily job: everyone who owes. */
  async sendBulkOverdue(agentId: string, _month?: string, trigger: ReminderTrigger = ReminderTrigger.MANUAL): Promise<ReminderResult> {
    return this.sendGroup(agentId, { group: 'owing', trigger })
  }

  /**
   * Tells tenants their lease ends in 30 days (once per lease end date), so
   * the agency can renew or plan the move-out in good time.
   */
  async leaseEndNotices(budgetMs = 15_000): Promise<number> {
    const started = Date.now()
    const { year, month, day } = nairobiDate()
    const target = new Date(Date.UTC(year, month - 1, day + 30)).toISOString().slice(0, 10)
    const tenants = await Tenant.findAll({
      where: { is_active: true, lease_end: target },
      attributes: ['id', 'full_name', 'phone', 'lease_end'],
      include: [{ model: Unit, as: 'unit', required: true, attributes: ['id', 'unit_number'],
        include: [{ model: Property, as: 'property', required: true, attributes: ['id', 'name', 'agent_id'],
          include: [{ model: Agent, as: 'agent', attributes: ['business_name', 'reminder_name'] }] }] }],
      limit: 500,
    })
    let sent = 0
    for (const t of tenants) {
      if (Date.now() - started > budgetMs) break
      const key = `lease-end-notice:${t.id}:${t.lease_end}`
      if (await redisExists(key)) continue
      const unit = t.unit as Unit
      const property = unit.property as Property
      const agency = (property.agent as Agent | undefined)?.business_name ?? 'your agent'
      const end = new Date(`${t.lease_end}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
      try {
        await this.notif.sendSms(t.phone, inNameOf(property.agent as Agent | undefined, `Dear ${t.full_name.split(' ')[0]}, your lease for ${unit.unit_number}, ${property.name} ends on ${end}. Please contact ${agency} to renew or to arrange your move-out.`))
        await redisSet(key, '1', 40 * 86400)
        sent++
      } catch (err) {
        if (err instanceof SmsAccountError) { logger.error(`Lease-end notices stopped: ${err.reason}`); break }
        await redisSet(key, '1', 40 * 86400)
        logger.warn(`Lease-end notice not sent to tenant ${t.id}: ${(err as Error).message}`)
      }
    }
    if (sent) logger.info(`[Reminders] lease-end notices sent: ${sent}`)
    return sent
  }

  async logs(agentId: string, filters: Record<string, unknown>): Promise<ReminderLog[]> {
    const where: Record<string, unknown> = {}
    if (filters.status) where.status = filters.status
    if (filters.channel) where.channel = filters.channel
    if (filters.tenantId) where.tenant_id = filters.tenantId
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
