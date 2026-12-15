import { Router, Request, Response, NextFunction } from 'express'
import { leases, DEFAULT_LEASE_BODY } from '@services/LeaseService'

/** Lease agreements: the agency's templates, sending to tenants, signed copies. */
const router = Router()

type H = (req: Request) => Promise<unknown>
const handle = (fn: H, status = 200) => async (req: Request, res: Response, next: NextFunction) => {
  try { res.status(status).json({ success: true, data: await fn(req) }) } catch (err) { next(err) }
}
const agent = (req: Request) => req.user!.agentId!

router.get('/default-template', handle(async () => ({ body: DEFAULT_LEASE_BODY })))
router.get('/templates', handle(req => leases.listTemplates(agent(req))))
router.post('/templates', handle(req => leases.createTemplate(agent(req), req.body ?? {}), 201))
router.patch('/templates/:id', handle(req => leases.updateTemplate(agent(req), req.params.id, req.body ?? {})))
router.delete('/templates/:id', handle(req => leases.deleteTemplate(agent(req), req.params.id)))
router.get('/templates/:id/file', async (req, res, next) => {
  try {
    const f = await leases.templateFile(agent(req), req.params.id)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${f.name}"`)
    res.send(f.data)
  } catch (err) { next(err) }
})

router.post('/preview', handle(req => leases.preview(agent(req), req.body ?? {})))
router.get('/', handle(req => leases.list(agent(req), req.query as Record<string, string>)))
router.post('/', handle(req => leases.send(agent(req), req.user!.id, req.body ?? {}), 201))
router.post('/:id/resend', handle(req => leases.resend(agent(req), req.params.id)))
router.post('/:id/cancel', handle(req => leases.cancel(agent(req), req.params.id)))
router.get('/:id/pdf', async (req, res, next) => {
  try {
    const { file, name } = await leases.pdfForAgent(agent(req), req.params.id)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
    res.send(file)
  } catch (err) { next(err) }
})

export default router
