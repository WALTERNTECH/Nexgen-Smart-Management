import { Op, WhereOptions } from 'sequelize'
import { Payment, Unit, Tenant, Property, StkRequest } from '@models/index'
import { PaymentMethod } from '@models/Payment'
import { StkStatus } from '@models/StkRequest'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import { mpesa } from './MpesaService'
import { paymentEngine, calculatePlatformFee } from './PaymentEngine'
import { requireKePhone } from './phone'
import { accountFor } from './payCode'
import { parseMonth } from './BillingService'

export { calculatePlatformFee }

export interface ManualPaymentDto {
  unit_id: string
  tenant_id?: string
  gross_amount: number
  month: number
  year: number
  payment_method: PaymentMethod
  mpesa_receipt?: string
  payer_phone?: string
  notes?: string
  client_ref?: string
  received_at?: string
}

export class PaymentService {
  /** Payments, newest first, with filters and paging. */
  async list(agentId: string, f: Record<string, unknown>) {
    const where: Record<string | symbol, unknown> = { agent_id: agentId }
    if (f.month) {
      const { year, month } = parseMonth(f.month)
      where.month = month
      where.year = year
    }
    if (f.unitId) where.unit_id = f.unitId
    if (f.propertyId) where.property_id = f.propertyId
    if (f.tenantId) where.tenant_id = f.tenantId
    if (f.payment_method) where.payment_method = f.payment_method
    if (f.payout_status) where.payout_status = f.payout_status
    const search = typeof f.search === 'string' ? f.search.trim() : ''
    if (search) {
      where[Op.or] = [
        { mpesa_receipt: { [Op.iLike]: `%${search}%` } },
        { payer_phone: { [Op.iLike]: `%${search}%` } },
        { '$tenant.full_name$': { [Op.iLike]: `%${search}%` } },
        { '$unit.unit_number$': { [Op.iLike]: `%${search}%` } },
      ]
    }
    const pageSize = Math.min(Math.max(Number(f.pageSize) || 50, 1), 200)
    const page = Math.max(Number(f.page) || 1, 1)
    const { rows, count } = await Payment.findAndCountAll({
      where: where as WhereOptions,
      include: [
        { model: Unit, as: 'unit', attributes: ['id', 'unit_number'] },
        { model: Tenant, as: 'tenant', attributes: ['id', 'full_name', 'phone'] },
        { model: Property, as: 'property', attributes: ['id', 'name'] },
      ],
      order: [['created_at', 'DESC']],
      limit: pageSize,
      offset: (page - 1) * pageSize,
      subQuery: false,
    })
    return { rows, meta: { page, pageSize, total: count } }
  }

  async createManual(agentId: string, userId: string, dto: ManualPaymentDto): Promise<Payment> {
    return paymentEngine.recordManual(agentId, userId, dto)
  }

  /**
   * Voids a mistaken entry. Kept in the records (struck through), excluded
   * from every total. M-Pesa payments are real money and cannot be voided.
   */
  async voidPayment(agentId: string, paymentId: string, reason: string): Promise<Payment> {
    const payment = await Payment.findOne({ where: { id: paymentId, agent_id: agentId } })
    if (!payment) throw new AppError('Payment not found', 404)
    if (payment.is_voided) throw new AppError('Payment is already voided', 400)
    if (payment.payout_status !== 'none') {
      throw new AppError('M-Pesa payments received through the paybill cannot be voided', 400)
    }
    if (!reason?.trim()) throw new AppError('Give a reason for voiding this payment', 400)
    await payment.update({ is_voided: true, voided_reason: reason.trim().slice(0, 255), voided_at: new Date() })
    logger.info(`Payment voided — ${paymentId}: ${reason}`)
    return payment
  }

  async summary(agentId: string, monthParam?: string): Promise<object> {
    const { year, month } = parseMonth(monthParam)
    const payments = await Payment.findAll({
      where: { agent_id: agentId, month, year, is_voided: false },
      attributes: ['unit_id', 'gross_amount', 'platform_fee', 'agent_amount', 'payout_status'],
    })
    const units = await Unit.count({
      include: [{ model: Property, as: 'property', where: { agent_id: agentId, is_active: true }, required: true }],
    })
    const paidUnits = new Set(payments.map(p => p.unit_id)).size
    const sum = (k: 'gross_amount' | 'platform_fee' | 'agent_amount', pred: (p: Payment) => boolean = () => true) =>
      payments.filter(pred).reduce((s, p) => s + p[k], 0)
    return {
      period: { month, year },
      payments: { count: payments.length, paid_units: paidUnits },
      units: { total: units, paid: paidUnits, outstanding: Math.max(units - paidUnits, 0) },
      financials: {
        gross_collected: sum('gross_amount'),
        platform_fee: sum('platform_fee'),
        agent_earnings: sum('agent_amount'),
        paid_out: sum('agent_amount', p => p.payout_status === 'sent'),
        payout_pending: sum('agent_amount', p => ['pending', 'processing', 'failed', 'held', 'queued', 'batched'].includes(p.payout_status)),
      },
    }
  }

  /** Sends an M-Pesa prompt to the tenant's phone for a unit. */
  async startStk(input: { agentId: string; unitId: string; tenantId?: string | null; phone: string; amount: number }) {
    const unit = await Unit.findByPk(input.unitId, { include: [{ model: Property, as: 'property' }] })
    const property = unit?.property as Property | undefined
    if (!unit || !property || property.agent_id !== input.agentId) throw new AppError('Unit not found', 404)
    const amount = Math.round(Number(input.amount))
    if (!Number.isFinite(amount) || amount < 1 || amount > 250000) throw new AppError('Amount must be between KES 1 and 250,000', 400)
    const phone = requireKePhone(input.phone, 'M-Pesa number')
    const tenantId = input.tenantId
      ?? (await Tenant.findOne({ where: { unit_id: unit.id, is_active: true }, attributes: ['id'] }))?.id ?? null
    const account = accountFor(property.pay_code, unit.unit_number)
    const res = await mpesa.stkPush({ phone, amount, account, description: 'Rent' })
    await StkRequest.create({
      checkout_request_id: res.checkoutRequestId,
      unit_id: unit.id,
      tenant_id: tenantId,
      agent_id: input.agentId,
      phone_number: res.msisdn,
      amount,
      status: StkStatus.PENDING,
      expires_at: new Date(Date.now() + 120_000),
    })
    return { checkoutRequestId: res.checkoutRequestId, account }
  }

  async stkStatus(agentId: string | null, checkoutRequestId: string): Promise<object> {
    const request = await StkRequest.findOne({ where: { checkout_request_id: checkoutRequestId } })
    if (!request || (agentId && request.agent_id !== agentId)) throw new AppError('Request not found', 404)
    // No callback yet after a while: ask Safaricom directly
    if (request.status === StkStatus.PENDING && Date.now() - new Date(request.created_at).getTime() > 25_000) {
      try {
        const q = await mpesa.stkQuery(checkoutRequestId)
        if (q.resultCode === '1032') await request.update({ status: StkStatus.CANCELLED, result_desc: q.resultDesc })
        else if (q.resultCode !== '0' && q.resultCode !== '' && !/process/i.test(q.resultDesc)) {
          await request.update({ status: StkStatus.FAILED, result_desc: q.resultDesc })
        }
      } catch { /* still processing */ }
    }
    if (request.status === StkStatus.PENDING && request.expires_at && new Date(request.expires_at).getTime() < Date.now() - 60_000) {
      await request.update({ status: StkStatus.EXPIRED })
    }
    return {
      checkoutRequestId,
      status: request.status,
      mpesaReceipt: request.mpesa_receipt ?? null,
      resultDesc: request.result_desc ?? null,
    }
  }
}
