import { Router, Request, Response, NextFunction } from 'express'
import crypto from 'crypto'
import { runReminders } from '../jobs/reminderCron'
import { runReports } from '../jobs/reportCron'
import { runB2CRetry } from '../jobs/b2cRetryCron'
import { kvPurgeExpired } from '@config/redis'
import { logger } from '@config/logger'

/**
 * Scheduled jobs as HTTP endpoints, for hosts without a long-running process
 * (Vercel). Called by the scheduler with `Authorization: Bearer <CRON_SECRET>`.
 */
const router = Router()

function requireCronSecret(req: Request, res: Response, next: NextFunction): void {
  const secret = process.env.CRON_SECRET
  const given = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
  const ok = !!secret && given.length === secret.length &&
    crypto.timingSafeEqual(Buffer.from(given), Buffer.from(secret))
  if (!ok) {
    res.status(401).json({ success: false, message: 'Unauthorized' })
    return
  }
  next()
}

function job(name: string, fn: () => Promise<unknown>) {
  return async (_req: Request, res: Response) => {
    const started = Date.now()
    try {
      const result = await fn()
      res.json({ success: true, job: name, ms: Date.now() - started, result: result ?? null })
    } catch (err) {
      logger.error(`[cron:${name}] failed`, err)
      res.status(500).json({ success: false, job: name, message: (err as Error).message })
    }
  }
}

router.use(requireCronSecret)
router.all('/reminders', job('reminders', runReminders))
router.all('/reports', job('reports', runReports))
router.all('/b2c-retry', job('b2c-retry', async () => {
  await runB2CRetry()
  await kvPurgeExpired()
}))

export default router
