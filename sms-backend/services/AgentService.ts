import { Agent, User, Payment, Property, Unit } from '@models/index'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import { requireKePhone } from './phone'
import { bankByCode, checkPayoutAccount } from './banks'
import { paymentEngine } from './PaymentEngine'
import { AuthService, appUrl } from './AuthService'
import { email } from './EmailService'
import { NotificationService } from './NotificationService'
import { env } from '@config/env'
import { redisGet, redisSet } from '@config/redis'
import { parseMonth } from './BillingService'
import { guideSections } from './guide'

export interface UpdateAgentDto {
  full_name?: string
  business_name?: string
  phone?: string
  office_location?: string | null
  id_number?: string | null
  kra_pin?: string | null
  payout_bank?: string
  payout_paybill?: string
  payout_account?: string
  payout_account_name?: string
  reminder_schedule?: { day1: number; day2: number; day3: number; before?: number; channels: Array<'whatsapp' | 'sms'> }
  reminder_template_sms?: string
  reminder_template_partial?: string
  agent_fee_percent?: number
  report_auto_send_day?: number
  /** Needed to change the payout bank account or the phone number */
  current_password?: string
}

export class AgentService {

  async getByUserId(userId: string): Promise<object> {
    const user = await User.findByPk(userId, {
      attributes: { exclude: ['password_hash'] },
      include: [{ model: Agent, as: 'agent' }],
    })
    if (!user) throw new AppError('User not found', 404)
    if (!user.agent) throw new AppError('Agent profile not found', 404)

    return user.toJSON()
  }

  async update(agentId: string, dto: UpdateAgentDto): Promise<Agent> {
    const agent = await Agent.findByPk(agentId, { include: [{ model: User, as: 'user' }] })
    if (!agent) throw new AppError('Agent not found', 404)
    const user = agent.user as User

    // Validate fee percent range
    if (dto.agent_fee_percent !== undefined) {
      if (dto.agent_fee_percent < 0 || dto.agent_fee_percent > 30) {
        throw new AppError('Agent fee percent must be between 0 and 30', 400)
      }
    }

    if (dto.report_auto_send_day !== undefined) {
      const d = Number(dto.report_auto_send_day)
      if (!Number.isInteger(d) || d < 1 || d > 28) {
        throw new AppError('Report send day must be between 1 and 28', 400)
      }
    }

    const phone = dto.phone === undefined ? undefined : requireKePhone(dto.phone)
    let payoutChanged = false
    const changes: Record<string, unknown> = {}
    const text = (v: unknown, max: number) => (v === null || v === undefined ? null : String(v).trim().slice(0, max) || null)
    if (dto.business_name !== undefined) {
      const name = String(dto.business_name).trim()
      if (name.length < 2) throw new AppError('Enter your business name', 400)
      changes.business_name = name.slice(0, 100)
    }
    if (dto.office_location !== undefined) changes.office_location = text(dto.office_location, 120)
    if (dto.id_number !== undefined) {
      const id = text(dto.id_number, 10)
      if (id && !/^[0-9]{6,10}$/.test(id)) throw new AppError('ID number must be 6 to 10 digits', 400)
      changes.id_number = id
    }
    if (dto.kra_pin !== undefined) {
      const pin = text(dto.kra_pin, 11)?.toUpperCase() ?? null
      if (pin && !/^[AP][0-9]{9}[A-Z]$/.test(pin)) throw new AppError('KRA PIN looks like A123456789B', 400)
      changes.kra_pin = pin
    }
    if (dto.payout_bank !== undefined || dto.payout_account !== undefined || dto.payout_paybill !== undefined || dto.payout_account_name !== undefined) {
      const bankCode = dto.payout_bank ?? agent.payout_bank
      const bank = bankByCode(bankCode)
      const paybill = bank?.paybill ?? String(dto.payout_paybill ?? agent.payout_paybill ?? '').trim()
      const account = checkPayoutAccount(dto.payout_account ?? agent.payout_account, paybill)
      const accountName = String(dto.payout_account_name ?? agent.payout_account_name ?? '').trim()
      if (!/^[0-9]{5,7}$/.test(paybill) && paybill !== 'MPESA') throw new AppError('Choose your bank, or enter its paybill number', 400)
      if (accountName.length < 2) throw new AppError('Enter the account name', 400)
      const payout = { payout_bank: bank?.code ?? 'other', payout_paybill: paybill, payout_account: account, payout_account_name: accountName.slice(0, 120) }
      payoutChanged = payout.payout_paybill !== agent.payout_paybill || payout.payout_account !== agent.payout_account
      Object.assign(changes, payout)
    }
    // Where the rent goes, and the phone that gets reset codes: the password must confirm these
    const phoneChanged = phone !== undefined && phone !== user.phone
    if (payoutChanged || phoneChanged) await new AuthService().confirmPassword(user.id, dto.current_password)
    if (dto.reminder_schedule !== undefined) {
      const r = dto.reminder_schedule
      const days = [r?.day1, r?.day2, r?.day3].map(Number)
      if (days.some(d => !Number.isInteger(d) || d < 1 || d > 28)) throw new AppError('Reminder days must be between 1 and 28', 400)
      // An older app version does not send it: keep what was chosen
      const before = Number(r?.before ?? (agent.reminder_schedule as { before?: number } | null)?.before ?? 0)
      if (!Number.isInteger(before) || before < 0 || before > 7) throw new AppError('Choose up to 7 days before rent is due', 400)
      changes.reminder_schedule = { day1: days[0], day2: days[1], day3: days[2], before, channels: ['sms'] }
    }
    if (dto.reminder_template_sms !== undefined) changes.reminder_template_sms = text(dto.reminder_template_sms, 480)
    if (dto.reminder_template_partial !== undefined) changes.reminder_template_partial = text(dto.reminder_template_partial, 480)
    if (dto.agent_fee_percent !== undefined) changes.agent_fee_percent = Number(dto.agent_fee_percent)
    if (dto.report_auto_send_day !== undefined) changes.report_auto_send_day = Number(dto.report_auto_send_day)
    await agent.update(changes)
    const userChanges: Record<string, unknown> = {}
    if (phone !== undefined) userChanges.phone = phone
    if (dto.full_name !== undefined) {
      const name = String(dto.full_name).trim()
      if (name.length < 3) throw new AppError('Enter your full name', 400)
      userChanges.full_name = name.slice(0, 120)
    }
    if (Object.keys(userChanges).length) await User.update(userChanges, { where: { id: agent.user_id } })
    logger.info(`Agent updated — id: ${agentId}`)
    if (payoutChanged) {
      logger.warn(`Payout account changed — agent ${agentId}`)
      const bank = bankByCode(String(changes.payout_bank)) ?? null
      const where = `${bank?.name ?? `paybill ${changes.payout_paybill}`} account ending ${String(changes.payout_account).slice(-4)}`
      // Told on the number and address that were on the account before the change
      if (user.phone) {
        await new NotificationService().sendSms(user.phone, `FPESA MarketSync: your rent payout account was changed to ${where}. If you did not do this, call the FPESA MarketSync administrator now.`).catch(() => undefined)
      }
      await email.send({
        to: user.email, subject: `${env.brand.name}: your payout bank account was changed`,
        lines: [`Rent paid through the FPESA paybill will now be sent to ${where} (${changes.payout_account_name}).`, 'If you did not make this change, sign in, change your password, and contact the FPESA MarketSync administrator straight away.'],
      })
    }
    if (changes.payout_account) {
      // Rent that was waiting for a bank account (or for this new one) goes out now
      await paymentEngine.releaseHeld(agentId).catch(err => logger.error('Releasing held payouts failed', err))
    }
    if (phoneChanged && user.phone) {
      await new NotificationService().sendSms(user.phone, `FPESA MarketSync: the phone number on your account was changed to ${phone}. If you did not do this, contact the administrator.`).catch(() => undefined)
    }
    return agent.reload()
  }

  /** The guide from the welcome email, sent again to the agent's own address. */
  async emailGuide(userId: string): Promise<string> {
    const user = await User.findByPk(userId, { attributes: ['id', 'email', 'full_name'] })
    if (!user) throw new AppError('Account not found', 404)
    if (await redisGet(`guide:${userId}`)) throw new AppError('The guide was just sent. Check your inbox and spam folder.', 429)
    const sent = await email.send({
      to: user.email, subject: `Your ${env.brand.name} guide`,
      preheader: 'From your first property to the landlord’s statement.',
      heading: `How to use ${env.brand.name}`,
      lines: ['Follow the steps in order the first time. After that, use it to look things up.'],
      sections: await guideSections(),
      button: { label: 'Open your dashboard', url: appUrl('agent') },
    })
    if (!sent) throw new AppError('The email could not be sent right now. The guide is always here under Help.', 503)
    await redisSet(`guide:${userId}`, '1', 120)
    return user.email
  }

  async stats(agentId: string, month?: string): Promise<object> {
    const { year, month: mon } = parseMonth(month)

    const [properties, payments] = await Promise.all([
      Property.findAll({
        where: { agent_id: agentId, is_active: true },
        include: [{ model: Unit, as: 'units' }],
      }),
      Payment.findAll({
        where: { agent_id: agentId, month: mon, year, is_voided: false },
      }),
    ])

    const totalUnits = properties.reduce(
      (sum, p) => sum + ((p.units as Unit[])?.length ?? 0), 0
    )
    const occupiedUnits = properties.reduce(
      (sum, p) => sum + ((p.units as Unit[])?.filter(u => u.status === 'occupied').length ?? 0), 0
    )
    const grossCollected = payments.reduce((sum: number, p: Payment) => sum + p.gross_amount, 0)
    const agentEarnings = payments.reduce((sum: number, p: Payment) => sum + p.agent_amount, 0)
    const platformFees = payments.reduce((sum: number, p: Payment) => sum + p.platform_fee, 0)

    return {
      period: { month: mon, year },
      portfolio: {
        properties: properties.length,
        total_units: totalUnits,
        occupied_units: occupiedUnits,
        vacant_units: totalUnits - occupiedUnits,
        occupancy_rate: totalUnits > 0
          ? Math.round((occupiedUnits / totalUnits) * 100)
          : 0,
      },
      financials: {
        gross_collected: grossCollected,
        agent_earnings: agentEarnings,
        platform_fees: platformFees,
        payments_count: payments.length,
      },
    }
  }

  async commissionSummary(agentId: string, month?: string): Promise<object> {
    const { year, month: mon } = parseMonth(month)

    const payments = await Payment.findAll({
      where: { agent_id: agentId, month: mon, year, is_voided: false },
      include: [
        { model: Unit, as: 'unit', attributes: ['unit_number'] },
        { model: Property, as: 'property', attributes: ['name'] },
      ],
      order: [['created_at', 'DESC']],
    })

    const totalGross = payments.reduce((sum: number, p: Payment) => sum + p.gross_amount, 0)
    const totalPlatformFee = payments.reduce((sum: number, p: Payment) => sum + p.platform_fee, 0)

    return {
      period: { month: mon, year },
      summary: {
        total_gross: totalGross,
        platform_commission: totalPlatformFee,
        platform_rate: '0.5%',
        payment_count: payments.length,
      },
      breakdown: payments.map(p => ({
        id: p.id,
        unit: (p.unit as Unit)?.unit_number,
        property: (p.property as Property)?.name,
        gross: p.gross_amount,
        platform_fee: p.platform_fee,
        date: p.created_at,
      })),
    }
  }
}
