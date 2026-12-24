import crypto from 'crypto'
import { env } from '@config/env'
import { redisIncr } from '@config/redis'
import { Agent, Property, StkRequest, Tenant, Unit, User } from '@models/index'
import { AppError } from '@middleware/errorHandler'
import { billing, parseMonth } from './BillingService'
import { mpesa, publicLinkUrl } from './MpesaService'
import { paymentEngine } from './PaymentEngine'
import { PaymentService } from './PaymentService'
import { accountFor } from './payCode'

/**
 * The link in a rent reminder: the tenant taps it, sees what they owe and gets
 * the M-Pesa prompt on their phone. It is the account number plus a code only
 * this server can make for that tenant, so it stops working when they move out.
 */
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789'

function secretFor(tenantId: string): string {
  const mac = crypto.createHmac('sha256', env.jwt.secret).update(`pay-link:${tenantId}`).digest()
  return Array.from(mac.subarray(0, 8), b => LETTERS[b % LETTERS.length]).join('')
}

export function payLinkFor(tenantId: string, payCode: string | null | undefined, unitNumber: string): string {
  return payCode ? `${publicLinkUrl()}/pay/${accountFor(payCode, unitNumber)}-${secretFor(tenantId)}` : ''
}

const payments = new PaymentService()

export class PayLinkService {
  private async open(code: string) {
    // Some phones take the full stop after the link as part of it
    const m = /^([A-Z0-9]{5,40})-([a-z0-9]{8})[^a-z0-9]*$/i.exec(String(code ?? ''))
    const match = m ? await paymentEngine.resolveAccount(m[1]) : null
    if (m && match?.kind === 'unit' && match.unit && match.property?.is_active) {
      const tenants = await Tenant.findAll({ where: { unit_id: match.unit.id, is_active: true } })
      const given = Buffer.from(m[2].toLowerCase())
      const tenant = tenants.find(t => crypto.timingSafeEqual(Buffer.from(secretFor(t.id)), given))
      const agent = tenant && await Agent.findByPk(match.property.agent_id, { include: [{ model: User, as: 'user', attributes: ['phone', 'is_active'] }] })
      if (tenant && agent) return { tenant, unit: match.unit, property: match.property, agent }
    }
    throw new AppError('This payment link is not valid. Ask your agent for a new one.', 404)
  }

  /** What the page shows: only what the tenant needs to pay. */
  async view(code: string) {
    const { tenant, unit, property, agent } = await this.open(code)
    const { year, month } = parseMonth()
    await billing.ensureCharges({ tenantId: tenant.id }, year, month)
    const totals = (await billing.tenantTotals({ tenantId: tenant.id }, year, month)).get(tenant.id)
    const config = await mpesa.config().catch(() => null)
    return {
      firstName: tenant.full_name.trim().split(/\s+/)[0], phoneEnd: String(tenant.phone).slice(-3),
      unit: unit.unit_number, property: property.name, agency: agent.business_name,
      agencyPhone: (agent.user as { phone?: string | null } | undefined)?.phone ?? '',
      balance: Math.max(totals?.balance ?? 0, 0), credit: Math.max(-(totals?.balance ?? 0), 0),
      arrears: Math.max(totals?.broughtForward ?? 0, 0),
      breakdown: totals?.breakdown ?? {}, year, month,
      account: accountFor(property.pay_code, unit.unit_number),
      paybill: config?.source === 'console' ? config.shortcode : '',
    }
  }

  async prompt(code: string, input: { phone?: unknown; amount?: unknown }) {
    const { tenant, unit, agent } = await this.open(code)
    if (await redisIncr(`pay-link:${tenant.id}`, 600) > 5) throw new AppError('Too many tries. Wait 10 minutes, or pay with the paybill below.', 429)
    const phone = String(input.phone ?? '').trim() || tenant.phone
    const r = await payments.startStk({ agentId: agent.id, unitId: unit.id, tenantId: tenant.id, phone, amount: Number(input.amount) })
    return { id: r.checkoutRequestId }
  }

  /** Only prompts sent for this tenant can be looked up with their link. */
  async status(code: string, id: string) {
    const { tenant, agent } = await this.open(code)
    const mine = await StkRequest.count({ where: { checkout_request_id: String(id), tenant_id: tenant.id } })
    if (!mine) throw new AppError('Request not found', 404)
    const s = await payments.stkStatus(agent.id, String(id)) as { status: string; mpesaReceipt: string | null }
    return { status: s.status, receipt: s.mpesaReceipt }
  }
}
export const payLinks = new PayLinkService()
