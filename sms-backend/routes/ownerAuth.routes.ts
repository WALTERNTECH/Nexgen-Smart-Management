import { Router, Request, Response, NextFunction } from 'express'
import { authenticateOwner } from '@middleware/authenticateOwner'
import { ownerPortal as portal } from '@services/OwnerPortalService'

/** The owner portal: sign-in by a private link and password, then read-only. */
const router = Router()
const answer = (run: (req: Request) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    res.setHeader('Cache-Control', 'private, no-store')
    res.json({ success: true, data: await run(req) })
  } catch (err) { next(err) }
}

router.post('/login', answer((r) => portal.login(r.body?.phone, r.body?.password)))
router.post('/link', answer((r) => portal.joinInfo(r.body?.token)))
router.post('/join', answer((r) => portal.join(r.body?.token, r.body?.password)))
router.post('/forgot', answer(async (r) => { await portal.forgot(r.body?.phone); return { sent: true } }))

router.use(authenticateOwner)
router.post('/change-password', answer((r) => portal.changePassword(r.owner!, r.body?.currentPassword, r.body?.newPassword)))
router.get('/live', answer((r) => portal.live(r.owner!, r.query.month, r.query.since)))
router.get('/properties/:id', answer((r) => portal.property(r.owner!, r.params.id, r.query.month, r.query.since)))
router.get('/payments', answer((r) => portal.payments(r.owner!, r.query.month)))
router.get('/statements', answer((r) => portal.statements(r.owner!)))

export default router
