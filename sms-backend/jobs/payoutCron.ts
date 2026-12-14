import cron from 'node-cron'
import { logger } from '@config/logger'
import { paymentEngine } from '@services/PaymentEngine'

/** Retries payouts that failed or were held (e.g. before payouts were set up). */
export async function runPayouts(): Promise<{ tried: number }> {
  return paymentEngine.retryPayouts()
}

export function startPayoutCron(): void {
  cron.schedule('*/10 * * * *', async () => {
    try { await runPayouts() } catch (err) { logger.error('[PayoutCron] Error:', err) }
  })
}
