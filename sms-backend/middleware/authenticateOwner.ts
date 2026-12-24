import { Request, Response, NextFunction } from 'express'
import { ownerPortal } from '@services/OwnerPortalService'

/** The landlord's own session. It ends as soon as their password changes. */
export async function authenticateOwner(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const h = req.headers.authorization
    const owner = h?.startsWith('Bearer ') ? await ownerPortal.fromSession(h.slice(7)) : null
    if (!owner) { res.status(401).json({ success: false, message: 'Sign in again' }); return }
    req.owner = owner
    next()
  } catch (err) { next(err) }
}
