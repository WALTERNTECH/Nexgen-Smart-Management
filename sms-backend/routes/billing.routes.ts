import { Router, Request, Response, NextFunction } from 'express'
import { authenticate } from '@middleware/authenticate'
import { requireAgentAccount } from '@middleware/role'
import { billing } from '@services/BillingService'

/** Tenant accounts: monthly board, statements, extra charges, meter readings. */
const router = Router()
router.use(authenticate, requireAgentAccount)

type H = (req: Request) => Promise<unknown>
const handle = (fn: H, status = 200) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(status).json({ success: true, data: await fn(req) })
  } catch (err) { next(err) }
}

router.get('/overview', handle(req => billing.overview(req.user!.agentId!)))
router.get('/board/:propertyId', handle(req => billing.board(req.user!.agentId!, req.params.propertyId, req.query.month)))
router.get('/statement/:tenantId', handle(req => billing.statement(req.user!.agentId!, req.params.tenantId)))
router.get('/months/:tenantId', handle(req => billing.months(req.user!.agentId!, req.params.tenantId)))
router.post('/charges', handle(req => billing.addCharge(req.user!.agentId!, req.user!.id, req.body ?? {}), 201))
router.post('/charges/:id/waive', handle(req => billing.waiveCharge(req.user!.agentId!, req.params.id)))
router.get('/readings/:propertyId', handle(req =>
  billing.readingSheet(req.user!.agentId!, req.params.propertyId, String(req.query.utility ?? 'water'), req.query.month)))
router.post('/readings/:propertyId', handle(req => billing.saveReadings(req.user!.agentId!, req.params.propertyId, req.body ?? {})))

export default router
