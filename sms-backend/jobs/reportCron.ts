import cron from 'node-cron'
import { QueryTypes } from 'sequelize'
import { sequelize, DB_SCHEMA } from '@config/db'
import { ReportService } from '@services/ReportService'
import { logger } from '@config/logger'
import { nairobiDate } from './time'

const reportSvc = new ReportService()

/**
 * On each agent's send day (default the 5th), saves last month's statement
 * for every property and texts the owner the link.
 *
 * Works in batches against a time budget and only picks properties whose
 * statement has not been sent yet, so it is safe to run every few minutes
 * and scales to any number of agents.
 */
export async function runReports(budgetMs = 45_000): Promise<{ reports: number; failed: number; remaining: boolean }> {
  const started = Date.now()
  const { day, year, month } = nairobiDate()
  const prev = new Date(Date.UTC(year, month - 2, 1))
  const py = prev.getUTCFullYear(), pm = prev.getUTCMonth() + 1
  const S = `"${DB_SCHEMA}"`
  const due = await sequelize.query<{ property_id: string; agent_id: string }>(`
    SELECT p.id AS property_id, p.agent_id
    FROM ${S}.properties p
    JOIN ${S}.agents a ON a.id = p.agent_id
    JOIN ${S}.users u ON u.id = a.user_id AND u.is_active = true
    WHERE p.is_active = true AND COALESCE(a.report_auto_send_day, 5) <= :day
      AND NOT EXISTS (SELECT 1 FROM ${S}.owner_reports r
                      WHERE r.property_id = p.id AND r.year = :py AND r.month = :pm AND r.sent_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM ${S}.kv_store k WHERE k.key = 'report-fail:' || p.id || ':' || :period AND (k.expires_at IS NULL OR k.expires_at > now()))
    ORDER BY p.created_at
    LIMIT 200`, { replacements: { day, py, pm, period: `${py}-${pm}` }, type: QueryTypes.SELECT })

  let reports = 0, failed = 0
  for (const row of due) {
    if (Date.now() - started > budgetMs) return { reports, failed, remaining: true }
    try {
      const report = await reportSvc.generate(row.agent_id, { propertyId: row.property_id, monthYear: `${py}-${pm}` })
      await reportSvc.sendToOwner(row.agent_id, report.id)
      reports++
    } catch (err) {
      failed++
      // Don't retry a failing property (e.g. owner without phone) until tomorrow
      await sequelize.query(
        `INSERT INTO ${S}.kv_store (key, value, expires_at) VALUES (:key, :msg, now() + interval '20 hours')
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at`,
        { replacements: { key: `report-fail:${row.property_id}:${py}-${pm}`, msg: String((err as Error).message).slice(0, 200) } })
      logger.warn(`[ReportCron] property ${row.property_id}: ${(err as Error).message}`)
    }
  }
  logger.info(`[ReportCron] ${reports} sent, ${failed} failed`)
  return { reports, failed, remaining: due.length === 200 }
}

/** In-process schedule for a long-running server (not used on Vercel). */
export function startReportCron(): void {
  cron.schedule('*/15 6-11 * * *', async () => {
    try { await runReports() } catch (err) { logger.error('[ReportCron] Fatal error:', err) }
  }, { timezone: 'Africa/Nairobi' })
}
