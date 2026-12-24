import { Router, Request, Response, NextFunction } from 'express'
import { leases } from '@services/LeaseService'
import { authenticate } from '@middleware/authenticate'
import {
  listTenants, createTenant, getTenant,
  updateTenant, deactivateTenant, importTenants, sendPayDetails
} from '@controllers/TenantController'

const router = Router()
router.use(authenticate)

router.get('/', listTenants)
router.post('/', createTenant)
router.post('/import', importTenants)
router.post('/pay-details', sendPayDetails)
router.get('/:id', getTenant)
router.patch('/:id', updateTenant)
router.delete('/:id', deactivateTenant)
router.post('/:id/move-out', deactivateTenant)

// Files on the tenant's record: signed leases and uploaded documents
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next) }
router.get('/:id/documents', wrap(async (req, res) => { res.json({ success: true, data: await leases.documents(req.user!.agentId!, req.params.id) }) }))
router.post('/:id/documents', wrap(async (req, res) => { res.status(201).json({ success: true, data: await leases.upload(req.user!.agentId!, req.user!.id, req.params.id, req.body ?? {}) }) }))
router.get('/:id/documents/:docId', wrap(async (req, res) => {
  const doc = await leases.file(req.user!.agentId!, req.params.id, req.params.docId)
  res.setHeader('Content-Type', doc.mime)
  res.setHeader('Content-Disposition', `attachment; filename="${doc.file_name}"`)
  res.send(doc.data)
}))
router.delete('/:id/documents/:docId', wrap(async (req, res) => { res.json({ success: true, data: await leases.deleteFile(req.user!.agentId!, req.params.id, req.params.docId) }) }))

export default router
