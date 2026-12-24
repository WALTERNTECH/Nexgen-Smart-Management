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
  /** Who hears about every new sign-up (comma separated). Empty: every super admin. */
  alertTo?: string
  /** Set when the mail server refuses fromAddress: the mailbox's own address is used instead */
  sendAs?: string
  enabled?: boolean
  lastCheck?: { ok: boolean; at: string; message: string } | null
}

const KEY = 'email'
/** Tests on a *_test copy of the database can catch emails on this computer instead of sending them. */
const RESEND = (/_test$/.test(process.env.DB_SCHEMA ?? '') && process.env.RESEND_API_URL) || 'https://api.resend.com'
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
  /** Shown by mail apps next to the subject; never in the body */
  preheader?: string
  /** Large headline above the paragraphs */
  heading?: string
  /** A one-time code, shown large under the paragraphs */
  code?: string
  /** Chapters of a guide: a numbered title, a sentence, then what to do */
  sections?: Array<{ title: string; text: string; points: string[] }>
  /** Numbered steps after the paragraphs */
  steps?: Array<{ title: string; text: string }>
  /** Label / value rows, e.g. sign-up details */
  facts?: Array<{ label: string; value: string }>
  /** Small print under the button */
  footnote?: string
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
      sendAs: s.sendAs ?? '',
      replyTo: s.replyTo ?? '',
      alertTo: s.alertTo ?? '',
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
    const alertTo = str('alertTo').toLowerCase().split(/[\s,;]+/).filter(Boolean)
    const badAlert = alertTo.find((a) => !EMAIL_RE.test(a))
    if (badAlert) throw new AppError(`"${badAlert}" is not a valid email for sign-up alerts`, 400)
    const next: Stored = {
      ...s,
      alertTo: alertTo.join(', ') || undefined,
      provider,
      fromName: str('fromName').slice(0, 60) || env.brand.name,
      fromAddress,
      replyTo: replyTo || undefined,
      enabled: false,
      sendAs: undefined, // new settings: the chosen address gets another chance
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
      await axios.get(`${RESEND}/domains`, { headers: { Authorization: `Bearer ${open(s.apiKey)}` }, timeout: 10_000 })
      return
    }
    await this.transport(s).verify()
  }

  /** Many mailboxes may only send as themselves (or an alias they own). */
  private senderRefused(err: unknown): boolean {
    const e = err as { responseCode?: number; message?: string }
    return (e?.responseCode ?? 0) >= 500 && /sender|not owned|not allowed to send|send as/i.test(e?.message ?? '')
      || /sender address rejected|not owned by user/i.test(e?.message ?? '')
  }

  private readable(err: unknown): string {
    if (this.senderRefused(err)) return 'the mail server does not let this mailbox send from that address'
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
    const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif"
    const pre = m.preheader
      ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${escape(m.preheader)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>`
      : ''
    const heading = m.heading
      ? `<h1 style="margin:0 0 18px;font-size:26px;line-height:1.25;font-weight:700;letter-spacing:-0.02em;color:#0e1013">${escape(m.heading)}</h1>`
      : ''
    const paras = m.lines.map((l) => `<p style="margin:0 0 14px;font-size:15.5px;line-height:1.6;color:#3a3f47">${escape(l)}</p>`).join('')
    const steps = m.steps?.length
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:10px 0 6px">${m.steps.map((st, i) => `
<tr><td valign="top" style="width:36px;padding:0 0 16px"><div style="width:26px;height:26px;border-radius:13px;background:#0e1013;color:#e6c65a;font-size:13px;font-weight:700;line-height:26px;text-align:center">${i + 1}</div></td>
<td valign="top" style="padding:2px 0 16px"><div style="font-size:15px;font-weight:600;color:#0e1013">${escape(st.title)}</div><div style="font-size:14px;line-height:1.55;color:#5b6069;margin-top:2px">${escape(st.text)}</div></td></tr>`).join('')}</table>`
      : ''
    const facts = m.facts?.length
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 18px;border:1px solid #ecebe6;border-radius:12px;border-collapse:separate">${m.facts.map((fct, i) => `
<tr><td style="padding:11px 14px;font-size:13px;color:#7a7d84;width:38%;${i ? 'border-top:1px solid #ecebe6;' : ''}">${escape(fct.label)}</td><td style="padding:11px 14px;font-size:14px;color:#0e1013;font-weight:600;${i ? 'border-top:1px solid #ecebe6;' : ''}">${escape(fct.value)}</td></tr>`).join('')}</table>`
      : ''
    const code = m.code
      ? `<div style="margin:6px 0 18px;padding:18px 12px;border-radius:14px;background:#f4f3ef;text-align:center;font-family:Consolas,Menlo,monospace;font-size:34px;font-weight:700;letter-spacing:.28em;color:#0e1013">${escape(m.code)}</div>`
      : ''
    const sections = (m.sections ?? []).map((sec, i) => `
<div style="border-top:1px solid #ecebe6;margin:20px 0 0;padding:20px 0 0"><div style="font-size:12px;font-weight:700;letter-spacing:.08em;color:#b8912a">STEP ${i + 1}</div>
<div style="font-size:18px;font-weight:700;color:#0e1013;margin:3px 0 6px">${escape(sec.title)}</div>
<div style="font-size:14.5px;line-height:1.6;color:#3a3f47">${escape(sec.text)}</div>
<ul style="margin:10px 0 0;padding:0 0 0 20px">${sec.points.map((pt) => `<li style="font-size:14px;line-height:1.55;color:#3a3f47;margin:0 0 6px">${escape(pt)}</li>`).join('')}</ul></div>`).join('')
    const btn = m.button
      ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 8px"><tr><td style="border-radius:10px;background:#0e1013"><a href="${escape(m.button.url)}" style="display:inline-block;padding:13px 24px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px">${escape(m.button.label)}</a></td></tr></table>`
      : ''
    const foot = m.footnote ? `<p style="margin:14px 0 0;font-size:12.5px;line-height:1.55;color:#8a8d93">${escape(m.footnote)}</p>` : ''
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escape(m.subject)}</title></head>
<body style="margin:0;padding:0;background:#f4f3ef;font-family:${font}">${pre}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f3ef"><tr><td align="center" style="padding:32px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px">
<tr><td style="padding:0 6px 18px;font-size:14px;font-weight:800;letter-spacing:.08em;color:#0e1013">FPESA <span style="color:#b8912a">MARKETSYNC</span></td></tr>
<tr><td style="background:#ffffff;border-radius:18px;padding:34px 32px 28px;border:1px solid #ecebe6">${heading}${paras}${code}${steps}${facts}${btn}${sections}${foot}</td></tr>
<tr><td style="padding:20px 6px 0;font-size:12px;line-height:1.6;color:#8a8d93">${escape(brand)} · Nairobi, Kenya<br>Property management, made seamless.</td></tr>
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

  /** Who gets sign-up alerts: the saved list, else every active super admin. */
  async alertRecipients(): Promise<string[]> {
    const s = await this.stored()
    const saved = String(s.alertTo ?? '').split(/[\s,;]+/).filter((a) => EMAIL_RE.test(a))
    if (saved.length) return saved
    const { User } = await import('@models/index')
    const admins = await User.findAll({ where: { role: 'super_admin', is_active: true }, attributes: ['email'] })
    return admins.map((u) => String(u.email ?? '').toLowerCase()).filter((a) => EMAIL_RE.test(a) && !suppressed(a))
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
    const name = (s.fromName || env.brand.name).replace(/["<>]/g, '')
    const from = `${name} <${s.sendAs || s.fromAddress}>`
    const text = [
      ...(m.heading ? [m.heading] : []),
      ...m.lines,
      ...(m.code ? [m.code] : []),
      ...(m.steps ?? []).map((st, i) => `${i + 1}. ${st.title} — ${st.text}`),
      ...(m.facts?.length ? [m.facts.map((f) => `${f.label}: ${f.value}`).join('\n')] : []),
      ...(m.button ? [`${m.button.label}: ${m.button.url}`] : []),
      ...(m.sections ?? []).map((sec, i) => [`STEP ${i + 1}: ${sec.title.toUpperCase()}`, sec.text, ...sec.points.map((pt) => `- ${pt}`)].join('\n')),
      ...(m.footnote ? [m.footnote] : []),
      '', brand,
    ].join('\n\n')
    const html = this.html(m, brand)
    if (s.provider === 'resend') {
      await axios.post(`${RESEND}/emails`, {
        from, to: [to], subject: m.subject, text, html, ...(s.replyTo ? { reply_to: s.replyTo } : {}),
      }, { headers: { Authorization: `Bearer ${open(s.apiKey)}` }, timeout: 15_000 })
      return
    }
    const message = { from, to, subject: m.subject, text, html, ...(s.replyTo ? { replyTo: s.replyTo } : {}) }
    try {
      await this.transport(s).sendMail(message)
    } catch (err) {
      const own = (s.username ?? '').toLowerCase()
      if (!this.senderRefused(err) || !EMAIL_RE.test(own) || own === (s.sendAs || s.fromAddress)) throw err
      await this.transport(s).sendMail({ ...message, from: `${name} <${own}>` })
      // Remember it, so the next email goes out at the first try
      logger.warn('The mail server refuses the chosen sender address; emails now go out from the mailbox itself')
      await writeSetting(KEY, { ...(await this.stored()), sendAs: own }, null).catch(() => undefined)
    }
  }
}

export const email = new EmailService()
