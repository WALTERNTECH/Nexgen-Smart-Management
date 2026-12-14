import { Router, Request, Response, NextFunction } from 'express'
import crypto from 'crypto'
import { runReminders } from '../jobs/reminderCron'
import { runReports } from '../jobs/reportCron'
import { runPayouts } from '../jobs/payoutCron'
import { billing } from '@services/BillingService'
import { kvPurgeExpired, redisGet } from '@config/redis'
import { logger } from '@config/logger'

/**
 * Scheduled jobs as HTTP endpoints, for hosts without a long-running process
 * (Vercel). Called by the scheduler with `Authorization: Bearer <CRON_SECRET>`.
 */
const router = Router()

function same(a: string, b: string | null | undefined): boolean {
  return !!b && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))
}

/** Accepts CRON_SECRET (env) or the cron_token kept in kv_store for pg_cron. */
async function requireCronSecret(req: Request, res: Response, next: NextFunction): Promise<void> {
  const given = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
  let ok = given.length > 0 && same(given, process.env.CRON_SECRET)
  if (!ok && given.length > 0) {
    try { ok = same(given, await redisGet('cron_token')) } catch { ok = false }
  }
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
const payouts = job('payouts', async () => {
  const result = await runPayouts()
  await kvPurgeExpired()
  return result
})
router.all('/payouts', payouts)
router.all('/b2c-retry', payouts) // old name, still called by the scheduler
router.all('/billing', job('billing', () => billing.runDaily()))

export default router
