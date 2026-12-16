import cron from 'node-cron'
import { logger } from '@config/logger'
import { paymentEngine } from '@services/PaymentEngine'

/** Retries payouts that failed or were held, and passes on other businesses' payments that did not go through. */
export async function runPayouts(): Promise<{ tried: number; forwarded: number }> {
  const { tried } = await paymentEngine.retryPayouts()
  const { tried: forwarded } = await paymentEngine.retryForwards()
  return { tried, forwarded }
}

export function startPayoutCron(): void {
  cron.schedule('*/10 * * * *', async () => {
    try { await runPayouts() } catch (err) { logger.error('[PayoutCron] Error:', err) }
  })
}
