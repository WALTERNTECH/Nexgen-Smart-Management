import cron from 'node-cron'
import { logger } from '@config/logger'
import { paymentEngine } from '@services/PaymentEngine'
import { fees } from '@services/FeeService'
import { settlements } from '@services/SettlementService'

/**
 * Sends agents' payouts that are waiting or failed, passes on other
 * businesses' payments, and once a day sends the platform fees to the
 * platform owner's bank.
 */
export async function runPayouts(): Promise<{ tried: number; unconfirmed: number; forwarded: number; feesSent: number }> {
  const { tried, unconfirmed } = await paymentEngine.retryPayouts()
  await settlements.run().catch((err) => logger.error('[PayoutCron] Settlements:', err))
  const { tried: forwarded } = await paymentEngine.retryForwards()
  const { swept } = await fees.daily()
  return { tried, unconfirmed, forwarded, feesSent: swept }
}

export function startPayoutCron(): void {
  cron.schedule('*/10 * * * *', async () => {
    try { await runPayouts() } catch (err) { logger.error('[PayoutCron] Error:', err) }
  })
}
