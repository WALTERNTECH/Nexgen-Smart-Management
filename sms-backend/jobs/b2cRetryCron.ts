import cron from 'node-cron'
import { logger } from '@config/logger'
import { IntaSendService } from '@services/IntaSendService'

/**
 * Retries failed IntaSend disbursements (up to 3 attempts each).
 * After 3 failures the payment stays 'failed' and an admin resolves it.
 */
export async function runB2CRetry(): Promise<void> {
  const svc = new IntaSendService()
  await svc.retryFailedDisbursements()
}

/** In-process schedule for a long-running server (not used on Vercel). */
export function startB2CRetryCron(): void {
  cron.schedule('*/10 * * * *', async () => {
    try { await runB2CRetry() } catch (err) { logger.error('[B2CRetryCron] Error:', err) }
  })
  logger.info('[B2CRetryCron] Scheduled — every 10 minutes')
}
