import { Op, QueryTypes } from 'sequelize'
import { sequelize, DB_SCHEMA } from '@config/db'
import { logger } from '@config/logger'
import { AppError } from '@middleware/errorHandler'
import { Agent, Payment, PayoutBatch } from '@models/index'
import { mpesa } from './MpesaService'
import { readSetting, writeSetting } from './settingsStore'
import { isMpesaPayout } from './banks'
import { MAX_PAYOUT, chargeSettings, splitCharge } from './payoutCharges'

/**
 * Daily settlements. Instead of one transfer per rent payment (one Safaricom
 * charge each), every agent's shares wait until the settlement hour and go
 * in one transfer: one charge, taken from the agent's total. The platform's
 * 0.5% is never touched by it.
 *
 * Payment statuses: queued (waiting for the settlement) → batched (in one
 * being sent) → sent. The batch itself: ready → processing → sent, or
 * failed (retried, growing pause) / unconfirmed (lost answer, checked with
 * FPESA Markets, else a person) / held (agent has no payout account).
 */
export interface Schedule { mode: 'instant' | 'daily'; hour: number }

const KEY = 'payout_schedule'
const STATE = 'payout_schedule_state'
const DEFAULT: Schedule = { mode: 'daily', hour: 18 }

function nairobiNow(): { date: string; hour: number } {
  const d = new Date(Date.now() + 3 * 3600_000)
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours() }
}

export class SettlementService {
  async schedule(): Promise<Schedule> {
    const s = await readSetting<Schedule>(KEY)
    const hour = Number.isInteger(s.hour) && (s.hour as number) >= 0 && (s.hour as number) <= 23 ? (s.hour as number) : DEFAULT.hour
    return { mode: s.mode === 'instant' ? 'instant' : s.mode === 'daily' ? 'daily' : DEFAULT.mode, hour }
  }

  async saveSchedule(input: Record<string, unknown>, userId: string): Promise<Schedule> {
    const mode = input.mode === 'instant' ? 'instant' : input.mode === 'daily' ? 'daily' : null
    const hour = Math.round(Number(input.hour))
    if (!mode) throw new AppError('Choose instant or daily', 400)
    if (!(hour >= 0 && hour <= 23)) throw new AppError('The settlement hour must be 0 to 23 (Nairobi time)', 400)
    await writeSetting(KEY, { mode, hour }, userId)
    logger.warn(`Payout schedule set to ${mode}${mode === 'daily' ? ` at ${hour}:00` : ''} by ${userId}`)
    // Switching to instant: what was waiting for the settlement goes now
    if (mode === 'instant') {
      await Payment.update({ payout_status: 'pending' }, { where: { payout_status: 'queued', is_voided: false } })
    }
    return { mode, hour }
  }

  /** For the admin page: the schedule, what is waiting, the last settlements. */
  async overview() {
    const schedule = await this.schedule()
    const [waiting] = await sequelize.query<{ amount: string; n: string; agents: string }>(
      `SELECT COALESCE(sum(agent_amount), 0) AS amount, count(*) AS n, count(DISTINCT agent_id) AS agents
       FROM "${DB_SCHEMA}".payments WHERE payout_status = 'queued' AND NOT is_voided`,
      { type: QueryTypes.SELECT },
    )
    const batches = await PayoutBatch.findAll({ order: [['created_at', 'DESC']], limit: 40 })
    const agents = await Agent.findAll({ where: { id: { [Op.in]: [...new Set(batches.map((b) => b.agent_id))] } }, attributes: ['id', 'business_name'] })
    const name = new Map(agents.map((a) => [a.id, a.business_name]))
    const state = await readSetting<{ date?: string }>(STATE)
    return {
      schedule,
      lastRun: state.date ?? null,
      waiting: { amount: Number(waiting?.amount ?? 0), payments: Number(waiting?.n ?? 0), agents: Number(waiting?.agents ?? 0) },
      batches: batches.map((b) => ({ ...b.toJSON(), agent_name: name.get(b.agent_id) ?? null })),
    }
  }

  /**
   * From the payouts run (every 10 minutes): lost answers checked, failed
   * settlements retried, and once a day after the hour, the new ones made.
   * `force` (admin "send now") makes them at once.
   */
  async run(force = false): Promise<{ made: number; retried: number }> {
    await this.reconcile().catch((err) => logger.warn(`Settlement check with FPESA Markets failed: ${(err as Error).message}`))
    await PayoutBatch.update(
      { status: 'unconfirmed', error: 'Safaricom has not answered for 3 hours — check the M-Pesa statement, then mark it paid or send it again' },
      { where: { status: 'processing', last_attempt_at: { [Op.lt]: new Date(Date.now() - 3 * 3600_000) } } },
    )
    // Failed ones, with a growing pause, 10 tries; held ones each run. Those waiting on Safaricom
    // (money in the wrong account, a role not given yet) have no limit: they go once it is fixed there
    const { retryPause, waitingOnSafaricom } = await import('./PaymentEngine')
    const open = await PayoutBatch.findAll({
      where: { [Op.or]: [{ status: 'failed', attempts: { [Op.lt]: 10 } }, { status: 'failed', [Op.or]: waitingOnSafaricom('error') }, { status: 'held' }, { status: 'ready' }] },
      order: [['last_attempt_at', 'ASC NULLS FIRST']], limit: 40,
    })
    let retried = 0
    for (const b of open) {
      const wait = b.status === 'failed' ? retryPause(b.attempts, b.error) : 0
      if (b.last_attempt_at && Date.now() - new Date(b.last_attempt_at).getTime() < wait - 30_000) continue
      await this.send(b.id)
      retried++
    }

    const s = await this.schedule()
    const now = nairobiNow()
    const state = await readSetting<{ date?: string }>(STATE)
    const due = force || (s.mode === 'daily' && now.hour >= s.hour && state.date !== now.date)
    if (!due) return { made: 0, retried }
    if (!force) await writeSetting(STATE, { date: now.date }, null)

    const rows = await Payment.findAll({
      where: { payout_status: 'queued', is_voided: false, payout_batch_id: null },
      attributes: ['agent_id'], group: ['agent_id'], raw: true,
    }) as unknown as Array<{ agent_id: string }>
    let made = 0
    for (const { agent_id } of rows) {
      // One settlement open per agent: a failed one is retried first, new shares wait for it
      const busy = await PayoutBatch.findOne({ where: { agent_id, status: { [Op.in]: ['ready', 'processing', 'failed', 'unconfirmed', 'held'] } }, attributes: ['id'] })
      if (busy) continue
      const batch = await this.make(agent_id)
      if (batch) { made++; await this.send(batch.id) }
    }
    return { made, retried }
  }

  /** Claims an agent's queued shares into one settlement. */
  private async make(agentId: string): Promise<PayoutBatch | null> {
    return sequelize.transaction(async (transaction) => {
      const rows = await Payment.findAll({
        where: { agent_id: agentId, payout_status: 'queued', is_voided: false, payout_batch_id: null },
        attributes: ['id', 'agent_amount'], lock: transaction.LOCK.UPDATE, transaction, limit: 2000, order: [['created_at', 'ASC']],
      })
      const amount = rows.reduce((n, r) => n + r.agent_amount, 0)
      if (!rows.length || amount < 1) return null
      const batch = await PayoutBatch.create({ agent_id: agentId, amount, payments_count: rows.length, status: 'ready' }, { transaction })
      await Payment.update({ payout_status: 'batched', payout_batch_id: batch.id, payout_error: null }, { where: { id: { [Op.in]: rows.map((r) => r.id) } }, transaction })
      return batch
    })
  }

  /** Sends what is left of a settlement (one part of at most 250,000). Never throws. */
  async send(batchId: string): Promise<void> {
    const batch = await PayoutBatch.findByPk(batchId)
    if (!batch || !['ready', 'failed', 'held'].includes(batch.status)) return
    const agent = await Agent.findByPk(batch.agent_id)
    const hold = (reason: string) => batch.update({ status: 'held', error: reason.slice(0, 250), last_attempt_at: new Date() })
    if (!agent?.payout_paybill || !agent.payout_account) { await hold('The agent has not added a payout account'); return }
    const toPhone = isMpesaPayout(agent.payout_paybill)
    const { payoutAccountProblem } = await import('./PaymentEngine')
    const problem = toPhone ? null : payoutAccountProblem(agent.payout_account)
    if (problem) { await hold(problem); return }
    const ready = await mpesa.payoutsReady()
    if (!ready.ready) { await hold(ready.reason ?? 'Payouts are not set up'); return }

    const remaining = batch.amount - batch.done
    if (remaining < 1) { await this.complete(batch); return }
    const part = Math.min(remaining, MAX_PAYOUT)
    const { send, charge } = splitCharge((await chargeSettings())[toPhone ? 'mpesa' : 'bank'], part)
    if (send < 1) {
      await batch.update({ done: batch.done + part, charge: batch.charge + part, error: `Nothing sent: KES ${part} does not cover Safaricom's charge of KES ${charge}` })
      await this.complete(await batch.reload())
      return
    }
    const via = (await mpesa.config()).mode === 'gateway' ? 'gateway' : 'daraja'
    const [claimed] = await PayoutBatch.update(
      {
        status: 'processing', attempts: sequelize.literal('attempts + 1'), last_attempt_at: new Date(), error: null, ref: null,
        part, part_charge: charge, via, paybill: agent.payout_paybill, account: agent.payout_account,
      },
      { where: { id: batch.id, status: { [Op.in]: ['ready', 'failed', 'held'] } } },
    )
    if (!claimed) return // another run took it
    try {
      const common = {
        amount: send, charge,
        remarks: `Rent settlement ${batch.payments_count} payments`,
        // One key per attempt: a lost answer retried with the same key is never paid twice
        key: `batch-${batch.id}-${batch.attempts + 1}`,
      }
      const res = toPhone
        ? await mpesa.payToPhone({ ...common, phone: agent.payout_account })
        : await mpesa.payToPaybill({ ...common, paybill: agent.payout_paybill, account: agent.payout_account })
      await batch.update({ ref: res.conversationId })
      logger.info(`Settlement requested — ${batch.id}: KES ${send} (+ charge ${charge}) for ${batch.payments_count} payments → ${agent.payout_paybill}/${agent.payout_account}`)
    } catch (err) {
      const { requestFailure } = await import('./PaymentEngine')
      const { message, sure } = requestFailure(err)
      await batch.update({ status: sure ? 'failed' : 'unconfirmed', error: message })
      logger.error(`Settlement request ${sure ? 'failed' : 'unclear'} — ${batch.id}: ${message}`)
    }
  }

  /** A part went through: counted; the next part goes at once, or the settlement is done. */
  private async finishPart(batch: PayoutBatch, receipt: string | null): Promise<void> {
    const part = batch.part ?? batch.amount - batch.done
    const done = Math.min(batch.amount, batch.done + part)
    const receipts = [batch.receipt, receipt].filter(Boolean).join(',').slice(0, 120) || null
    await batch.update({
      done, charge: batch.charge + (batch.part_charge ?? 0), receipt: receipts, error: null, part: null, part_charge: null,
      status: done < batch.amount ? 'ready' : batch.status, ...(done < batch.amount ? { ref: null } : {}),
    })
    if (done < batch.amount) await this.send(batch.id)
    else await this.complete(await batch.reload())
  }

  /** Every payment in it is paid out; the charge is shared out by size. */
  private async complete(batch: PayoutBatch): Promise<void> {
    await batch.update({ status: 'sent' })
    const rows = await Payment.findAll({ where: { payout_batch_id: batch.id }, order: [['agent_amount', 'ASC']] })
    const total = rows.reduce((n, r) => n + r.agent_amount, 0) || 1
    let left = batch.charge
    for (const [i, p] of rows.entries()) {
      const share = i === rows.length - 1 ? left : Math.floor((batch.charge * p.agent_amount) / total)
      left -= share
      await p.update({ payout_status: 'sent', payout_done: p.agent_amount, payout_charge: share, payout_receipt: batch.receipt?.slice(0, 40) ?? null, payout_error: null })
    }
    logger.info(`Settlement confirmed — ${batch.id}: ${rows.length} payments, charge KES ${batch.charge}`)
  }

  /** Safaricom's result for a settlement (false when the ids are not one). */
  async handleResult(r: { ResultCode?: number | string; ResultDesc?: string; ConversationID?: string; OriginatorConversationID?: string; TransactionID?: string }): Promise<boolean> {
    const ids = [r.ConversationID, r.OriginatorConversationID].filter(Boolean) as string[]
    const batch = ids.length ? await PayoutBatch.findOne({ where: { ref: { [Op.in]: ids } } }) : null
    if (!batch) return false
    if (batch.status === 'sent') return true // Safaricom repeats results
    if (Number(r.ResultCode) === 0) {
      await this.finishPart(batch, r.TransactionID ?? null)
    } else {
      const { explainResult, shortOfMoney } = await import('./PaymentEngine')
      const error = Number(r.ResultCode) === 1
        ? shortOfMoney({ payout_part: batch.part, payout_part_charge: batch.part_charge, agent_amount: batch.amount, payout_done: batch.done })
        : explainResult(r.ResultCode, r.ResultDesc)
      await batch.update({ status: 'failed', error })
      logger.error(`Settlement rejected — ${batch.id}: ${r.ResultCode} ${r.ResultDesc}`)
    }
    return true
  }

  async handleTimeout(ids: string[]): Promise<boolean> {
    const batch = ids.length ? await PayoutBatch.findOne({ where: { ref: { [Op.in]: ids } } }) : null
    if (!batch) return false
    if (batch.status === 'processing') await batch.update({ status: 'failed', error: 'Safaricom’s queue timed out before sending — it will be sent again' })
    return true
  }

  /** Lost answers: FPESA Markets says what happened, by the request's key. */
  private async reconcile(): Promise<void> {
    if ((await mpesa.config()).mode !== 'gateway') return
    const rows = await PayoutBatch.findAll({
      where: { [Op.or]: [{ status: 'processing', last_attempt_at: { [Op.lt]: new Date(Date.now() - 10 * 60_000) } }, { status: 'unconfirmed' }] },
      limit: 20,
    })
    for (const b of rows) {
      const st = await mpesa.payoutStatus(`batch-${b.id}-${b.attempts}`).catch(() => null)
      if (!st) continue
      if (st.status === 'failed' || (st.status === 'missing' && b.via === 'gateway')) {
        await b.update({ status: 'failed', error: (st.status === 'missing' ? 'The request never reached FPESA Markets, so nothing was sent — it will be sent again' : `Not sent (${st.note ?? 'refused'}) — it will be sent again`).slice(0, 250) })
      } else if (st.status === 'sent') {
        await this.finishPart(b, st.receipt)
      } else if (st.status === 'pending' && b.status === 'processing' && !b.ref && st.conversationId) {
        await b.update({ ref: st.conversationId })
      }
    }
  }

  /** Admin, after checking the statement: it went through / it did not (send again). */
  async resolve(id: string, outcome: 'sent' | 'failed', receipt?: string): Promise<PayoutBatch> {
    const b = await PayoutBatch.findByPk(id)
    if (!b) throw new AppError('Settlement not found', 404)
    if (!['unconfirmed', 'processing', 'failed', 'held'].includes(b.status)) throw new AppError(`This settlement is ${b.status}`, 400)
    if (b.attempts > 0) await mpesa.settleRemote([b.ref], outcome, `batch-${b.id}-${b.attempts}`)
    if (outcome === 'sent') await this.finishPart(b, receipt?.trim().toUpperCase().slice(0, 40) || null)
    else {
      await b.update({ status: 'failed' })
      await this.send(b.id)
    }
    return b.reload()
  }

  /** The agent changed their payout account: their waiting settlement is tried at once. */
  async retryAgent(agentId: string): Promise<void> {
    const open = await PayoutBatch.findAll({ where: { agent_id: agentId, status: { [Op.in]: ['held', 'failed', 'ready'] } }, attributes: ['id'] })
    for (const b of open) await this.send(b.id)
  }
}

export const settlements = new SettlementService()
