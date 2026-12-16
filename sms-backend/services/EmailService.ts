import axios from 'axios'
import nodemailer from 'nodemailer'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import { env } from '@config/env'
import { readSetting, writeSetting } from './settingsStore'
import { seal, open } from './secretBox'

/**
 * Email for the whole platform, set up once in the admin console.
 *
 *   smtp   — any professional mailbox (Google Workspace, Zoho, Microsoft 365,
 *            the host's mail server): host, port, username, password
 *   resend — an API key from resend.com
 *
 * Until it is set up, emails are skipped (and logged) — nothing fails because
 * of it: sign-up, password changes and payments all go ahead.
 */
export type EmailProvider = 'smtp' | 'resend'

interface Stored {
  provider?: EmailProvider
  host?: string
  port?: number
  secure?: boolean
  username?: string
  password?: string // sealed
  apiKey?: string // sealed
  fromName?: string
  fromAddress?: string
  replyTo?: string
  enabled?: boolean
  lastCheck?: { ok: boolean; at: string; message: string } | null
}

const KEY = 'email'
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

/** Addresses that must never get mail, e.g. the made-up ones tests use. */
function suppressed(to: string): boolean {
  const t = to.toLowerCase()
  return t.endsWith('@example.com') || t.endsWith('.example') || t.endsWith('.test') || t.endsWith('.invalid')
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

export interface Mail {
  to: string
  subject: string
  /** Paragraphs of plain text; the HTML version is built from them */
  lines: string[]
  button?: { label: string; url: string }
}

export class EmailService {
  async stored(): Promise<Stored> {
    return readSetting<Stored>(KEY) as Promise<Stored>
  }

  /** What the console shows: never the password or key. */
  async publicStatus() {
    const s = await this.stored()
    return {
      provider: s.provider ?? 'smtp',
      host: s.host ?? '',
      port: s.port ?? 587,
      secure: !!s.secure,
      username: s.username ?? '',
      fromName: s.fromName ?? env.brand.name,
      fromAddress: s.fromAddress ?? '',
      replyTo: s.replyTo ?? '',
      enabled: !!s.enabled,
      has: { password: !!s.password, apiKey: !!s.apiKey },
      lastCheck: s.lastCheck ?? null,
    }
  }

  /** Saves the settings, checks them by connecting, and switches email on. */
  async configure(input: Record<string, unknown>, userId: string) {
    const s = await this.stored()
    const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string).trim() : '')
    const provider: EmailProvider = input.provider === 'resend' ? 'resend' : 'smtp'
    const fromAddress = str('fromAddress').toLowerCase()
    if (!EMAIL_RE.test(fromAddress)) throw new AppError('Enter the address emails are sent from, e.g. no-reply@yourcompany.com', 400)
    const replyTo = str('replyTo').toLowerCase()
    if (replyTo && !EMAIL_RE.test(replyTo)) throw new AppError('The reply-to address is not a valid email', 400)
    const next: Stored = {
      ...s,
      provider,
      fromName: str('fromName').slice(0, 60) || env.brand.name,
      fromAddress,
      replyTo: replyTo || undefined,
      enabled: false,
    }
    if (provider === 'smtp') {
      const host = str('host').toLowerCase()
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) throw new AppError('Enter the mail server, e.g. smtp.gmail.com or smtp.zoho.com', 400)
      const port = Number(input.port ?? 587)
      if (![25, 465, 587, 2525].includes(port)) throw new AppError('The port is usually 587 (or 465)', 400)
      next.host = host
      next.port = port
      next.secure = port === 465
      next.username = str('username') || fromAddress
      if (str('password')) next.password = seal(str('password'))
      if (!next.password) throw new AppError('Enter the mailbox password (or app password)', 400)
    } else {
      if (str('apiKey')) next.apiKey = seal(str('apiKey'))
      if (!next.apiKey) throw new AppError('Enter the Resend API key', 400)
    }
    await writeSetting(KEY, next, userId)
    try {
      await this.verify(next)
    } catch (err) {
      const message = this.readable(err)
      await writeSetting(KEY, { ...next, lastCheck: { ok: false, at: new Date().toISOString(), message } }, userId)
      throw new AppError(`Could not connect: ${message}`, 400)
    }
    await writeSetting(KEY, { ...next, enabled: true, lastCheck: { ok: true, at: new Date().toISOString(), message: 'Connected — emails are on' } }, userId)
    logger.info(`Email configured (${provider}) by ${userId}`)
    return this.publicStatus()
  }

  async disable(userId: string) {
    const s = await this.stored()
    await writeSetting(KEY, { ...s, enabled: false, lastCheck: { ok: false, at: new Date().toISOString(), message: 'Emails switched off by an admin' } }, userId)
    return this.publicStatus()
  }

  private transport(s: Stored) {
    return nodemailer.createTransport({
      host: s.host, port: s.port ?? 587, secure: !!s.secure,
      auth: { user: s.username ?? s.fromAddress, pass: open(s.password) },
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
      requireTLS: !s.secure,
    })
  }

  private async verify(s: Stored): Promise<void> {
    if (s.provider === 'resend') {
      await axios.get('https://api.resend.com/domains', { headers: { Authorization: `Bearer ${open(s.apiKey)}` }, timeout: 10_000 })
      return
    }
    await this.transport(s).verify()
  }

  private readable(err: unknown): string {
    if (axios.isAxiosError(err)) {
      const d = err.response?.data as { message?: string } | undefined
      if (err.response?.status === 401 || err.response?.status === 403) return 'the API key was refused'
      return d?.message ?? err.message
    }
    const e = err as { code?: string; responseCode?: number; message?: string }
    if (e.code === 'EAUTH' || e.responseCode === 535) return 'the username or password was refused (some providers need an app password)'
    if (e.code === 'ETIMEDOUT' || e.code === 'ESOCKET' || e.code === 'ECONNECTION') return 'could not reach the mail server — check the server name and port'
    return (e.message ?? 'unknown error').slice(0, 200)
  }

  private html(m: Mail, brand: string): string {
    const p = m.lines.map((l) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#1f2329">${escape(l)}</p>`).join('')
    const btn = m.button
      ? `<p style="margin:22px 0"><a href="${escape(m.button.url)}" style="display:inline-block;background:#0e1013;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:12px 22px;border-radius:10px">${escape(m.button.label)}</a></p>`
      : ''
    return `<!doctype html><html><body style="margin:0;background:#f4f3ef;padding:24px 12px;font-family:Inter,Segoe UI,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden" cellpadding="0" cellspacing="0">
<tr><td style="background:#0e1013;padding:18px 24px;font-weight:800;letter-spacing:.06em;font-size:15px;color:#ffffff">FPESA <span style="color:#e6c65a">MARKETSYNC</span></td></tr>
<tr><td style="padding:26px 24px 10px">${p}${btn}</td></tr>
<tr><td style="padding:0 24px 22px;font-size:12.5px;color:#7a7d84">${escape(brand)}</td></tr>
</table></td></tr></table></body></html>`
  }

  /** Sends one email. Returns false (never throws) when email is off or fails. */
  async send(m: Mail): Promise<boolean> {
    const to = m.to.trim().toLowerCase()
    if (!EMAIL_RE.test(to)) return false
    if (suppressed(to)) { logger.info('Email skipped: test address'); return false }
    const s = await this.stored()
    if (!s.enabled || !s.fromAddress) { logger.info(`Email not sent (email is not set up): ${m.subject}`); return false }
    try {
      await this.deliver(s, m, to)
      return true
    } catch (err) {
      logger.warn(`Email "${m.subject}" to ${to} failed: ${this.readable(err)}`)
      return false
    }
  }

  /** Test from the console: throws with a readable reason. */
  async sendTest(to: string): Promise<void> {
    if (!EMAIL_RE.test(to.trim())) throw new AppError('Enter a valid email address to send the test to', 400)
    const s = await this.stored()
    if (!s.fromAddress) throw new AppError('Save the email settings first', 400)
    try {
      await this.deliver(s, {
        to, subject: 'FPESA MarketSync: test email',
        lines: ['This is a test from the FPESA MarketSync admin console.', 'If you can read this, emails to agents are working.'],
      }, to.trim().toLowerCase())
    } catch (err) {
      throw new AppError(`Not sent: ${this.readable(err)}`, 400)
    }
  }

  private async deliver(s: Stored, m: Mail, to: string): Promise<void> {
    const brand = `${env.brand.name} Solutions`
    const from = `${(s.fromName || env.brand.name).replace(/["<>]/g, '')} <${s.fromAddress}>`
    const text = [...m.lines, ...(m.button ? [`${m.button.label}: ${m.button.url}`] : []), '', brand].join('\n\n')
    const html = this.html(m, brand)
    if (s.provider === 'resend') {
      await axios.post('https://api.resend.com/emails', {
        from, to: [to], subject: m.subject, text, html, ...(s.replyTo ? { reply_to: s.replyTo } : {}),
      }, { headers: { Authorization: `Bearer ${open(s.apiKey)}` }, timeout: 15_000 })
      return
    }
    await this.transport(s).sendMail({ from, to, subject: m.subject, text, html, ...(s.replyTo ? { replyTo: s.replyTo } : {}) })
  }
}

export const email = new EmailService()
