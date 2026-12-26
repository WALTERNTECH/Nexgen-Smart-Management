import axios from 'axios'
import { createHash } from 'crypto'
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
import { inNameOf } from './smsName'
import { normalizeRef } from './payCode'
import { toMsisdn } from './phone'
import { nairobiDate } from '../jobs/time'
import { fees } from './FeeService'
import { isMpesaPayout } from './banks'
import { MAX_PAYOUT, chargeSettings, reportedCharge, splitCharge } from './payoutCharges'
import { settlements } from './SettlementService'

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
  /** Added from a statement: the other business's system is not sent it again */
  noForward?: boolean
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
    const whole = await this.wholeAccount(ref)
    if (whole.kind === 'unit' || !/[^A-Z0-9-]/i.test(String(ref ?? '').trim())) return whole
    return (await this.accountInside(ref)) ?? whole
  }

  private async wholeAccount(ref: string | null | undefined): Promise<AccountMatch> {
    const clean = normalizeRef(ref ?? '')
    const none: AccountMatch = { kind: 'foreign', property: null, unit: null }
    // The pay code picks the property, so A20 in ten different buildings is
    // never confused: KA27A20 and KB31A20 are different accounts.
    // (the pay code alone, "KA27", is that building with the unit missing)
    if (/^[A-Z]{2}\d{2}[A-Z0-9]*$/.test(clean)) {
      const m = await this.matchIn(clean.slice(0, 4), clean.slice(4))
      if (m) return m
    }
    // Written the other way round, unit first: "A20 KA27". Only when both match.
    if (clean.length > 4 && /^[A-Z0-9]+[A-Z]{2}\d{2}$/.test(clean)) {
      const m = await this.matchIn(clean.slice(-4), clean.slice(0, -4))
      if (m?.kind === 'unit') return m
    }
    return none
  }

  /**
   * Bank apps may add their own words around the account ("KA27A20 JANE W",
   * "RENT/KA27 A20"). Taken only when the words name exactly one unit.
   */
  private async accountInside(ref: string | null | undefined): Promise<AccountMatch | null> {
    const parts = String(ref ?? '').toUpperCase().split(/[^A-Z0-9-]+/).map(normalizeRef).filter(Boolean)
    const words = [...new Set(parts.flatMap((w, i) => [w, w + (parts[i + 1] ?? '')]))].filter(w => /^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(w)).slice(0, 8)
    const hits = new Map<string, AccountMatch>()
    for (const w of words) {
      const m = await this.matchIn(w.slice(0, 4), w.slice(4))
      if (m?.kind === 'unit') hits.set(m.unit.id, m)
    }
    return hits.size === 1 ? [...hits.values()][0] : null
  }

  /** Why an account is not a unit, with what it probably meant. */
  async accountProblem(ref: string): Promise<string> {
    const typed = normalizeRef(ref) || '(blank)'
    const s = await this.suggestAccounts(ref, 5)
    const m = await this.resolveAccount(ref)
    const base = m.kind === 'property' ? `${typed} is not a unit of ${m.property!.name}` : `${typed} is not an FPESA MarketSync account`
    return s.length ? `${base}. Did you mean ${s.map(x => x.account).join(', ')}?` : `${base}. Check the account on the tenant's page.`
  }

  private async matchIn(code: string, rest: string): Promise<AccountMatch | null> {
    const property = await Property.findOne({ where: { pay_code: code } })
    if (!property) return null
    if (!rest) return { kind: 'property', property, unit: null }
    const units = await Unit.findAll({ where: { property_id: property.id }, attributes: ['id', 'unit_number', 'property_id', 'status'] })
    // Exact first ("A20"), then without words like UNIT/HSE ("HSE A20", "Unit 1"), then without leading zeros ("A020")
    const unit = units.find(u => normalizeRef(u.unit_number) === rest)
      ?? units.find(u => unitKey(u.unit_number) === unitKey(rest))
      ?? units.find(u => unitKey(u.unit_number).replace(/^0+/, '') === unitKey(rest).replace(/^0+/, ''))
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
      // FPESA Markets checking an account typed into a recovery form: only a real unit passes
      if (body?.Strict === true) return { ResultCode: 'C2B00012', ResultDesc: await this.accountProblem(String(body?.BillRefNumber ?? '')) }
      const url = (await mpesa.config()).forwardValidateUrl
      // A real pay code with a unit that does not exist: refused, so the tenant
      // re-enters it. On a shared paybill the other system is asked first, in
      // case the account is one of its own that happens to look like ours.
      if (m.kind === 'property' && !url) return { ResultCode: 'C2B00012', ResultDesc: 'Rejected' }
      if (!url) return accept
      const { data } = await axios.post(url, body, { timeout: 5000 }).catch(() => ({ data: null }))
      const theirs = data && typeof data === 'object' && 'ResultCode' in data
        ? { ResultCode: String((data as { ResultCode: unknown }).ResultCode), ResultDesc: String((data as { ResultDesc?: unknown }).ResultDesc ?? '') }
        : null
      if (m.kind === 'property') return theirs?.ResultCode === '0' ? accept : { ResultCode: 'C2B00012', ResultDesc: 'Rejected' }
      return theirs ?? accept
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
    // Whatever Safaricom sends must fit the columns: a payment is never lost to a long name
    const cut = (v: unknown, n: number) => (v === null || v === undefined || v === '' ? null : String(v).trim().slice(0, n) || null)
    input = { ...input, billRef: cut(input.billRef, 60), msisdn: cut(input.msisdn, 80), payerName: cut(input.payerName, 120), transTime: cut(input.transTime, 20) }
    const transId = String(input.transId ?? '').trim().toUpperCase()
    const amount = Math.round(Number(input.amount))
    if (!transId || !Number.isFinite(amount) || amount < 1) {
      logger.warn(`M-Pesa payment ignored — bad data: ${JSON.stringify({ transId, amount })}`)
      return { payment: null, suspense: null }
    }
    const existing = await Payment.findOne({ where: { mpesa_receipt: transId } })
    if (existing && existing.is_voided) {
      // A voided entry must not swallow the real money: free its receipt number
      await existing.update({ mpesa_receipt: `${transId}-V${Date.now().toString(36).slice(-4)}`.slice(0, 20) })
    } else if (existing) {
      // Already a platform payment (Safaricom retries its callbacks)
      if (existing.payout_status !== 'none') return { payment: existing, suspense: null }
      // The agent typed this receipt in by hand before the money was confirmed
      return this.adoptManual(existing, input, transId, amount)
    }

    let unit: Unit | null = null
    let property: Property | null = null
    let foreign = false
    if (input.unitId) {
      unit = await Unit.findByPk(input.unitId)
      property = unit ? await Property.findByPk(unit.property_id) : null
    } else {
      const m = await this.resolveAccount(input.billRef)
      unit = m.unit; property = m.property; foreign = m.kind === 'foreign'
      // Right pay code, wrong or missing unit ("KA27", "KA27 A2O"): if the
      // payer's number belongs to exactly one tenant of that property, it is theirs.
      if (m.kind === 'property' && property && input.msisdn) {
        const tenants = await Tenant.findAll({ where: { is_active: true, unit_id: { [Op.ne]: null } }, include: [{ model: Unit, as: 'unit', attributes: ['id', 'property_id'], where: { property_id: property.id }, required: true }], attributes: ['id', 'phone', 'unit_id'] })
        const mine = tenants.filter(t => sameMsisdn(input.msisdn, t.phone))
        if (mine.length === 1) {
          unit = await Unit.findByPk(mine[0].unit_id!)
          input = { ...input, tenantId: mine[0].id }
          logger.info(`M-Pesa ${transId}: account "${input.billRef}" had no unit; matched by the payer's number to ${unit?.unit_number}`)
        }
      }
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
      if (made && !input.noForward) await this.forward(row.id)
      else if (made) await row.update({ forward_status: 'skipped' })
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

    // The current tenant; for a vacant unit, the last one (often paying off arrears after moving out)
    const tenant = input.tenantId
      ? await Tenant.findByPk(input.tenantId)
      : await Tenant.findOne({ where: { unit_id: unit.id }, order: [['is_active', 'DESC'], ['lease_start', 'DESC']] })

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

  /**
   * The agent recorded an M-Pesa receipt by hand (say the tenant showed the
   * SMS) and Safaricom's confirmation arrives later. The entry becomes a
   * paybill payment: Safaricom's amount, the 0.5% fee, and the payout. It is
   * only taken over when the account points to the same agent, so a receipt
   * typed in by one agent can never claim another agent's tenant's money.
   */
  private async adoptManual(existing: Payment, input: MpesaIn, transId: string, amount: number): Promise<{ payment: Payment | null; suspense: SuspensePayment | null }> {
    let targetAgent: string | null = null
    if (input.unitId) {
      const u = await Unit.findByPk(input.unitId)
      targetAgent = u ? (await Property.findByPk(u.property_id))?.agent_id ?? null : null
    } else {
      targetAgent = (await this.resolveAccount(input.billRef)).property?.agent_id ?? null
    }
    // The account names an agent: it must be the one who typed the receipt.
    // It names none (typed wrongly): the amount must be exactly what they typed.
    const sameAgent = targetAgent ? targetAgent === existing.agent_id : amount === existing.gross_amount
    if (!sameAgent) {
      const [suspense] = await SuspensePayment.findOrCreate({
        where: { trans_id: transId },
        defaults: {
          trans_id: transId, amount, bill_ref: input.billRef ?? null, msisdn: input.msisdn ?? null,
          payer_name: input.payerName ?? null, trans_time: input.transTime ?? null, agent_id: null, status: 'open',
        },
      })
      logger.warn(`M-Pesa ${transId}: receipt was typed in by another agent than the account's; held for the admin`)
      return { payment: null, suspense }
    }
    const agent = await Agent.findByPk(existing.agent_id)
    const fee = calculatePlatformFee(amount, agent?.platform_fee_percent ?? 0.5)
    const note = existing.gross_amount !== amount ? ` Amount corrected from ${kes(existing.gross_amount)} to Safaricom's ${kes(amount)}.` : ''
    await existing.update({
      gross_amount: amount, platform_fee: fee, agent_amount: amount - fee,
      payment_method: existing.payment_method === PaymentMethod.MPESA_STK ? PaymentMethod.MPESA_STK : PaymentMethod.PAYBILL,
      split_confirmed: true, payout_status: 'pending', payer_phone: existing.payer_phone ?? input.msisdn ?? null,
      payer_name: existing.payer_name ?? input.payerName ?? null,
      notes: `${existing.notes ? existing.notes + ' · ' : ''}Confirmed by M-Pesa.${note}`.slice(0, 500),
    })
    logger.info(`M-Pesa ${transId}: hand-entered payment confirmed by Safaricom — now a paybill payment (fee ${fee})`)
    await this.payout(existing.id).catch(err => logger.error(`Payout failed to start for ${existing.id}`, err))
    return { payment: await existing.reload(), suspense: null }
  }

  private async create(a: {
    unit: Unit; property: Property; tenantId: string | null; amount: number; method: PaymentMethod
    receipt: string | null; phone: string | null; payerName: string | null; period: { year: number; month: number }
    viaPlatform: boolean; recordedBy: string | null; notes?: string | null
    clientRef?: string | null; receivedAt?: Date | null
  }): Promise<Payment> {
    const agent = await Agent.findByPk(a.property.agent_id)
    if (!agent) throw new AppError('Agent not found for this property', 500)
    // The platform fee is taken only from money that comes through the platform
    // paybill, whether from M-Pesa or a bank app. Cash, and money sent to the
    // agent's own bank account, carries none.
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
        const agent = await Agent.findByPk(property.agent_id, { attributes: ['business_name', 'reminder_name'] })
        await this.notify.sendSms(tenant.phone, inNameOf(agent,
          `${property.name} ${unit.unit_number}: payment of ${kes(payment.gross_amount)} received` +
          `${payment.mpesa_receipt ? ` (${payment.mpesa_receipt})` : ''}. ${tail} Thank you.`))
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
    const receipt = dto.mpesa_receipt?.trim().toUpperCase().replace(/\s/g, '') || null
    if (receipt) {
      const dup = await Payment.findOne({ where: { mpesa_receipt: receipt, is_voided: false } })
      if (dup) {
        const where = dup.agent_id === agentId ? ` (on ${(await Unit.findByPk(dup.unit_id))?.unit_number ?? 'another unit'})` : ''
        throw new AppError(`This M-Pesa receipt is already recorded${where}`, 409)
      }
      // Money that reached the paybill with a wrong account: this puts it on the right unit
      const held = await SuspensePayment.findOne({ where: { trans_id: receipt } })
      // Unclaimed money with no agent: the amount must match too, so a receipt number alone can't claim it
      if (held?.status === 'open' && (held.agent_id === agentId || (!held.agent_id && Math.round(Number(dto.gross_amount)) === held.amount))) {
        const payment = await this.assignSuspense(held.id, unit.id, { agentId })
        if (!payment) throw new AppError('Could not record this payment — try again', 500)
        return payment
      }
      if (held?.status === 'open') {
        throw new AppError(held.agent_id
          ? 'This M-Pesa payment reached the paybill for another agent\'s property. Ask the FPESA administrator.'
          : `This M-Pesa payment reached the paybill, but for ${kes(held.amount)}, not the amount entered. Check the amount.`, 409)
      }
      if (held?.status === 'assigned') throw new AppError('This M-Pesa payment is already recorded', 409)
      // A voided entry keeps its receipt number: free it for this one
      const voided = await Payment.findOne({ where: { mpesa_receipt: receipt, is_voided: true } })
      if (voided) await voided.update({ mpesa_receipt: `${receipt}-V${Date.now().toString(36).slice(-4)}`.slice(0, 20) })
      if (held?.status === 'foreign') {
        throw new AppError(`This payment reached the FPESA paybill with account "${held.bill_ref ?? ''}", which is not one of yours. Ask the FPESA administrator to assign it to this unit.`, 409)
      }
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
    // An M-Pesa receipt typed in from the tenant's SMS: through FPESA Markets it
    // is confirmed with Safaricom, then becomes a paybill payment and is paid out.
    // A bank app paying the paybill gives an M-Pesa receipt too; a bank's own
    // reference is refused by Safaricom and the entry stays as it was recorded.
    const mpesaLike = !!receipt && /^(?=.*\d)[A-Z][A-Z0-9]{9}$/.test(receipt)
    if (receipt && (dto.payment_method === PaymentMethod.PAYBILL || dto.payment_method === PaymentMethod.MPESA_STK || (dto.payment_method === PaymentMethod.BANK && mpesaLike)) && (await mpesa.config()).mode === 'gateway') {
      const account = `${property.pay_code ?? ''}${unit.unit_number}`.toUpperCase().replace(/[^A-Z0-9]/g, '')
      await mpesa.claimReceipt({ receipt, account, amount: payment.gross_amount, msisdn: dto.payer_phone ?? '' })
        .catch(err => logger.warn(`Receipt ${receipt} could not be checked with FPESA Markets: ${(err as Error).message}`))
    }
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

  /**
   * Sends the agent's share of one payment to their bank. Safe to call from
   * several places at once: the payment is claimed in the database first, so
   * one payment is never sent twice.
   */
  async payout(paymentId: string): Promise<void> {
    const payment = await Payment.findByPk(paymentId)
    if (!payment || payment.is_voided) return
    if (!['pending', 'failed', 'held'].includes(payment.payout_status)) return
    const agent = await Agent.findByPk(payment.agent_id)
    const hold = async (reason: string) => {
      await payment.update({ payout_status: 'held', payout_error: reason })
    }
    if (!agent?.payout_paybill || !agent.payout_account) return hold('The agent has not added a payout bank account')
    const problem = isMpesaPayout(agent.payout_paybill) ? null : payoutAccountProblem(agent.payout_account)
    if (problem) return hold(problem)
    const ready = await mpesa.payoutsReady()
    if (!ready.ready) return hold(ready.reason ?? 'Payouts are not set up')
    const toPhone = isMpesaPayout(agent.payout_paybill)
    // An M-Pesa number is paid as each rent payment arrives. Banks cost far more per transfer, so for them:
    // Daily settlements: the share waits for the agent's one transfer of the day
    // (one Safaricom charge instead of one per payment). A payout already part-sent finishes on its own.
    if (!toPhone && !(payment.payout_done > 0) && (await settlements.schedule()).mode === 'daily') {
      await Payment.update(
        { payout_status: 'queued', payout_error: null },
        { where: { id: payment.id, is_voided: false, payout_status: { [Op.in]: ['pending', 'failed', 'held'] } } },
      )
      return
    }
    // What is left of the agent's share; sent in parts of at most 250,000
    const remaining = payment.agent_amount - (payment.payout_done ?? 0)
    if (remaining < 1) {
      await payment.update({ payout_status: 'sent', payout_error: null })
      return
    }
    const part = Math.min(remaining, MAX_PAYOUT)
    // Safaricom's charge comes out of the same Utility account: it is deducted from what is sent
    const { send, charge } = splitCharge((await chargeSettings())[toPhone ? 'mpesa' : 'bank'], part)
    if (send < 1) {
      await payment.update({
        payout_status: 'sent', payout_done: (payment.payout_done ?? 0) + part, payout_charge: (payment.payout_charge ?? 0) + part,
        payout_error: `Nothing sent: KES ${part} does not cover Safaricom's charge of KES ${charge}`,
      })
      return
    }
    const via = (await mpesa.config()).mode === 'gateway' ? 'gateway' : 'daraja'
    const [claimed] = await Payment.update(
      {
        payout_status: 'processing', payout_attempts: sequelize.literal('payout_attempts + 1'), payout_last_attempt_at: new Date(), payout_error: null, payout_ref: null,
        payout_part: part, payout_part_charge: charge, payout_via: via,
      },
      { where: { id: payment.id, is_voided: false, payout_status: { [Op.in]: ['pending', 'failed', 'held'] } } },
    )
    if (!claimed) return // another run took it
    try {
      const common = {
        amount: send,
        charge,
        remarks: `Rent ${payment.mpesa_receipt ?? payment.id.slice(0, 8)}`,
        // One key per attempt: a lost answer retried with the same key is never paid twice
        key: `pay-${payment.id}-${payment.payout_attempts + 1}`,
      }
      // To the agent's M-Pesa number (B2C), or to their bank's paybill (B2B)
      const res = toPhone
        ? await mpesa.payToPhone({ ...common, phone: agent.payout_account })
        : await mpesa.payToPaybill({ ...common, paybill: agent.payout_paybill, account: agent.payout_account })
      await payment.update({ payout_ref: res.conversationId })
      logger.info(`Payout requested — payment ${payment.id}: KES ${send} (+ charge ${charge}${part < remaining ? `, part of ${remaining}` : ''}) → ${agent.payout_paybill}/${agent.payout_account}`)
    } catch (err) {
      const { message, sure } = requestFailure(err)
      // No clear "no" from Safaricom (timeout, server error): it may have gone
      // through, so it is never sent again on its own — an admin checks first.
      await payment.update({ payout_status: sure ? 'failed' : 'unconfirmed', payout_error: message })
      logger.error(`Payout request ${sure ? 'failed' : 'unclear'} — payment ${payment.id}: ${message}`)
    }
  }

  /** The agent saved a bank account: send everything that was waiting for one. */
  async releaseHeld(agentId: string): Promise<{ tried: number }> {
    // Changed to an M-Pesa number: shares waiting for the bank's daily transfer go now
    const agent = await Agent.findByPk(agentId, { attributes: ['id', 'payout_paybill'] })
    if (agent?.payout_paybill && isMpesaPayout(agent.payout_paybill)) {
      await Payment.update({ payout_status: 'pending' }, { where: { agent_id: agentId, payout_status: 'queued', is_voided: false, payout_batch_id: null } })
    }
    const rows = await Payment.findAll({
      // failed too: a new account (say, M-Pesa after the bank route was refused) is tried at once
      where: { agent_id: agentId, is_voided: false, payout_status: { [Op.in]: ['held', 'pending', 'failed'] } },
      order: [['created_at', 'ASC']], limit: 40, attributes: ['id'],
    })
    for (const p of rows) await this.payout(p.id)
    await settlements.retryAgent(agentId)
    return { tried: rows.length }
  }

  /** Admin: a payout that was checked on the M-Pesa statement and did go through. */
  async markPayoutSent(paymentId: string, receipt: string | null): Promise<Payment> {
    const p = await Payment.findByPk(paymentId)
    if (!p) throw new AppError('Payment not found', 404)
    if (!['unconfirmed', 'processing', 'failed'].includes(p.payout_status)) throw new AppError(`This payout is ${p.payout_status}`, 400)
    // Settled first: finishing a part may start the next one (a new key)
    await mpesa.settleRemote([p.payout_ref], 'sent', `pay-${p.id}-${p.payout_attempts}`)
    await this.finishPart(p, receipt?.trim().toUpperCase().slice(0, 40) || null, null)
    return p.reload()
  }

  /** Admin: checked the statement, the payout did not go through — send it again. */
  async resendPayout(paymentId: string): Promise<Payment> {
    const p = await Payment.findByPk(paymentId)
    if (!p) throw new AppError('Payment not found', 404)
    if (!['unconfirmed', 'failed', 'held', 'pending'].includes(p.payout_status)) throw new AppError(`This payout is ${p.payout_status}`, 400)
    if (p.payout_status === 'unconfirmed') {
      // Checked on the statement and not there: the old request is closed before a new one
      await mpesa.settleRemote([p.payout_ref], 'failed', `pay-${p.id}-${p.payout_attempts}`)
      await p.update({ payout_status: 'failed' })
    }
    await this.payout(p.id)
    return p.reload()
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
      if (await settlements.handleResult(r)) return
      if (await fees.handleResult(r)) return
      logger.warn(`Payout result for unknown conversation ${r.ConversationID}`)
      return
    }
    if (payment.payout_status === 'sent') return // Safaricom repeats results
    if (Number(r.ResultCode) === 0) {
      await this.finishPart(payment, r.TransactionID ?? null, reportedCharge(r as never))
      logger.info(`Payout confirmed — payment ${payment.id}, receipt ${r.TransactionID}`)
    } else {
      await payment.update({ payout_status: 'failed', payout_error: Number(r.ResultCode) === 1 ? shortOfMoney(payment) : explainResult(r.ResultCode, r.ResultDesc) })
      logger.error(`Payout rejected — payment ${payment.id}: ${r.ResultCode} ${r.ResultDesc}`)
    }
  }

  /**
   * A part went through: counted, and the next part (if any) goes at once.
   * `reported` is the charge Safaricom says it took, kept in the log when it
   * differs from the tariff entered (so the table can be corrected).
   */
  private async finishPart(payment: Payment, receipt: string | null, reported: number | null): Promise<void> {
    const part = payment.payout_part ?? payment.agent_amount - (payment.payout_done ?? 0)
    const charge = payment.payout_part_charge ?? 0
    const done = Math.min(payment.agent_amount, (payment.payout_done ?? 0) + part)
    const more = done < payment.agent_amount
    const receipts = [payment.payout_receipt, receipt].filter(Boolean).join(',').slice(0, 40) || null
    await payment.update({
      payout_status: more ? 'pending' : 'sent', payout_done: done, payout_charge: (payment.payout_charge ?? 0) + charge,
      payout_receipt: receipts, payout_error: null, payout_part: null, payout_part_charge: null,
      // A repeated result for this part must not match the next part
      ...(more ? { payout_ref: null } : {}),
    })
    if (reported !== null && reported !== charge) {
      logger.warn(`Payout charge — payment ${payment.id}: Safaricom charged KES ${reported}, the tariff entered says KES ${charge}`)
    }
    if (more) await this.payout(payment.id)
  }

  /**
   * Requests whose answer was lost (the function was cut off, a result never
   * came): FPESA Markets says what really happened, by the request's key.
   * Not sent → retried as usual. Sent → counted. Still unclear → left for a person.
   */
  async reconcilePayouts(limit = 20): Promise<{ checked: number; fixed: number }> {
    if ((await mpesa.config()).mode !== 'gateway') return { checked: 0, fixed: 0 }
    const rows = await Payment.findAll({
      where: {
        is_voided: false,
        [Op.or]: [
          { payout_status: 'processing', payout_last_attempt_at: { [Op.lt]: new Date(Date.now() - 10 * 60_000) } },
          { payout_status: 'unconfirmed' },
        ],
      },
      order: [['payout_last_attempt_at', 'ASC']], limit,
    })
    let fixed = 0
    for (const p of rows) {
      const st = await mpesa.payoutStatus(`pay-${p.id}-${p.payout_attempts}`).catch(() => null)
      if (!st) continue
      // "missing" only counts for a request that went to FPESA Markets: one sent straight
      // to Safaricom is unknown there, and that says nothing about whether it was paid
      if (st.status === 'failed' || (st.status === 'missing' && p.payout_via === 'gateway')) {
        await p.update({
          payout_status: 'failed',
          payout_error: (st.status === 'missing'
            ? 'The request never reached FPESA Markets, so nothing was sent — it will be sent again'
            : `Not sent (${st.note ?? 'refused'}) — it will be sent again`).slice(0, 250),
        })
        fixed++
      } else if (st.status === 'sent') {
        await this.finishPart(p, st.receipt, null)
        fixed++
      } else if (st.status === 'pending' && p.payout_status === 'processing' && !p.payout_ref && st.conversationId) {
        // Safaricom took it; its result will find the payout by this id
        await p.update({ payout_ref: st.conversationId })
      }
    }
    return { checked: rows.length, fixed }
  }

  /** The request waited too long in Safaricom's queue and was dropped: it is retried later. */
  async handlePayoutTimeout(body: { Result?: { ConversationID?: string; OriginatorConversationID?: string } }): Promise<void> {
    const ids = [body?.Result?.ConversationID, body?.Result?.OriginatorConversationID].filter(Boolean) as string[]
    if (!ids.length) return
    const payment = await Payment.findOne({ where: { payout_ref: { [Op.in]: ids } } })
    if (payment && payment.payout_status === 'processing') {
      await payment.update({ payout_status: 'failed', payout_error: 'Safaricom’s queue timed out before sending — it will be sent again' })
      return
    }
    if (await settlements.handleTimeout(ids)) return
    await fees.handleTimeout(ids)
  }

  /**
   * Every 10 minutes: send payouts that are waiting, retry failed ones with a
   * growing pause (10 min, 20, 40 … up to 6 hours; 10 tries), and flag any
   * that Safaricom never answered so an admin checks them.
   */
  async retryPayouts(limit = 40): Promise<{ tried: number; unconfirmed: number }> {
    // Lost answers first: a payout FPESA Markets never sent is retried, not flagged
    await this.reconcilePayouts().catch(err => logger.warn(`Payout check with FPESA Markets failed: ${(err as Error).message}`))
    const [unconfirmed] = await Payment.update(
      { payout_status: 'unconfirmed', payout_error: 'Safaricom has not answered for 3 hours — check the M-Pesa statement, then mark it paid or send it again' },
      { where: { is_voided: false, payout_status: 'processing', payout_last_attempt_at: { [Op.lt]: new Date(Date.now() - 3 * 3600_000) } } },
    )
    const due = await Payment.findAll({
      where: {
        is_voided: false,
        [Op.or]: [
          { payout_status: 'pending', created_at: { [Op.lt]: new Date(Date.now() - 2 * 60_000) } },
          { payout_status: 'failed', payout_attempts: { [Op.lt]: 10 } },
          // Waiting on Safaricom, not on us: no limit, so these go by themselves once it is fixed there
          { payout_status: 'failed', [Op.or]: waitingOnSafaricom('payout_error') },
          { payout_status: 'held' },
        ],
      },
      order: [['created_at', 'ASC']],
      limit: limit * 3,
      attributes: ['id', 'payout_status', 'payout_attempts', 'payout_last_attempt_at', 'payout_error'],
    })
    const now = Date.now()
    const ready = due.filter(p => {
      if (p.payout_status !== 'failed' || !p.payout_last_attempt_at) return true
      const wait = retryPause(p.payout_attempts, p.payout_error)
      return now - new Date(p.payout_last_attempt_at).getTime() >= wait - 30_000
    }).slice(0, limit)
    for (const p of ready) await this.payout(p.id)
    return { tried: ready.length, unconfirmed }
  }

  // ── Shared paybill: passing on other businesses' payments ───────────────

  /** Keeps a payment that could not be recorded, so an admin can assign it (Unmatched). */
  async park(b: Record<string, unknown>): Promise<void> {
    const transId = String(b.TransID ?? '').trim().toUpperCase().slice(0, 30)
    const amount = Math.round(Number(b.TransAmount))
    if (!transId || !(amount >= 1)) return
    if (await Payment.findOne({ where: { mpesa_receipt: transId }, attributes: ['id'] })) return
    await SuspensePayment.findOrCreate({
      where: { trans_id: transId },
      defaults: {
        trans_id: transId, amount, bill_ref: String(b.BillRefNumber ?? '').slice(0, 60) || null,
        msisdn: String(b.MSISDN ?? '').slice(0, 80) || null, payer_name: String(b.FirstName ?? '').slice(0, 120) || null,
        trans_time: String(b.TransTime ?? '').slice(0, 20) || null, agent_id: null, status: 'open', raw: b,
      },
    })
  }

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
    const rows = await SuspensePayment.findAll({
      where: agentId ? { agent_id: agentId, status: 'open' } : { status: 'open' },
      order: [['created_at', 'DESC']],
      limit: 200,
    })
    // What the account most likely meant, so the right unit is one tap away
    return Promise.all(rows.map(async (r) => ({ ...r.toJSON(), suggestions: await this.suggestAccounts(r.bill_ref) })))
  }

  /**
   * Accounts a mistyped one probably meant: "KA441B" → KA441B1, KA441B2 …
   * (same pay code; units that start with, or are one character off, what
   * was typed). Empty when the pay code itself is unknown.
   */
  async suggestAccounts(ref: string | null | undefined, max = 6): Promise<Array<{ account: string; unit: string; property: string }>> {
    const clean = normalizeRef(ref ?? '')
    if (!/^[A-Z]{2}\d{2}/.test(clean)) return []
    const property = await Property.findOne({ where: { pay_code: clean.slice(0, 4) } })
    if (!property) return []
    const typed = unitKey(clean.slice(4))
    const units = await Unit.findAll({ where: { property_id: property.id }, attributes: ['unit_number'], limit: 2000 })
    const close = (a: string, b: string) => {
      if (Math.abs(a.length - b.length) > 1) return false
      let i = 0, j = 0, edits = 0
      while (i < a.length && j < b.length) {
        if (a[i] === b[j]) { i++; j++; continue }
        if (++edits > 1) return false
        if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++ }
      }
      return edits + (a.length - i) + (b.length - j) <= 1
    }
    const scored = units.map(u => ({ u, k: unitKey(u.unit_number) }))
      .filter(({ k }) => typed && (k.startsWith(typed) || close(k, typed)))
      .sort((a, b) => a.k.length - b.k.length || a.k.localeCompare(b.k))
      .slice(0, max)
    return scored.map(({ u }) => ({ account: `${property.pay_code}${normalizeRef(u.unit_number)}`, unit: u.unit_number, property: property.name }))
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

/** A unit number for matching: letters and digits only, without UNIT/HSE/HOUSE/ROOM/NO in front. */
export function unitKey(v: string): string {
  const n = normalizeRef(v)
  const stripped = n.replace(/^(UNIT|HSE|HOUSE|RM|ROOM|NO)/, '')
  return stripped || n
}

/**
 * Does the payer number Safaricom sent belong to this phone? Safaricom sends
 * it plain (254712345678), masked (2547****5678) or SHA-256 hashed.
 */
export function sameMsisdn(payer: string | null | undefined, phone: string | null | undefined): boolean {
  const p = String(payer ?? '').trim()
  const mine = phone ? toMsisdn(phone) : ''
  if (!p || !/^254\d{9}$/.test(mine)) return false
  if (/^[0-9a-f]{64}$/i.test(p)) return createHash('sha256').update(mine).digest('hex') === p.toLowerCase()
  if (p.includes('*')) {
    const [head, tail] = [p.match(/^\d+/)?.[0] ?? '', p.match(/\d+$/)?.[0] ?? '']
    const d = p.replace(/^\+/, '')
    if (head.length + tail.length < 6 || d.length !== 12) return false
    return mine.startsWith(head.replace(/^0/, '254')) && mine.endsWith(tail)
  }
  return toMsisdn(p) === mine
}

/** Why a bank account can't be paid by M-Pesa, if it can't. */
export function payoutAccountProblem(account: string | null | undefined): string | null {
  const a = String(account ?? '').trim()
  if (!a) return 'The agent has not added a payout bank account'
  // Safaricom's business payment carries the account in a field of 13 characters
  if (a.length > 13) return `M-Pesa can send to bank account numbers of up to 13 characters; ${a.length} were entered. The agent should use another bank account for payouts.`
  return null
}

/** Reads a failed Safaricom request: is it a clear refusal (safe to retry)? */
export function requestFailure(err: unknown): { message: string; sure: boolean } {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status
    // Safaricom's own fields, or the FPESA Markets gateway's { message }
    const data = err.response?.data as { errorMessage?: string; ResponseDescription?: string; message?: string } | undefined
    const message = String(data?.errorMessage ?? data?.ResponseDescription ?? data?.message ?? err.message).slice(0, 250)
    // 4xx with a reason: Safaricom refused it. No answer or 5xx: unknown.
    return { message, sure: !!status && status >= 400 && status < 500 }
  }
  // Thrown by us after Safaricom answered with a non-zero ResponseCode: refused
  return { message: String((err as Error)?.message ?? err).slice(0, 250), sure: true }
}

const RESULT_TEXT: Record<string, string> = {
  // Bank payouts (B2B) come out of the Working account; rent lands in Utility
  '1': 'The paybill could not cover this payout plus Safaricom\'s charge on top of it — it will be retried. Enter the charges under Money → Safaricom charges',
  '2001': 'The initiator name or security credential was refused — check them on the M-Pesa page',
  '2006': 'The bank paybill could not receive the payment (status of the receiving paybill)',
  '2028': 'The paybill is not allowed to make this kind of payment — ask Safaricom to enable B2B (BusinessPayBill)',
  '2040': 'The receiving paybill is not registered for this payment',
  '17': 'Safaricom limits were hit — it will be retried',
  '26': 'Safaricom was busy — it will be retried',
}
/**
 * Safaricom's "the balance is insufficient": the payout plus its charge is
 * more than the paybill holds. Said with this payout's own figures.
 */
export function shortOfMoney(p: { payout_part: number | null; payout_part_charge: number | null; agent_amount: number; payout_done?: number }): string {
  const part = p.payout_part ?? p.agent_amount - (p.payout_done ?? 0)
  const charge = p.payout_part_charge ?? 0
  const sent = part - charge
  const text = charge > 0
    ? `Safaricom needed KES ${sent} plus its charge of KES ${charge}, and the paybill held less than that. It will be retried; if it keeps failing, the charge entered may be lower than Safaricom's.`
    : `Safaricom needed KES ${sent} plus its own charge on top, but the paybill held only the rent. Enter the charges under Money → Safaricom charges so the charge comes out of the payout. Retried automatically.`
  return text.slice(0, 250)
}

/** How the two messages about something only Safaricom can fix begin (money in the wrong account, a role not given yet). */
const SAFARICOM_FIRST = ['Safaricom needed KES', 'Safaricom does not let this paybill']

/** SQL conditions for payouts that failed for one of those reasons. */
export const waitingOnSafaricom = (column: string): Array<Record<string, object>> => SAFARICOM_FIRST.map((s) => ({ [column]: { [Op.like]: `${s}%` } }))

/** Pause before the next try: 10 minutes, 20, 40… up to 6 hours, or at most 30 minutes while waiting on Safaricom. */
export function retryPause(attempts: number, error: string | null | undefined): number {
  const waiting = SAFARICOM_FIRST.some((s) => String(error ?? '').startsWith(s))
  return Math.min(10 * 60_000 * 2 ** Math.min(20, Math.max(0, attempts - 1)), waiting ? 30 * 60_000 : 6 * 3600_000)
}

export function explainResult(code: unknown, desc: unknown): string {
  // "The initiator is not allowed to initiate this request": the API user may not make this kind of payment
  if (/initiator is not allowed/i.test(String(desc ?? ''))) {
    // Kept under 250 characters: it is stored in payout_error
    return 'Safaricom does not let this paybill pay bank paybills (B2B). Give the M-Pesa API user the Business Pay Bill role in the org portal, or set the payout to an M-Pesa number.'.slice(0, 250)
  }
  const known = RESULT_TEXT[String(code ?? '')]
  return `${known ? known + '. ' : ''}Safaricom: ${String(desc ?? 'Rejected')}`.slice(0, 250)
}

export const paymentEngine = new PaymentEngine()
