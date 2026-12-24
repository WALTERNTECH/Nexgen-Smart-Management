import { Op, QueryTypes } from 'sequelize'
import { sequelize, DB_SCHEMA } from '@config/db'
import { logger } from '@config/logger'
import { AppError } from '@middleware/errorHandler'
import { FeeSweep, Payment } from '@models/index'
import { mpesa } from './MpesaService'
import { readSetting, writeSetting } from './settingsStore'
import { bankByCode, checkPayoutAccount, isMpesaPayout } from './banks'
import { nairobiDate } from '../jobs/time'
import { MAX_PAYOUT, chargeSettings, splitCharge } from './payoutCharges'

/**
 * The platform's 0.5% fees stay in the paybill when each agent is paid out.
 * Once a day (after 8 pm Nairobi time) they are sent in one transfer to the
 * platform owner's bank account, set in the admin console. Each payment's fee
 * is sent once: the transfer is written on the payments before the request.
 */
export interface FeePayoutSettings {
  bank?: string
  paybill?: string
  account?: string
  accountName?: string
  /** Send automatically every evening */
  auto?: boolean
  /** Don't send less than this (each transfer has a Safaricom charge) */
  minAmount?: number
}

const KEY = 'fee_payout'
const SWEEP_HOUR = 20 // Nairobi

export class FeeService {
  async settings(): Promise<Required<Pick<FeePayoutSettings, 'auto' | 'minAmount'>> & FeePayoutSettings> {
    const s = await readSetting<FeePayoutSettings>(KEY)
    return { ...s, auto: s.auto !== false, minAmount: Number(s.minAmount ?? 100) }
  }

  async saveSettings(input: Record<string, unknown>, userId: string) {
    const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string).trim() : '')
    const bank = bankByCode(str('bank'))
    const paybill = bank?.paybill ?? str('paybill')
    if (!/^\d{5,7}$/.test(paybill) && paybill !== 'MPESA') throw new AppError('Choose your bank, or enter its paybill number', 400)
    const account = paybill === 'MPESA' ? checkPayoutAccount(str('account'), paybill) : str('account').replace(/\s/g, '')
    if (paybill !== 'MPESA' && !/^[0-9A-Za-z-]{5,13}$/.test(account)) throw new AppError('Enter the bank account number (M-Pesa allows up to 13 characters)', 400)
    const accountName = str('accountName').slice(0, 120)
    if (accountName.length < 2) throw new AppError('Enter the account name', 400)
    const minAmount = Math.max(10, Math.round(Number(input.minAmount ?? 100)) || 100)
    await writeSetting(KEY, { bank: bank?.code ?? 'other', paybill, account, accountName, auto: input.auto !== false, minAmount }, userId)
    logger.warn(`Platform fee payout account changed by ${userId}`)
    return this.status()
  }

  /** Fees earned and not yet sent, plus the last transfers. */
  async status() {
    const s = await this.settings()
    const [row] = await sequelize.query<{ amount: string; n: string }>(
      `SELECT COALESCE(sum(platform_fee), 0) AS amount, count(*) AS n FROM "${DB_SCHEMA}".payments
       WHERE NOT is_voided AND platform_fee > 0 AND fee_sweep_id IS NULL`,
      { type: QueryTypes.SELECT },
    )
    const sweeps = await FeeSweep.findAll({ order: [['created_at', 'DESC']], limit: 30 })
    return {
      settings: { bank: s.bank ?? '', paybill: s.paybill ?? '', account: s.account ?? '', accountName: s.accountName ?? '', auto: s.auto, minAmount: s.minAmount },
      waiting: { amount: Number(row?.amount ?? 0), payments: Number(row?.n ?? 0) },
      sweeps,
    }
  }

  /** Sends the fees not yet sent. `startedBy` is 'auto' or an admin's id. */
  async sweep(startedBy: string): Promise<FeeSweep | null> {
    const s = await this.settings()
    if (!s.paybill || !s.account) {
      if (startedBy === 'auto') return null
      throw new AppError('Add the bank account your fees go to first', 400)
    }
    const ready = await mpesa.payoutsReady()
    if (!ready.ready) {
      if (startedBy === 'auto') return null
      throw new AppError(ready.reason ?? 'Payouts are not set up', 400)
    }
    const busy = await FeeSweep.findOne({ where: { status: { [Op.in]: ['processing', 'unconfirmed'] } } })
    if (busy) {
      if (startedBy === 'auto') return null
      throw new AppError(busy.status === 'unconfirmed'
        ? 'An earlier fee transfer has no answer from Safaricom. Check it on the statement and mark it first.'
        : 'A fee transfer is already on its way', 409)
    }
    // Claim the fees (ten minutes old or more, so a payment being recorded right now is left for next time)
    const sweep = await sequelize.transaction(async (transaction) => {
      const rows = await Payment.findAll({
        where: { is_voided: false, platform_fee: { [Op.gt]: 0 }, fee_sweep_id: null, created_at: { [Op.lt]: new Date(Date.now() - 10 * 60_000) } },
        attributes: ['id', 'platform_fee'], lock: transaction.LOCK.UPDATE, transaction, limit: 5000,
        order: [['created_at', 'ASC']],
      })
      // One M-Pesa transfer carries at most 250,000: the rest goes in the next one
      let total = 0
      const picked = rows.filter((r) => (total + r.platform_fee <= MAX_PAYOUT ? ((total += r.platform_fee), true) : false))
      rows.splice(0, rows.length, ...picked)
      const amount = total
      if (!rows.length || amount < s.minAmount) return null
      const made = await FeeSweep.create({ amount, payments_count: rows.length, paybill: s.paybill, account: s.account, status: 'processing', started_by: startedBy }, { transaction })
      await Payment.update({ fee_sweep_id: made.id }, { where: { id: { [Op.in]: rows.map(r => r.id) } }, transaction })
      return made
    })
    if (!sweep) {
      if (startedBy === 'auto') return null
      throw new AppError(`Less than KES ${s.minAmount} in fees is waiting — nothing sent`, 400)
    }
    try {
      const remarks = `FPESA fees ${sweep.payments_count} payments`
      const toPhone = isMpesaPayout(sweep.paybill)
      // Safaricom's charge on the transfer comes out of the fees sent
      const { send, charge } = splitCharge((await chargeSettings())[toPhone ? 'mpesa' : 'bank'], sweep.amount)
      if (send < 1) { await this.release(sweep, `Fees of KES ${sweep.amount} do not cover Safaricom's charge of KES ${charge}`); return sweep.reload() }
      const res = toPhone
        ? await mpesa.payToPhone({ amount: send, charge, phone: sweep.account, remarks, key: `fee-${sweep.id}` })
        : await mpesa.payToPaybill({ amount: send, charge, paybill: sweep.paybill, account: sweep.account, remarks, key: `fee-${sweep.id}` })
      await sweep.update({ ref: res.conversationId })
      logger.info(`Fee transfer requested — KES ${send} (+ charge ${charge}) for KES ${sweep.amount} from ${sweep.payments_count} payments`)
    } catch (err) {
      const { requestFailure } = await import('./PaymentEngine')
      const { message, sure } = requestFailure(err)
      if (sure) await this.release(sweep, message)
      else await sweep.update({ status: 'unconfirmed', error: message })
    }
    return sweep.reload()
  }

  /** The transfer did not happen: its fees go back to waiting. */
  private async release(sweep: FeeSweep, error: string) {
    await sequelize.transaction(async (transaction) => {
      await Payment.update({ fee_sweep_id: null }, { where: { fee_sweep_id: sweep.id }, transaction })
      await sweep.update({ status: 'failed', error: error.slice(0, 250) }, { transaction })
    })
  }

  async handleResult(r: { ResultCode?: number | string; ResultDesc?: string; ConversationID?: string; OriginatorConversationID?: string; TransactionID?: string }): Promise<boolean> {
    const ids = [r.ConversationID, r.OriginatorConversationID].filter(Boolean) as string[]
    const sweep = ids.length ? await FeeSweep.findOne({ where: { ref: { [Op.in]: ids } } }) : null
    if (!sweep) return false
    if (sweep.status === 'sent') return true
    if (Number(r.ResultCode) === 0) {
      await sweep.update({ status: 'sent', receipt: r.TransactionID ?? null, error: null })
      logger.info(`Fee transfer confirmed — KES ${sweep.amount}, receipt ${r.TransactionID}`)
    } else {
      const { explainResult } = await import('./PaymentEngine')
      await this.release(sweep, explainResult(r.ResultCode, r.ResultDesc))
    }
    return true
  }

  async handleTimeout(ids: string[]): Promise<void> {
    const sweep = await FeeSweep.findOne({ where: { ref: { [Op.in]: ids } } })
    if (sweep?.status === 'processing') await this.release(sweep, 'Safaricom’s queue timed out — it will be sent again')
  }

  /** Admin, after checking the statement: it went through / it did not. */
  async resolve(id: string, outcome: 'sent' | 'failed', receipt?: string) {
    const sweep = await FeeSweep.findByPk(id)
    if (!sweep) throw new AppError('Transfer not found', 404)
    if (!['unconfirmed', 'processing'].includes(sweep.status)) throw new AppError(`This transfer is ${sweep.status}`, 400)
    await mpesa.settleRemote([sweep.ref], outcome, `fee-${sweep.id}`)
    if (outcome === 'sent') await sweep.update({ status: 'sent', receipt: receipt?.trim().toUpperCase().slice(0, 40) || null, error: null })
    else await this.release(sweep, 'Marked as not sent by an admin')
    return sweep.reload()
  }

  /** Transfers whose answer was lost: FPESA Markets says whether each went. */
  async reconcile(): Promise<void> {
    if ((await mpesa.config()).mode !== 'gateway') return
    const rows = await FeeSweep.findAll({
      where: { [Op.or]: [{ status: 'processing', updated_at: { [Op.lt]: new Date(Date.now() - 10 * 60_000) } }, { status: 'unconfirmed' }] },
      limit: 10,
    })
    for (const sweep of rows) {
      const st = await mpesa.payoutStatus(`fee-${sweep.id}`).catch(() => null)
      if (!st) continue
      if (st.status === 'sent') await sweep.update({ status: 'sent', receipt: st.receipt, error: null })
      // Only a clear "failed" frees the fees; anything else stays for a person to check
      else if (st.status === 'failed') await this.release(sweep, `Not sent (${st.note ?? 'refused'}) — it goes in the next transfer`)
    }
  }

  /** From the payouts run: once a day after 8 pm, flag stuck transfers, then send. */
  async daily(): Promise<{ swept: number }> {
    await this.reconcile().catch((err) => logger.warn(`Fee transfer check with FPESA Markets failed: ${(err as Error).message}`))
    await FeeSweep.update(
      { status: 'unconfirmed', error: 'Safaricom has not answered for 3 hours — check the M-Pesa statement' },
      { where: { status: 'processing', updated_at: { [Op.lt]: new Date(Date.now() - 3 * 3600_000) } } },
    )
    const s = await this.settings()
    if (!s.auto) return { swept: 0 }
    const now = nairobiDate()
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', hour: 'numeric', hourCycle: 'h23' }).format(new Date()))
    if (hour < SWEEP_HOUR) return { swept: 0 }
    const startOfDay = new Date(Date.UTC(now.year, now.month - 1, now.day) - 3 * 3600_000)
    const today = await FeeSweep.findOne({ where: { started_by: 'auto', created_at: { [Op.gte]: startOfDay }, status: { [Op.ne]: 'failed' } } })
    if (today) return { swept: 0 }
    // One that failed is tried again hourly, not on every run
    const failed = await FeeSweep.findOne({ where: { started_by: 'auto', status: 'failed', created_at: { [Op.gte]: new Date(Date.now() - 55 * 60_000) } } })
    if (failed) return { swept: 0 }
    const sweep = await this.sweep('auto').catch((err) => { logger.error('Fee transfer failed to start', err); return null })
    return { swept: sweep ? sweep.amount : 0 }
  }
}

export const fees = new FeeService()
