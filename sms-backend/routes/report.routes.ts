import { Router } from 'express'
import {
  listReports, generateReport, sendReport, deleteReport,
  getReportDetails, getReportPdf,
} from '@controllers/ReportController'

const router = Router()

// Mounted behind authenticate + requireAgentAccount in app.ts
router.get('/', listReports)
router.post('/generate', generateReport)
router.get('/:id/details', getReportDetails)
router.get('/:id/pdf', getReportPdf)
router.post('/:id/send', sendReport)
router.delete('/:id', deleteReport)

export default router
