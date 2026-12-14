import { Request, Response, NextFunction } from 'express'
import jwt from 'jsonwebtoken'
import { env } from '@config/env'
import { JwtPayload } from '@shared-types/auth.types'
import { User } from '@models/User'

/**
 * A deactivated (or deleted) account must lose access straight away, not
 * when its token expires. The answer is cached briefly per server instance
 * so most requests don't add a database round trip.
 */
const ACTIVE_TTL_MS = 30_000
const activeCache = new Map<string, { active: boolean; at: number }>()

async function isActive(userId: string): Promise<boolean> {
  const hit = activeCache.get(userId)
  if (hit && Date.now() - hit.at < ACTIVE_TTL_MS) return hit.active
  const user = await User.findByPk(userId, { attributes: ['id', 'is_active'] })
  const active = !!user?.is_active
  // Only remember "active": a reactivated account must work at once on every
  // instance, while a deactivated one is cut off within the TTL at worst.
  if (active) activeCache.set(userId, { active, at: Date.now() })
  else activeCache.delete(userId)
  if (activeCache.size > 5000) activeCache.clear()
  return active
}

/** Call after deactivating/reactivating so this instance sees it at once. */
export function forgetActiveStatus(userId: string): void {
  activeCache.delete(userId)
}

export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ success: false, message: 'Authentication required' })
    return
  }

  const token = authHeader.slice(7)
  let payload: JwtPayload
  try {
    payload = jwt.verify(token, env.jwt.secret) as JwtPayload
  } catch {
    res.status(401).json({ success: false, message: 'Invalid or expired token' })
    return
  }

  try {
    if (!(await isActive(payload.id))) {
      res.status(401).json({ success: false, message: 'Account deactivated — contact support' })
      return
    }
  } catch (err) {
    next(err)
    return
  }

  req.user = {
    id: payload.id,
    agentId: payload.agentId,
    role: payload.role,
    email: payload.email,
  }
  next()
}
