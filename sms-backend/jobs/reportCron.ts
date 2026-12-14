import cron from 'node-cron'
import { Agent, Property } from '@models/index'
import { ReportService } from '@services/ReportService'
import { logger } from '@config/logger'
import { nairobiDate } from './time'

const reportSvc = new ReportService()

/**
 * Generates and sends last month's statement to every property owner, for each
 * agent whose report_auto_send_day (default 5) is today (Nairobi time).
 *
 * Example: on June 5th this generates May statements.
 */
export async function runReports(): Promise<{ agents: number; reports: number; failed: number }> {
  const { day: dayOfMonth, year, month } = nairobiDate()
  logger.info(`[ReportCron] Running — day ${dayOfMonth} of month`)

  let agentsDone = 0
  let reports = 0
  let failed = 0

  const agents = await Agent.findAll({
    include: [{ association: 'user', where: { is_active: true }, required: true }],
  })

  for (const agent of agents) {
    try {
      const sendDay = agent.report_auto_send_day ?? 5
      if (dayOfMonth !== sendDay) continue
      agentsDone++

      logger.info(`[ReportCron] Processing agent ${agent.id}`)

      // Previous month
      const prev = new Date(Date.UTC(year, month - 2, 1))
      const monthYear = `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`

      const properties = await Property.findAll({
        where: { agent_id: agent.id, is_active: true },
      })

      for (const property of properties) {
        try {
          const report = await reportSvc.generate(agent.user_id, {
            propertyId: property.id,
            monthYear,
          })
          await reportSvc.sendToOwner(agent.user_id, report.id)
          reports++
          logger.info(`[ReportCron] Report generated and sent — property: ${property.name}, period: ${monthYear}`)
        } catch (propErr) {
          failed++
          logger.error(`[ReportCron] Failed for property ${property.id}:`, propErr)
        }
      }
    } catch (agentErr) {
      failed++
      logger.error(`[ReportCron] Failed for agent ${agent.id}:`, agentErr)
    }
  }

  logger.info('[ReportCron] Complete')
  return { agents: agentsDone, reports, failed }
}

/** In-process schedule for a long-running server (not used on Vercel). */
export function startReportCron(): void {
  cron.schedule('0 9 * * *', async () => {
    try { await runReports() } catch (err) { logger.error('[ReportCron] Fatal error:', err) }
  }, { timezone: 'Africa/Nairobi' })

  logger.info('[ReportCron] Scheduled — daily 09:00 Nairobi, sends on each agent\'s configured day')
}
