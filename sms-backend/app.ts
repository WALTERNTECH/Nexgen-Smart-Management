import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import morgan from 'morgan'
import cookieParser from 'cookie-parser'
import rateLimit from 'express-rate-limit'
import { PgRateStore } from '@config/rateStore'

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
import leaseRoutes from '@routes/lease.routes'
import leasePublicRoutes from '@routes/leasePublic'
import payPublicRoutes from '@routes/payPublic'
import { agentView } from '@middleware/agentView'
import { ownerStatementPage } from '@routes/ownerStatement'
import { getOwnerPortal } from '@controllers/ReportController'
import { mpesa } from '@services/MpesaService'
import { guide } from '@services/guide'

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

const corsCheck = cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true)
    } else {
      callback(new Error('Not allowed by CORS'))
    }
  },
  credentials: true,
})
// The lease signing and rent payment pages are served by this API and post back to it, so
// its requests carry this API's own origin: no cross-site check applies there.
app.use((req, res, next) => (/^\/(lease|pay)\//.test(req.path) ? next() : corsCheck(req, res, next)))

// ── Body parsing ─────────────────────────────────────────────────────────────
// Uploads (lease PDFs, tenant documents) are sent as base64 JSON: up to 3 MB files
app.use(['/api/leases/templates', '/api/tenants/:id/documents'], express.json({ limit: '4.4mb' }))
app.use(['/api/tenants/import', '/api/admin/platform/reconcile'], express.json({ limit: '4mb' }))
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
// The limits below guard sign-in and money settings. Their counts are kept in
// the database so they hold across every server instance; if the database
// cannot be reached the request goes ahead (the account lockout still applies).
const shared = (prefix: string) => ({ store: new PgRateStore(prefix), passOnStoreError: true, standardHeaders: true, legacyHeaders: false })
// Failed sign-ins only, per address and email
app.use(['/api/auth/login', '/api/admin-auth/login'], rateLimit({
  ...shared('login'),
  windowMs: 15 * 60 * 1000,
  max: 12,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `${req.ip}|${String(req.body?.email ?? '').toLowerCase()}`,
  message: { success: false, message: 'Too many failed sign-ins — wait 15 minutes and try again' },
}))
// …and per address across all emails, against someone trying many accounts
app.use(['/api/auth/login', '/api/admin-auth/login'], rateLimit({
  ...shared('login-ip'),
  windowMs: 15 * 60 * 1000, max: 60, skipSuccessfulRequests: true,
  message: { success: false, message: 'Too many failed sign-ins from this network — wait 15 minutes and try again' },
}))
// One-time codes: wrong guesses and re-sends, per address (each code also allows 5 tries only)
app.use('/api/auth/verify-code', rateLimit({
  ...shared('code'),
  windowMs: 15 * 60 * 1000, max: 40, skipSuccessfulRequests: true,
  message: { success: false, message: 'Too many wrong codes from this network — wait 15 minutes and try again' },
}))
app.use('/api/auth/resend-code', rateLimit({
  ...shared('code-send'),
  windowMs: 15 * 60 * 1000, max: 20,
  message: { success: false, message: 'Too many codes asked for — wait 15 minutes and try again' },
}))
app.use(['/api/auth/forgot-password', '/api/auth/reset-password'], rateLimit({
  ...shared('reset'),
  windowMs: 15 * 60 * 1000, max: 10,
  keyGenerator: (req) => `${req.ip}|${String(req.body?.identifier ?? '').toLowerCase()}`,
  message: { success: false, message: 'Too many attempts — wait 15 minutes and try again' },
}))
// The owner portal: wrong passwords, per number (from anywhere) and per network
app.use('/api/owner-auth/login', rateLimit({
  ...shared('owner-login'),
  windowMs: 15 * 60 * 1000, max: 12, skipSuccessfulRequests: true,
  keyGenerator: (req) => String(req.body?.phone ?? '').replace(/\D/g, '').slice(-9),
  message: { success: false, message: 'Too many wrong passwords. Wait 15 minutes and try again' },
}))
app.use(['/api/owner-auth/login', '/api/owner-auth/join', '/api/owner-auth/link', '/api/owner-auth/change-password'], rateLimit({
  ...shared('owner-ip'),
  windowMs: 15 * 60 * 1000, max: 40, skipSuccessfulRequests: true,
  message: { success: false, message: 'Too many attempts from this network. Wait 15 minutes and try again' },
}))
app.use('/api/owner-auth/forgot', rateLimit({
  ...shared('owner-forgot'),
  windowMs: 60 * 60 * 1000, max: 6,
  message: { success: false, message: 'Too many requests. Wait an hour, or ask your agent for a link' },
}))
app.use('/api/auth/register', rateLimit({
  ...shared('register'),
  windowMs: 60 * 60 * 1000, max: 20,
  message: { success: false, message: 'Too many sign-ups from this network — try again later' },
}))
// Password, email and payout-account changes: a stolen session cannot guess the password
app.use(['/api/auth/change-password', '/api/auth/change-email', '/api/auth/change-phone', '/api/agents/profile'], rateLimit({
  ...shared('sensitive'),
  windowMs: 15 * 60 * 1000, max: 20,
  skip: (req) => req.method === 'GET',
  keyGenerator: (req) => `${req.ip}|${req.headers.authorization?.slice(-24) ?? ''}`,
  message: { success: false, message: 'Too many changes — wait 15 minutes and try again' },
}))
// Admin actions that move money or change platform settings
app.use('/api/admin', rateLimit({
  ...shared('admin-write'),
  windowMs: 5 * 60 * 1000, max: 120,
  skip: (req) => req.method === 'GET',
  message: { success: false, message: 'Too many admin actions — wait a few minutes' },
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
app.use('/api', agentView) // the platform's own fee is only for the admin console
app.get('/api/meta/banks', (_req, res) => { res.json({ success: true, data: BANKS }) })
// What tenants pay to: the platform paybill (agents show it to tenants)
app.get('/api/meta/payments', authenticate, async (_req, res, next) => {
  try {
    const c = await mpesa.config()
    res.json({ success: true, data: { paybill: c.source === 'console' ? c.shortcode : null, live: c.live, environment: c.environment, stk: !!c.passkey } })
  } catch (err) { next(err) }
})
// The agents' guide (the same one the welcome email carries)
app.get('/api/meta/guide', authenticate, async (_req, res, next) => {
  try { res.json({ success: true, data: await guide() }) } catch (err) { next(err) }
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
app.use('/api/leases', authenticate, requireAgentAccount, leaseRoutes)
// The page tenants open from the lease SMS (public, secret link)
app.use('/lease', leasePublicRoutes)
app.use('/pay', payPublicRoutes) // the link in a rent reminder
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
