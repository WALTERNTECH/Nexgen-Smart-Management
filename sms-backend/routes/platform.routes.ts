import { Router, Request, Response, NextFunction } from 'express'
import { Op } from 'sequelize'
import { authenticate } from '@middleware/authenticate'
import { requireAdmin, requireSuperAdmin } from '@middleware/role'
import { mpesa } from '@services/MpesaService'
import { paymentEngine } from '@services/PaymentEngine'
import { QueryTypes } from 'sequelize'
import { sequelize, DB_SCHEMA } from '@config/db'
import { Payment, Agent, Property, Unit, SuspensePayment } from '@models/index'
import { AppError } from '@middleware/errorHandler'
import { email } from '@services/EmailService'
import { NotificationService, smsPublicStatus, configureSms } from '@services/NotificationService'
import { requireKePhone } from '@services/phone'

/** Admin: the platform paybill, payouts to agents, and unmatched payments. */
const router = Router()
router.use(authenticate, requireAdmin)

const handle = (fn: (req: Request) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
  try { res.json({ success: true, data: await fn(req) }) } catch (err) { next(err) }
}

router.get('/mpesa', handle(() => mpesa.publicStatus()))
router.put('/mpesa', requireSuperAdmin, handle(req => mpesa.configure(req.body ?? {}, req.user!.id)))
router.post('/mpesa/disable', requireSuperAdmin, handle(req => mpesa.disable(req.user!.id)))
router.put('/mpesa/forwarding', requireSuperAdmin, handle(req => mpesa.setForwarding(req.body ?? {}, req.user!.id)))

// ── Email and SMS: set once here, used everywhere ──────────────────────────
router.get('/email', handle(() => email.publicStatus()))
router.put('/email', requireSuperAdmin, handle(req => email.configure(req.body ?? {}, req.user!.id)))
router.post('/email/disable', requireSuperAdmin, handle(req => email.disable(req.user!.id)))
router.post('/email/test', requireSuperAdmin, handle(async req => {
  await email.sendTest(String(req.body?.to ?? req.user!.email))
  return { sent: true }
}))
router.get('/sms', handle(() => smsPublicStatus()))
router.put('/sms', requireSuperAdmin, handle(req => configureSms(req.body ?? {}, req.user!.id)))
router.post('/sms/test', requireSuperAdmin, handle(async req => {
  const phone = requireKePhone(String(req.body?.phone ?? ''))
  await new NotificationService().sendSms(phone, 'FPESA MarketSync: test message from the admin console. SMS is working.')
  return { sent: true }
}))

// ── Money: everything collected, kept and paid out ─────────────────────────
router.get('/money', handle(async req => {
  const S = `"${DB_SCHEMA}"`
  const now = new Date(Date.now() + 3 * 3600_000) // Nairobi
  const [y, m] = /^\d{4}-\d{2}$/.test(String(req.query.month ?? ''))
    ? String(req.query.month).split('-').map(Number) : [now.getUTCFullYear(), now.getUTCMonth() + 1]
  const from = new Date(Date.UTC(y, m - 1, 1) - 3 * 3600_000)
  const to = new Date(Date.UTC(y, m, 1) - 3 * 3600_000)
  const viaPaybill = `p.payment_method IN ('paybill', 'mpesa_stk')`
  const sums = (alias = 'p') => `
    COALESCE(sum(${alias}.gross_amount) FILTER (WHERE ${viaPaybill}), 0)::bigint AS paybill,
    count(*) FILTER (WHERE ${viaPaybill})::int AS paybill_count,
    COALESCE(sum(${alias}.platform_fee), 0)::bigint AS fees,
    COALESCE(sum(${alias}.agent_amount) FILTER (WHERE ${viaPaybill}), 0)::bigint AS agents_share,
    COALESCE(sum(${alias}.agent_amount) FILTER (WHERE ${alias}.payout_status = 'sent'), 0)::bigint AS paid_out,
    COALESCE(sum(${alias}.agent_amount) FILTER (WHERE ${alias}.payout_status IN ('pending', 'processing')), 0)::bigint AS on_the_way,
    COALESCE(sum(${alias}.agent_amount) FILTER (WHERE ${alias}.payout_status IN ('held', 'failed')), 0)::bigint AS needs_attention,
    COALESCE(sum(${alias}.gross_amount) FILTER (WHERE NOT (${viaPaybill})), 0)::bigint AS recorded,
    count(*) FILTER (WHERE NOT (${viaPaybill}))::int AS recorded_count`
  const q = <T extends object>(sql: string, replacements: Record<string, unknown> = {}) =>
    sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT })
  const [month] = await q<Record<string, string>>(`SELECT ${sums()} FROM ${S}.payments p WHERE NOT p.is_voided AND p.created_at >= :from AND p.created_at < :to`, { from, to })
  const [all] = await q<Record<string, string>>(`SELECT ${sums()} FROM ${S}.payments p WHERE NOT p.is_voided`)
  const trend = await q<Record<string, string>>(`
    SELECT to_char(date_trunc('month', p.created_at AT TIME ZONE 'Africa/Nairobi'), 'YYYY-MM') AS month, ${sums()}
    FROM ${S}.payments p
    WHERE NOT p.is_voided AND p.created_at >= (now() - interval '12 months')
    GROUP BY 1 ORDER BY 1`)
  const agents = await q<Record<string, string>>(`
    SELECT a.id, a.business_name, u.full_name, ${sums()}
    FROM ${S}.payments p JOIN ${S}.agents a ON a.id = p.agent_id JOIN ${S}.users u ON u.id = a.user_id
    WHERE NOT p.is_voided AND p.created_at >= :from AND p.created_at < :to
    GROUP BY a.id, a.business_name, u.full_name ORDER BY sum(p.gross_amount) DESC LIMIT 100`, { from, to })
  const [held] = await q<Record<string, string>>(`
    SELECT count(*) FILTER (WHERE status = 'open')::int AS unmatched,
           COALESCE(sum(amount) FILTER (WHERE status = 'open'), 0)::bigint AS unmatched_amount,
           count(*) FILTER (WHERE status = 'foreign' AND created_at >= :from AND created_at < :to)::int AS foreign_count,
           COALESCE(sum(amount) FILTER (WHERE status = 'foreign' AND created_at >= :from AND created_at < :to), 0)::bigint AS foreign_amount
    FROM ${S}.suspense_payments`, { from, to })
  const num = (r: Record<string, string> | undefined) => Object.fromEntries(Object.entries(r ?? {}).map(([k, v]) => [k, k === 'month' || k === 'id' || k === 'business_name' || k === 'full_name' ? v : Number(v)]))
  return {
    period: { year: y, month: m },
    month: num(month), allTime: num(all),
    trend: trend.map(num), agents: agents.map(num), held: num(held),
  }
}))

// ── Shared paybill: payments that are not FPESA's ──────────────────────────
router.get('/foreign', handle(() => SuspensePayment.findAll({
  where: { status: 'foreign' }, order: [['created_at', 'DESC']], limit: 200,
  attributes: { exclude: ['raw'] },
})))
router.post('/foreign/:id/forward', requireSuperAdmin, handle(async req => {
  const row = await SuspensePayment.findByPk(req.params.id)
  if (!row || row.status !== 'foreign') throw new AppError('Payment not found', 404)
  if (row.forward_status === 'sent') throw new AppError('Already passed on', 400)
  await row.update({ forward_status: 'failed' })
  await paymentEngine.forward(row.id)
  const fresh = await row.reload()
  if (fresh.forward_status !== 'sent') throw new AppError(fresh.forward_error ? `Not passed on: ${fresh.forward_error}` : 'Add the other system\'s address first', 400)
  return { id: fresh.id, forward_status: fresh.forward_status, forwarded_at: fresh.forwarded_at }
}))

router.get('/payouts', handle(async req => {
  const status = String(req.query.status ?? 'attention')
  const where = status === 'attention'
    ? { payout_status: { [Op.in]: ['failed', 'held', 'processing', 'pending'] }, is_voided: false }
    : { payout_status: status, is_voided: false }
  const rows = await Payment.findAll({
    where,
    include: [
      { model: Agent, as: 'agent', attributes: ['id', 'business_name', 'payout_bank', 'payout_paybill', 'payout_account'] },
      { model: Property, as: 'property', attributes: ['id', 'name'] },
      { model: Unit, as: 'unit', attributes: ['id', 'unit_number'] },
    ],
    order: [['created_at', 'DESC']],
    limit: 200,
  })
  return rows
}))

router.post('/payouts/:id/retry', handle(async req => {
  const p = await Payment.findByPk(req.params.id)
  if (!p) throw new AppError('Payment not found', 404)
  if (!['failed', 'held', 'pending'].includes(p.payout_status)) throw new AppError(`This payout is ${p.payout_status}`, 400)
  await paymentEngine.payout(p.id)
  return p.reload()
}))

router.get('/unmatched', handle(() => paymentEngine.listSuspense(null)))

router.post('/unmatched/:id/assign', handle(async req => {
  const { unit } = await paymentEngine.resolveAccount(String(req.body?.account ?? ''))
  if (!unit) throw new AppError('That account does not match any unit (property code + unit number)', 400)
  return paymentEngine.assignSuspense(req.params.id, unit.id, { isAdmin: true })
}))

export default router
