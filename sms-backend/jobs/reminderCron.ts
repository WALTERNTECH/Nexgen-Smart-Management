import cron from 'node-cron'
import { Agent } from '@models/index'
import { ReminderService } from '@services/ReminderService'
import { ReminderTrigger } from '@models/ReminderLog'
import { smsHealth } from '@services/NotificationService'
import { logger } from '@config/logger'
import { nairobiDate } from './time'
import { redisExists, redisSet } from '@config/redis'

const reminderSvc = new ReminderService()

/**
 * Sends overdue-rent reminders for each agent whose reminder_schedule
 * (default days 1, 7 and 15) includes today (Nairobi time), and the nudge
 * before rent is due for agents who switched it on.
 */
export async function runReminders(budgetMs = 45_000): Promise<{ agents: number; sent: number; failed: number; skipped: number; leaseNotices: number; sms?: string }> {
  const started = Date.now()
  const { year, month, day: dayOfMonth } = nairobiDate()
  const stamp = `${year}-${month}-${dayOfMonth}`
  logger.info(`[ReminderCron] Running — day ${dayOfMonth} of month`)

  const totals = { agents: 0, sent: 0, failed: 0, skipped: 0, leaseNotices: 0 }

  // With the SMS account refused, nothing could go out. Nobody is marked as
  // reminded, so today's reminders go as soon as it works again.
  const health = await smsHealth()
  if (health.state === 'refused' || health.state === 'no_credit' || health.state === 'off') {
    logger.error(`[ReminderCron] Not run: ${health.reason}`)
    return { ...totals, sms: health.state }
  }

  // Leases ending in 30 days: one notice per tenant
  try { totals.leaseNotices = await reminderSvc.leaseEndNotices(10_000) } catch (err) { logger.error('[ReminderCron] Lease-end notices failed:', err) }

  const agents = await Agent.findAll({
    attributes: ['id', 'reminder_schedule'],
    include: [{ association: 'user', attributes: [], where: { is_active: true }, required: true }],
    order: [['created_at', 'ASC']],
  })

  for (const agent of agents) {
    // Out of time: the next run (every 15 minutes) carries on, skipping tenants already reminded today
    if (Date.now() - started > budgetMs) break
    try {
      const schedule = agent.reminder_schedule as { day1?: number; day2?: number; day3?: number; before?: number }
      const reminderDays = [schedule?.day1 ?? 1, schedule?.day2 ?? 7, schedule?.day3 ?? 15]
      const before = Number(schedule?.before) || 0
      const beforeKey = `reminders-before:${agent.id}:${stamp}`
      if (before > 0 && !(await redisExists(beforeKey))) {
        const early = await reminderSvc.sendUpcoming(agent.id, before)
        totals.sent += early.sent; totals.failed += early.failed; totals.skipped += early.skipped
        if (!early.remaining) await redisSet(beforeKey, '1', 20 * 3600)
      }
      if (!reminderDays.includes(dayOfMonth)) continue
      // Agents finished earlier today are skipped, so later runs reach the rest
      const doneKey = `reminders-done:${agent.id}:${stamp}`
      if (await redisExists(doneKey)) continue

      totals.agents++
      logger.info(`[ReminderCron] Processing agent ${agent.id} — day ${dayOfMonth}`)
      const result = await reminderSvc.sendBulkOverdue(agent.id, undefined, ReminderTrigger.AUTO)
      totals.sent += result.sent
      totals.failed += result.failed
      totals.skipped += result.skipped
      // Fewer than a full batch (150) means every owing tenant has been handled
      if (!result.remaining) await redisSet(doneKey, '1', 20 * 3600)
      logger.info(`[ReminderCron] Agent ${agent.id} — sent: ${result.sent}, failed: ${result.failed}, skipped: ${result.skipped}`)
    } catch (agentErr) {
      // One agent failing must not stop the others
      logger.error(`[ReminderCron] Failed for agent ${agent.id}:`, agentErr)
    }
  }

  logger.info('[ReminderCron] Complete')
  return totals
}

/** In-process schedule for a long-running server (not used on Vercel). */
export function startReminderCron(): void {
  cron.schedule('*/15 8-11 * * *', async () => {
    try { await runReminders() } catch (err) { logger.error('[ReminderCron] Fatal error:', err) }
  }, { timezone: 'Africa/Nairobi' })

  logger.info('[ReminderCron] Scheduled — daily at 08:00 Nairobi time')
}
