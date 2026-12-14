import { Router, Request, Response, NextFunction } from 'express'
import { Op } from 'sequelize'
import { authenticate } from '@middleware/authenticate'
import { requireAdmin, requireSuperAdmin } from '@middleware/role'
import { mpesa } from '@services/MpesaService'
import { paymentEngine } from '@services/PaymentEngine'
import { Payment, Agent, Property, Unit } from '@models/index'
import { AppError } from '@middleware/errorHandler'

/** Admin: the platform paybill, payouts to agents, and unmatched payments. */
const router = Router()
router.use(authenticate, requireAdmin)

const handle = (fn: (req: Request) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
  try { res.json({ success: true, data: await fn(req) }) } catch (err) { next(err) }
}

router.get('/mpesa', handle(() => mpesa.publicStatus()))
router.put('/mpesa', requireSuperAdmin, handle(req => mpesa.configure(req.body ?? {}, req.user!.id)))
router.post('/mpesa/disable', requireSuperAdmin, handle(req => mpesa.disable(req.user!.id)))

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
