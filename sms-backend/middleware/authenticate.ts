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
interface Status { active: boolean; tv: number; mustChange: boolean; at: number }
const activeCache = new Map<string, Status>()

async function status(userId: string): Promise<Status> {
  const hit = activeCache.get(userId)
  if (hit && Date.now() - hit.at < ACTIVE_TTL_MS) return hit
  const user = await User.findByPk(userId, { attributes: ['id', 'is_active', 'token_version', 'must_change_password'] })
  const s: Status = { active: !!user?.is_active, tv: user?.token_version ?? 0, mustChange: !!user?.must_change_password, at: Date.now() }
  // Only remember "active": a reactivated account must work at once on every
  // instance, while a deactivated one is cut off within the TTL at worst.
  if (s.active) activeCache.set(userId, s)
  else activeCache.delete(userId)
  if (activeCache.size > 5000) activeCache.clear()
  return s
}

/** While a temporary password is in use, only these work: */
const ALLOWED_BEFORE_CHANGE = ['/api/auth/me', '/api/auth/change-password', '/api/auth/change-email', '/api/auth/logout']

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
    let s = await status(payload.id)
    // A token newer than this instance's cached copy: the change just happened elsewhere
    if ((payload.tv ?? 0) > s.tv) { activeCache.delete(payload.id); s = await status(payload.id) }
    if (!s.active) {
      res.status(401).json({ success: false, message: 'Account deactivated — contact support' })
      return
    }
    // Signed in before the password or email last changed: that sign-in has ended
    if ((payload.tv ?? 0) < s.tv) {
      res.status(401).json({ success: false, message: 'You were signed out because your password or email changed. Sign in again.' })
      return
    }
    if (s.mustChange && !ALLOWED_BEFORE_CHANGE.includes(req.originalUrl.split('?')[0])) {
      res.status(403).json({ success: false, code: 'PASSWORD_CHANGE_REQUIRED', message: 'Change your temporary password first' })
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
