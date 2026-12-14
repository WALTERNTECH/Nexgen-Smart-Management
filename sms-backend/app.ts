import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import morgan from 'morgan'
import cookieParser from 'cookie-parser'
import rateLimit from 'express-rate-limit'

import { env } from '@config/env'
import { logger } from '@config/logger'
import { errorHandler, notFound } from '@middleware/errorHandler'

import authRoutes from '@routes/auth.routes'
import agentRoutes from '@routes/agent.routes'
import propertyRoutes from '@routes/property.routes'
import unitRoutes from '@routes/unit.routes'
import tenantRoutes from '@routes/tenant.routes'
import ownerRoutes from '@routes/owner.routes'
import paymentRoutes from '@routes/payment.routes'
import maintenanceRoutes from '@routes/maintenance.routes'
import reminderRoutes from '@routes/reminder.routes'
import reportRoutes from '@routes/report.routes'
import hooksRoutes from '@routes/hooks.routes'
import billingRoutes from '@routes/billing.routes'
import platformRoutes from '@routes/platform.routes'
import { authenticate } from '@middleware/authenticate'
import { requireAgentAccount } from '@middleware/role'
import { BANKS } from '@services/banks'
import adminRoutes from '@routes/admin.routes'
import rentRoutes from '@routes/rent.routes'
import tenantAuthRoutes from '@routes/tenantAuth.routes'
import ownerAuthRoutes from '@routes/ownerAuth.routes'
import healthRoutes from '@routes/health'
import cronRoutes from '@routes/cron.routes'
import { ownerStatementPage } from '@routes/ownerStatement'
import { getOwnerPortal } from '@controllers/ReportController'
import { mpesa } from '@services/MpesaService'

const app = express()
app.set('trust proxy', 1) // Vercel puts the client address in X-Forwarded-For

// ── Security ────────────────────────────────────────────────────────────────
app.use(helmet())
// FRONTEND_URL / ADMIN_URL / CORS_ORIGINS may each hold a comma-separated list
const allowedOrigins = [env.cors.frontendUrl, env.cors.adminUrl, process.env.CORS_ORIGINS ?? '']
  .flatMap(v => v.split(','))
  .map(v => v.trim().replace(/\/+$/, ''))
  .filter(Boolean)
  .concat(['http://localhost:5173', 'http://localhost:5174'])

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true)
    } else {
      callback(new Error('Not allowed by CORS'))
    }
  },
  credentials: true,
}))

// ── Body parsing ─────────────────────────────────────────────────────────────
app.use(express.json({ limit: '2mb' }))
app.use(express.urlencoded({ extended: true }))
app.use(cookieParser())

// ── Rate limiting ────────────────────────────────────────────────────────────
// Generous per-address ceiling: an office of agents shares one address.
app.use('/api', rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 1500,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path.startsWith('/cron'),
  message: { success: false, message: 'Too many requests — slow down' },
}))
// Failed sign-ins only, per address and email
app.use(['/api/auth/login', '/api/admin-auth/login'], rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 12,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `${req.ip}|${String(req.body?.email ?? '').toLowerCase()}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many failed sign-ins — wait 15 minutes and try again' },
}))
app.use('/api/auth/register', rateLimit({
  windowMs: 60 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Too many sign-ups from this network — try again later' },
}))


// ── HTTP logging ─────────────────────────────────────────────────────────────
app.use(morgan(env.app.isDev ? 'dev' : 'combined', {
  stream: { write: (msg) => logger.http(msg.trim()) },
}))

// ── Health check ─────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'sms-backend', timestamp: new Date().toISOString() })
})

app.use('/api/health', healthRoutes)

// Scheduled jobs (Bearer CRON_SECRET)
app.use('/api/cron', cronRoutes)

// ── API Routes ────────────────────────────────────────────────────────────────
app.get('/api/meta/banks', (_req, res) => { res.json({ success: true, data: BANKS }) })
// What tenants pay to: the platform paybill (agents show it to tenants)
app.get('/api/meta/payments', authenticate, async (_req, res, next) => {
  try {
    const c = await mpesa.config()
    res.json({ success: true, data: { paybill: c.source === 'console' ? c.shortcode : null, live: c.live, environment: c.environment, stk: !!c.passkey } })
  } catch (err) { next(err) }
})
app.use('/api/auth', authRoutes)
app.use('/api/agents', authenticate, requireAgentAccount, agentRoutes)
app.use('/api/properties', authenticate, requireAgentAccount, propertyRoutes)
app.use('/api/units', authenticate, requireAgentAccount, unitRoutes)
app.use('/api/tenants', authenticate, requireAgentAccount, tenantRoutes)
app.use('/api/tenant-auth', tenantAuthRoutes)
app.use('/api/owner-auth', ownerAuthRoutes)
app.use('/api/owners', authenticate, requireAgentAccount, ownerRoutes)
app.use('/api/payments', authenticate, requireAgentAccount, paymentRoutes)
app.use('/api/maintenance', authenticate, requireAgentAccount, maintenanceRoutes)
app.use('/api/reminders', authenticate, requireAgentAccount, reminderRoutes)
app.get('/api/reports/owner/:token', getOwnerPortal) // public, signed link
app.use('/api/reports', authenticate, requireAgentAccount, reportRoutes)

// Owner statement page — the link owners get by WhatsApp/SMS (public, token-gated)
app.get('/owner/report/:token', ownerStatementPage)

// Safaricom callbacks (token in the URL, see hooks.routes)
app.use('/hooks/pay/:token', hooksRoutes)
app.use('/api/billing', billingRoutes)
app.use('/api/admin/platform', platformRoutes)
app.use('/api/admin', adminRoutes)
app.use('/api', rentRoutes)

// ── 404 + Error handling ──────────────────────────────────────────────────────
app.use(notFound)
app.use(errorHandler)

export default app
