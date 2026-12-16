import axios from 'axios'
import { Op, UniqueConstraintError } from 'sequelize'
import { sequelize, DB_SCHEMA } from '@config/db'
import { Payment, Unit, Tenant, Property, Agent, SuspensePayment, StkRequest } from '@models/index'
import { PaymentMethod } from '@models/Payment'
import { StkStatus } from '@models/StkRequest'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import { mpesa } from './MpesaService'
import { billing, monthLabel } from './BillingService'
import { NotificationService } from './NotificationService'
import { normalizeRef } from './payCode'
import { nairobiDate } from '../jobs/time'

/** Platform fee on a payment, floored to whole shillings. */
export function calculatePlatformFee(gross: number, percent: number | string = 0.5): number {
  const pct = Number(percent)
  return Math.floor(gross * (Number.isFinite(pct) ? pct : 0.5) / 100)
}

/** "20260615120000" (EAT) → { year, month } */
function periodOf(transTime?: string | null): { year: number; month: number } {
  if (transTime && /^\d{14}$/.test(transTime)) {
    return { year: Number(transTime.slice(0, 4)), month: Number(transTime.slice(4, 6)) }
  }
  const { year, month } = nairobiDate()
  return { year, month }
}

const kes = (n: number) => `KES ${Math.round(n).toLocaleString('en-KE')}`

export interface MpesaIn {
  source: 'paybill' | 'stk'
  transId: string
  amount: number
  billRef?: string | null
  msisdn?: string | null
  payerName?: string | null
  transTime?: string | null
  unitId?: string
  tenantId?: string | null
  /** The callback as Safaricom sent it, kept to pass on payments that are not ours */
  raw?: Record<string, unknown> | null
}

/**
 * What an account number means:
 *   unit     — an FPESA pay code and one of its units: the payment is recorded
 *   property — an FPESA pay code, but no such unit: held for that agent to assign
 *   foreign  — not an FPESA account at all: on a shared paybill it is another
 *              business's payment, kept apart and passed on to its system
 */
export type AccountMatch =
  | { kind: 'unit'; property: Property; unit: Unit }
  | { kind: 'property'; property: Property; unit: null }
  | { kind: 'foreign'; property: null; unit: null }

export class PaymentEngine {
  private notify = new NotificationService()

  /**
   * Reads an account number: "<pay code><unit>", e.g. KA27A20 for unit A20 of
   * the property whose pay code is KA27. Spaces, dashes and case don't matter
   * ("ka27-a20" works), nor do words like HSE or UNIT before the unit.
   */
  async resolveAccount(ref: string | null | undefined): Promise<AccountMatch> {
    const clean = normalizeRef(ref ?? '')
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(clean)) return { kind: 'foreign', property: null, unit: null }
    const property = await Property.findOne({ where: { pay_code: clean.slice(0, 4) } })
    if (!property) return { kind: 'foreign', property: null, unit: null }
    const wanted = clean.slice(4).replace(/^(UNIT|HSE|HOUSE|RM|ROOM)/, '')
    const units = await Unit.findAll({ where: { property_id: property.id }, attributes: ['id', 'unit_number', 'property_id', 'status'] })
    const unit = units.find(u => normalizeRef(u.unit_number) === wanted)
      ?? units.find(u => normalizeRef(u.unit_number).replace(/^0+/, '') === wanted.replace(/^0+/, ''))
      ?? null
    return unit ? { kind: 'unit', property, unit } : { kind: 'property', property, unit: null }
  }

  /**
   * Safaricom's validation call, made before the tenant's money moves (only
   * when Safaricom has switched validation on for the paybill). A known
   * property with a wrong unit is refused, so the tenant is told at once and
   * can pay again with the right account. Another business's payment on a
   * shared paybill is passed to its system to decide, or accepted.
   */
  async validate(body: Record<string, unknown>): Promise<{ ResultCode: string; ResultDesc: string }> {
    const accept = { ResultCode: '0', ResultDesc: 'Accepted' }
    try {
      const m = await this.resolveAccount(String(body?.BillRefNumber ?? ''))
      if (m.kind === 'unit') return accept
      if (m.kind === 'property') return { ResultCode: 'C2B00012', ResultDesc: 'Rejected' }
      const url = (await mpesa.config()).forwardValidateUrl
      if (!url) return accept
      const { data } = await axios.post(url, body, { timeout: 5000 })
      if (data && typeof data === 'object' && 'ResultCode' in data) {
        const d = data as { ResultCode: unknown; ResultDesc?: unknown }
        return { ResultCode: String(d.ResultCode), ResultDesc: String(d.ResultDesc ?? '') }
      }
      return accept
    } catch (err) {
      logger.warn(`C2B validation fell back to accept: ${(err as Error).message}`)
      return accept
    }
  }

  /**
   * Records a confirmed M-Pesa payment. Idempotent on the M-Pesa receipt:
   * Safaricom retries callbacks, and a retry must never record twice.
   */
  async recordMpesa(input: MpesaIn): Promise<{ payment: Payment | null; suspense: SuspensePayment | null }> {
    const transId = String(input.transId ?? '').trim().toUpperCase()
    const amount = Math.round(Number(input.amount))
    if (!transId || !Number.isFinite(amount) || amount < 1) {
      logger.warn(`M-Pesa payment ignored — bad data: ${JSON.stringify({ transId, amount })}`)
      return { payment: null, suspense: null }
    }
    const existing = await Payment.findOne({ where: { mpesa_receipt: transId } })
    if (existing) return { payment: existing, suspense: null }

    let unit: Unit | null = null
    let property: Property | null = null
    let foreign = false
    if (input.unitId) {
      unit = await Unit.findByPk(input.unitId)
      property = unit ? await Property.findByPk(unit.property_id) : null
    } else {
      const m = await this.resolveAccount(input.billRef)
      unit = m.unit; property = m.property; foreign = m.kind === 'foreign'
    }

    if (foreign) {
      // Not an FPESA account: on a shared paybill this is another business's
      // money. It is never recorded against a unit or paid out to an agent.
      const [row, made] = await SuspensePayment.findOrCreate({
        where: { trans_id: transId },
        defaults: {
          trans_id: transId, amount, bill_ref: input.billRef ?? null, msisdn: input.msisdn ?? null,
          payer_name: input.payerName ?? null, trans_time: input.transTime ?? null,
          agent_id: null, status: 'foreign', raw: input.raw ?? null,
        },
      })
      logger.info(`M-Pesa ${transId} KES ${amount} — account "${input.billRef}" is not an FPESA account; kept apart`)
      if (made) await this.forward(row.id)
      return { payment: null, suspense: row }
    }

    if (!unit || !property) {
      const [suspense] = await SuspensePayment.findOrCreate({
        where: { trans_id: transId },
        defaults: {
          trans_id: transId, amount, bill_ref: input.billRef ?? null, msisdn: input.msisdn ?? null,
          payer_name: input.payerName ?? null, trans_time: input.transTime ?? null,
          agent_id: property?.agent_id ?? null, status: 'open',
        },
      })
      logger.warn(`M-Pesa ${transId} KES ${amount} — account "${input.billRef}" matched no unit; held for assignment`)
      return { payment: null, suspense }
    }

    const tenant = input.tenantId
      ? await Tenant.findByPk(input.tenantId)
      : await Tenant.findOne({ where: { unit_id: unit.id, is_active: true }, order: [['lease_start', 'DESC']] })

    try {
      const payment = await this.create({
        unit, property, tenantId: tenant?.id ?? null, amount,
        method: input.source === 'stk' ? PaymentMethod.MPESA_STK : PaymentMethod.PAYBILL,
        receipt: transId, phone: input.msisdn ?? null, payerName: input.payerName ?? null,
        period: periodOf(input.transTime), viaPlatform: true, recordedBy: null,
      })
      await this.afterRecorded(payment, tenant ?? null, unit, property)
      return { payment, suspense: null }
    } catch (err) {
      if (err instanceof UniqueConstraintError) {
        return { payment: await Payment.findOne({ where: { mpesa_receipt: transId } }), suspense: null }
      }
      throw err
    }
  }

  private async create(a: {
    unit: Unit; property: Property; tenantId: string | null; amount: number; method: PaymentMethod
    receipt: string | null; phone: string | null; payerName: string | null; period: { year: number; month: number }
    viaPlatform: boolean; recordedBy: string | null; notes?: string | null
    clientRef?: string | null; receivedAt?: Date | null
  }): Promise<Payment> {
    const agent = await Agent.findByPk(a.property.agent_id)
    if (!agent) throw new AppError('Agent not found for this property', 500)
    // The platform fee is taken only from money that comes through the
    // platform paybill; cash and bank payments the agent records carry none.
    const fee = a.viaPlatform ? calculatePlatformFee(a.amount, agent.platform_fee_percent) : 0
    const payment = await Payment.create({
      unit_id: a.unit.id,
      tenant_id: a.tenantId,
      property_id: a.property.id,
      agent_id: agent.id,
      gross_amount: a.amount,
      platform_fee: fee,
      agent_amount: a.amount - fee,
      month: a.period.month,
      year: a.period.year,
      payment_method: a.method,
      mpesa_receipt: a.receipt,
      payer_phone: a.phone,
      payer_name: a.payerName,
      notes: a.notes ?? null,
      client_ref: a.clientRef ?? null,
      split_confirmed: a.viaPlatform,
      recorded_by: a.recordedBy,
      confirmed_at: a.receivedAt ?? new Date(),
      // Only money that came through the platform paybill is paid out
      payout_status: a.viaPlatform ? 'pending' : 'none',
    })
    // Offline entries keep the time the money was actually received
    if (a.receivedAt) {
      await sequelize.query(`UPDATE "${DB_SCHEMA}".payments SET created_at = :at WHERE id = :id`, { replacements: { at: a.receivedAt, id: payment.id } })
      await payment.reload()
    }
    logger.info(`Payment recorded — ${a.unit.unit_number} @ ${a.property.name}: KES ${a.amount} (fee ${fee}, agent ${a.amount - fee}) via ${a.method}`)
    return payment
  }

  /** Payout to the agent, then a receipt SMS to the tenant. Never throws. */
  private async afterRecorded(payment: Payment, tenant: Tenant | null, unit: Unit, property: Property): Promise<void> {
    if (payment.payout_status === 'pending') {
      await this.payout(payment.id).catch(err => logger.error(`Payout failed to start for ${payment.id}`, err))
    }
    if (tenant?.phone) {
      try {
        const now = nairobiDate()
        await billing.ensureCharges({ tenantId: tenant.id }, now.year, now.month)
        const t = (await billing.tenantTotals({ tenantId: tenant.id }, now.year, now.month)).get(tenant.id)
        const balance = t?.balance ?? 0
        const tail = balance > 0 ? `Balance due: ${kes(balance)}.`
          : t && t.monthsAhead > 0 && t.paidThrough
            ? `You are paid up to ${monthLabel(t.paidThrough)}${t.towardNext > 0 ? ` and have ${kes(t.towardNext)} towards the next month` : ''}.`
            : balance < 0 ? `Credit: ${kes(-balance)}.` : 'Your account is fully paid.'
        await this.notify.sendSms(tenant.phone,
          `${property.name} ${unit.unit_number}: payment of ${kes(payment.gross_amount)} received` +
          `${payment.mpesa_receipt ? ` (${payment.mpesa_receipt})` : ''}. ${tail} Thank you.`)
      } catch (err) {
        logger.warn(`Receipt SMS not sent for payment ${payment.id}: ${(err as Error).message}`)
      }
    }
  }

  /** Manual entry by the agent (cash, bank deposit, or an M-Pesa receipt that went elsewhere). */
  async recordManual(agentId: string, userId: string, dto: {
    unit_id: string; tenant_id?: string; gross_amount: number; month: number; year: number
    payment_method: PaymentMethod; mpesa_receipt?: string; payer_phone?: string; notes?: string
    client_ref?: string; received_at?: string | Date
  }): Promise<Payment & { duplicate?: boolean }> {
    const clientRef = dto.client_ref?.trim() || null
    // A payment recorded offline may be sent more than once while syncing
    if (clientRef) {
      const seen = await Payment.findOne({ where: { agent_id: agentId, client_ref: clientRef } })
      if (seen) return Object.assign(seen, { duplicate: true })
    }
    let receivedAt: Date | null = null
    if (dto.received_at) {
      receivedAt = new Date(dto.received_at)
      const age = Date.now() - receivedAt.getTime()
      if (Number.isNaN(age) || age < -10 * 60_000) throw new AppError('The payment date is in the future', 400)
      if (age > 60 * 24 * 3600_000) throw new AppError('Payments recorded offline must be synced within 60 days', 400)
    }
    const unit = await Unit.findByPk(dto.unit_id)
    const property = unit ? await Property.findByPk(unit.property_id) : null
    if (!unit || !property || property.agent_id !== agentId) throw new AppError('Unit not found', 404)
    if (![PaymentMethod.CASH, PaymentMethod.BANK, PaymentMethod.PAYBILL, PaymentMethod.MPESA_STK].includes(dto.payment_method)) {
      throw new AppError('Choose cash, bank or M-Pesa', 400)
    }
    const receipt = dto.mpesa_receipt?.trim().toUpperCase() || null
    if (receipt) {
      const dup = await Payment.findOne({ where: { mpesa_receipt: receipt } })
      if (dup) throw new AppError('A payment with this receipt number is already recorded', 409)
    }
    let tenantId = dto.tenant_id ?? null
    if (tenantId) {
      const t = await Tenant.findOne({ where: { id: tenantId, unit_id: unit.id } })
      if (!t) throw new AppError('That tenant is not in this unit', 400)
    } else {
      const current = await Tenant.findOne({ where: { unit_id: unit.id, is_active: true }, order: [['lease_start', 'DESC']] })
      tenantId = current?.id ?? null
    }
    let payment: Payment
    try {
      payment = await this.create({
        unit, property, tenantId, amount: Math.round(dto.gross_amount), method: dto.payment_method,
        receipt, phone: dto.payer_phone ?? null, payerName: null, period: { year: dto.year, month: dto.month },
        viaPlatform: false, recordedBy: userId, notes: dto.notes ?? null, clientRef, receivedAt,
      })
    } catch (err) {
      // Two syncs of the same offline payment at once: the second finds the first
      if (clientRef && err instanceof UniqueConstraintError) {
        const seen = await Payment.findOne({ where: { agent_id: agentId, client_ref: clientRef } })
        if (seen) return Object.assign(seen, { duplicate: true })
      }
      throw err
    }
    const tenant = tenantId ? await Tenant.findByPk(tenantId) : null
    await this.afterRecorded(payment, tenant, unit, property)
    return payment
  }

  /** STK callback from Safaricom. */
  async handleStkCallback(cb: {
    CheckoutRequestID: string; ResultCode: number; ResultDesc: string
    CallbackMetadata?: { Item: Array<{ Name: string; Value?: unknown }> }
  }): Promise<void> {
    const request = await StkRequest.findOne({ where: { checkout_request_id: cb.CheckoutRequestID } })
    if (!request) {
      logger.warn(`STK callback for unknown request ${cb.CheckoutRequestID}`)
      return
    }
    if (request.status === StkStatus.SUCCESS) return
    if (Number(cb.ResultCode) !== 0) {
      await request.update({
        status: Number(cb.ResultCode) === 1032 ? StkStatus.CANCELLED : StkStatus.FAILED,
        result_code: cb.ResultCode, result_desc: cb.ResultDesc,
      })
      return
    }
    const items = cb.CallbackMetadata?.Item ?? []
    const get = (n: string) => items.find(i => i.Name === n)?.Value
    const receipt = String(get('MpesaReceiptNumber') ?? '')
    const amount = Number(get('Amount') ?? request.amount)
    const date = String(get('TransactionDate') ?? '')
    await request.update({ status: StkStatus.SUCCESS, result_code: 0, result_desc: cb.ResultDesc, mpesa_receipt: receipt })
    await this.recordMpesa({
      source: 'stk', transId: receipt, amount, msisdn: String(get('PhoneNumber') ?? request.phone_number),
      transTime: /^\d{14}$/.test(date) ? date : null, unitId: request.unit_id, tenantId: request.tenant_id,
    })
  }

  // ── Payouts ──────────────────────────────────────────────────────────────

  /** Sends the agent's share of one payment to their bank. */
  async payout(paymentId: string): Promise<void> {
    const payment = await Payment.findByPk(paymentId)
    if (!payment || payment.is_voided) return
    if (!['pending', 'failed', 'held'].includes(payment.payout_status)) return
    const agent = await Agent.findByPk(payment.agent_id)
    const hold = async (reason: string) => {
      await payment.update({ payout_status: 'held', payout_error: reason })
    }
    if (!agent?.payout_paybill || !agent.payout_account) return hold('The agent has not added a payout bank account')
    const ready = await mpesa.payoutsReady()
    if (!ready.ready) return hold(ready.reason ?? 'Payouts are not set up')
    if (payment.agent_amount < 1) {
      await payment.update({ payout_status: 'sent', payout_error: null })
      return
    }
    await payment.update({ payout_attempts: payment.payout_attempts + 1, payout_last_attempt_at: new Date() })
    try {
      const res = await mpesa.payToPaybill({
        amount: payment.agent_amount,
        paybill: agent.payout_paybill,
        account: agent.payout_account,
        remarks: `Rent ${payment.mpesa_receipt ?? payment.id.slice(0, 8)}`,
      })
      await payment.update({ payout_status: 'processing', payout_ref: res.conversationId, payout_error: null })
      logger.info(`Payout requested — payment ${payment.id}: KES ${payment.agent_amount} → ${agent.payout_paybill}/${agent.payout_account}`)
    } catch (err) {
      const message = (err as { response?: { data?: { errorMessage?: string } } }).response?.data?.errorMessage ?? (err as Error).message
      await payment.update({ payout_status: 'failed', payout_error: String(message).slice(0, 250) })
      logger.error(`Payout request failed — payment ${payment.id}: ${message}`)
    }
  }

  /** Safaricom's answer to a payout request. */
  async handlePayoutResult(body: { Result?: {
    ResultCode?: number | string; ResultDesc?: string; ConversationID?: string
    OriginatorConversationID?: string; TransactionID?: string
  } }): Promise<void> {
    const r = body?.Result
    if (!r) return
    const payment = await Payment.findOne({
      where: { payout_ref: { [Op.in]: [r.ConversationID, r.OriginatorConversationID].filter(Boolean) as string[] } },
    })
    if (!payment) {
      logger.warn(`Payout result for unknown conversation ${r.ConversationID}`)
      return
    }
    if (Number(r.ResultCode) === 0) {
      await payment.update({ payout_status: 'sent', payout_receipt: r.TransactionID ?? null, payout_error: null })
      logger.info(`Payout confirmed — payment ${payment.id}, receipt ${r.TransactionID}`)
    } else {
      await payment.update({ payout_status: 'failed', payout_error: String(r.ResultDesc ?? 'Rejected').slice(0, 250) })
      logger.error(`Payout rejected — payment ${payment.id}: ${r.ResultDesc}`)
    }
  }

  /** Every 10 minutes: retry failed and held payouts (5 attempts each). */
  async retryPayouts(limit = 40): Promise<{ tried: number }> {
    const due = await Payment.findAll({
      where: {
        is_voided: false,
        [Op.or]: [
          { payout_status: 'pending', created_at: { [Op.lt]: new Date(Date.now() - 2 * 60_000) } },
          { payout_status: 'failed', payout_attempts: { [Op.lt]: 5 } },
          { payout_status: 'held' },
        ],
      },
      order: [['created_at', 'ASC']],
      limit,
      attributes: ['id'],
    })
    for (const p of due) await this.payout(p.id)
    return { tried: due.length }
  }

  // ── Shared paybill: passing on other businesses' payments ───────────────

  /** Sends one payment that is not ours to the other system's confirmation address. */
  async forward(id: string): Promise<void> {
    const row = await SuspensePayment.findByPk(id)
    if (!row || row.status !== 'foreign' || row.forward_status === 'sent') return
    const url = (await mpesa.config()).forwardConfirmUrl
    if (!url) { if (row.forward_status !== 'off') await row.update({ forward_status: 'off' }); return }
    if (!row.raw) { await row.update({ forward_status: 'failed', forward_error: 'The original callback was not kept' }); return }
    try {
      await axios.post(url, row.raw, { timeout: 8000 })
      await row.update({ forward_status: 'sent', forwarded_at: new Date(), forward_attempts: row.forward_attempts + 1, forward_error: null })
    } catch (err) {
      const status = axios.isAxiosError(err) ? err.response?.status : undefined
      await row.update({
        forward_status: 'failed', forward_attempts: row.forward_attempts + 1,
        forward_error: (status ? `HTTP ${status}` : (err as Error).message).slice(0, 250),
      })
    }
  }

  /** With the payouts run: retry passing on, 6 tries each. */
  async retryForwards(limit = 40): Promise<{ tried: number }> {
    if (!(await mpesa.config()).forwardConfirmUrl) return { tried: 0 }
    const due = await SuspensePayment.findAll({
      where: { status: 'foreign', forward_status: { [Op.in]: ['failed', 'off'] }, forward_attempts: { [Op.lt]: 6 } },
      order: [['created_at', 'ASC']], limit, attributes: ['id'],
    })
    for (const r of due) await this.forward(r.id)
    return { tried: due.length }
  }

  // ── Unmatched payments ───────────────────────────────────────────────────

  async listSuspense(agentId: string | null) {
    return SuspensePayment.findAll({
      where: agentId ? { agent_id: agentId, status: 'open' } : { status: 'open' },
      order: [['created_at', 'DESC']],
      limit: 200,
    })
  }

  /** Assigns an unmatched M-Pesa payment to a unit and records it. */
  async assignSuspense(suspenseId: string, unitId: string, actor: { agentId?: string; isAdmin?: boolean }) {
    const s = await SuspensePayment.findByPk(suspenseId)
    // An admin may also assign a payment that looked foreign (e.g. a mistyped pay code)
    if (!s || !(s.status === 'open' || (s.status === 'foreign' && actor.isAdmin))) throw new AppError('Payment not found or already assigned', 404)
    if (!actor.isAdmin && s.agent_id !== actor.agentId) throw new AppError('Payment not found', 404)
    const unit = await Unit.findByPk(unitId)
    const property = unit ? await Property.findByPk(unit.property_id) : null
    if (!unit || !property) throw new AppError('Unit not found', 404)
    if (!actor.isAdmin && property.agent_id !== actor.agentId) throw new AppError('Unit not found', 404)
    const { payment } = await this.recordMpesa({
      source: 'paybill', transId: s.trans_id, amount: s.amount, msisdn: s.msisdn, payerName: s.payer_name,
      transTime: s.trans_time, unitId: unit.id,
    })
    await s.update({ status: 'assigned', payment_id: payment?.id ?? null, agent_id: property.agent_id })
    return payment
  }
}

export const paymentEngine = new PaymentEngine()
