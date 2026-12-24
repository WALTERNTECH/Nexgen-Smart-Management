import { Request, Response, NextFunction } from 'express'
import { OwnerService } from '@services/OwnerService'
import { ownerPortal } from '@services/OwnerPortalService'

const svc = new OwnerService()

/** GET /api/owners — list owners for this agent */
export async function listOwners(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await svc.list(req.user!.agentId!)
    res.json({ success: true, data })
  } catch (err) { next(err) }
}

/** POST /api/owners — add an owner */
export async function createOwner(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    res.status(201).json({ success: true, data: await svc.create(req.user!.agentId!, req.body) })
  } catch (err) { next(err) }
}

/** PATCH /api/owners/:id — update owner details */
export async function updateOwner(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await svc.update(req.user!.agentId!, req.params.id, req.body)
    res.json({ success: true, data })
  } catch (err) { next(err) }
}

/** POST /api/owners/:id/invite — a private link to the owner portal */
export async function inviteOwner(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    res.json({ success: true, data: await ownerPortal.invite(req.user!.agentId!, req.params.id) })
  } catch (err) { next(err) }
}
