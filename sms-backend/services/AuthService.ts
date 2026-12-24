import bcrypt from 'bcrypt'
import jwt from 'jsonwebtoken'
import { User, Agent } from '@models/index'
import { UserRole } from '@models/User'
import { env } from '@config/env'
import { logger } from '@config/logger'
import { AppError } from '@middleware/errorHandler'
import { redisSet, redisGet, redisDel, redisIncr, redisSetJson, redisGetJson } from '@config/redis'
import { LoginResult, CodeRequired, RegisterDto, JwtPayload } from '@shared-types/auth.types'
import { requireKePhone, toKePhone } from './phone'
import crypto from 'crypto'
import { NotificationService } from './NotificationService'
import { bankByCode, checkPayoutAccount } from './banks'
import { sequelize } from '@config/db'
import { email as mailer } from './EmailService'
import { forgetActiveStatus } from '@middleware/authenticate'
import { guideSections } from './guide'

const SALT_ROUNDS = 12
const REFRESH_TTL = 30 * 24 * 60 * 60 // 30 days in seconds

const ADMIN_ROLES = ['admin', 'super_admin']
/** Wrong passwords in a row before the account locks, and for how long */
const MAX_FAILED = 6
const LOCK_MINUTES = 15
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

/** Sign-in and sign-up codes: how long one works, how often it can be tried and sent */
const CODE_MINUTES = 10
const TICKET_SECONDS = 60 * 60
const CODE_TRIES = 5
const RESEND_WAIT = 45
const CODES_PER_HOUR = 10

/** Checked sign-up details, waiting for the emailed code before the account exists */
interface PendingSignup {
  email: string; password_hash: string; full_name: string; phone: string
  business_name: string; office_location: string | null; id_number: string | null; kra_pin: string | null
  payout_bank: string; payout_paybill: string; payout_account: string; payout_account_name: string
}

interface CodeTicket {
  kind: 'login' | 'register' | 'email'
  /** Address the code goes to */
  to: string
  phone: string | null
  hash: string
  expires: number
  userId?: string
  /** The user's token_version when the password was checked: a password change since then cancels it */
  tv?: number
  signup?: PendingSignup
}

const hintEmail = (address: string) => { const [name, domain] = address.split('@'); return `${name.slice(0, 2)}•••@${domain}` }
const testCodes = () => process.env.EXPOSE_RESET_CODE === '1' && /_test$/.test(process.env.DB_SCHEMA ?? '')

function signAccess(payload: Omit<JwtPayload, 'iat' | 'exp'>): string {
  // Admin sessions are shorter: an admin can move platform money settings
  const expiresIn = ADMIN_ROLES.includes(String(payload.role)) ? '12h' : env.jwt.expiresIn
  return jwt.sign(payload as object, env.jwt.secret, {
    expiresIn: expiresIn as jwt.SignOptions['expiresIn'],
  })
}

export function appUrl(role: string): string {
  return (ADMIN_ROLES.includes(role) ? env.cors.adminUrl : env.cors.frontendUrl).split(',')[0].trim().replace(/\/+$/, '')
}

function signRefresh(userId: string): string {
  return jwt.sign({ id: userId }, env.jwt.refreshSecret, {
    expiresIn: env.jwt.refreshExpiresIn as jwt.SignOptions['expiresIn'],
  })
}

function refreshKey(userId: string): string {
  return `auth:refresh:${userId}`
}

export class AuthService {

  // ── One-time codes ─────────────────────────────────────────────────────

  private ticketKey(ticket: unknown): string {
    return `signin:${crypto.createHash('sha256').update(String(ticket ?? '')).digest('hex')}`
  }

  /** Sends a code by email, or by text when asked to or when the email cannot go out. */
  private async deliverCode(t: Omit<CodeTicket, 'hash' | 'expires'>, code: string, preferText: boolean): Promise<'email' | 'sms' | null> {
    const what = t.kind === 'login' ? 'sign-in' : t.kind === 'register' ? 'sign-up' : 'email confirmation'
    if (!preferText && await mailer.send({
      to: t.to,
      subject: `${code} is your ${env.brand.name} ${what} code`,
      preheader: `It works for ${CODE_MINUTES} minutes.`,
      heading: t.kind === 'login' ? 'Your sign-in code' : 'Confirm your email',
      lines: [t.kind === 'login' ? `Enter this code to finish signing in to ${env.brand.name}.`
        : t.kind === 'register' ? 'Enter this code to finish creating your account.'
        : 'Enter this code to make this your sign-in email.'],
      code,
      footnote: `The code works for ${CODE_MINUTES} minutes. Never share it: FPESA MarketSync staff will not ask you for it. ${t.kind === 'login'
        ? 'If you are not signing in right now, someone knows your password, so change it.'
        : 'If this was not you, ignore this email and nothing will change.'}`,
    })) return 'email'
    // A new sign-in address must prove itself: a text would not do that
    if (!t.phone || t.kind === 'email') return null
    try {
      await new NotificationService().sendSms(t.phone, `${code} is your FPESA MarketSync ${what} code. It works for ${CODE_MINUTES} minutes. Do not share it with anyone.`)
      return 'sms'
    } catch (err) {
      logger.warn(`Code by SMS not sent: ${(err as Error).message}`)
      return null
    }
  }

  /**
   * Starts a code check. Returns null when the code could not be delivered by
   * any route, and the caller decides what that means.
   */
  private async startCode(t: Omit<CodeTicket, 'hash' | 'expires'>, opts: { ticket?: string; text?: boolean } = {}): Promise<CodeRequired | null> {
    const sent = await redisIncr(`signin-sent:${t.userId ?? t.to}`, 3600)
    if (sent > CODES_PER_HOUR) throw new AppError('Too many codes were asked for. Wait an hour and try again.', 429)
    const ticket = opts.ticket ?? crypto.randomBytes(24).toString('base64url')
    const key = this.ticketKey(ticket)
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0')
    const via = await this.deliverCode(t, code, !!opts.text)
    if (!via && !testCodes()) return null
    await redisSetJson<CodeTicket>(key, { ...t, hash: this.codeHash(key, code), expires: Date.now() + CODE_MINUTES * 60_000 }, TICKET_SECONDS)
    await redisDel(`${key}:tries`)
    await redisSet(`${key}:wait`, '1', RESEND_WAIT)
    logger.info(`One-time code sent — ${t.kind}${t.userId ? `, userId: ${t.userId}` : ''}, by ${via ?? 'nothing (test)'}`)
    return {
      codeRequired: true, ticket, via: via ?? 'email',
      sentTo: via === 'sms' ? `the phone ending ${String(t.phone).slice(-3)}` : hintEmail(t.to),
      canText: t.kind === 'login' && !!t.phone && via !== 'sms',
      expiresInMinutes: CODE_MINUTES,
      ...(testCodes() ? { devCode: code } : {}),
    }
  }

  private async openTicket(ticket: unknown): Promise<{ key: string; t: CodeTicket }> {
    const key = this.ticketKey(ticket)
    const t = await redisGetJson<CodeTicket>(key)
    if (!t) throw new AppError('This took too long. Start again.', 400, 'CODE_RESTART')
    return { key, t }
  }

  /** Another code for the same sign-in or sign-up; `text` sends it by SMS instead. */
  async resendCode(ticket: unknown, text: unknown): Promise<CodeRequired> {
    const { key, t } = await this.openTicket(ticket)
    if (await redisGet(`${key}:wait`)) throw new AppError('A code was just sent. Wait a moment before asking for another.', 429)
    const { hash: _h, expires: _e, ...rest } = t
    const next = await this.startCode(rest, { ticket: String(ticket), text: text === true && t.kind === 'login' && !!t.phone })
    if (!next) throw new AppError('The code could not be sent. Try again in a few minutes.', 503)
    return next
  }

  /** The code itself: finishes the sign-in, creates the account, or switches the email. */
  async verifyCode(ticket: unknown, code: unknown): Promise<LoginResult> {
    const { key, t } = await this.openTicket(ticket)
    if (t.expires < Date.now()) throw new AppError('That code has expired. Send a new one.', 400)
    // Counted before checking, so parallel guesses cannot get extra tries
    const tries = await redisIncr(`${key}:tries`, TICKET_SECONDS)
    const given = Buffer.from(this.codeHash(key, String(code ?? '').replace(/\D/g, '')))
    const ok = tries <= CODE_TRIES && crypto.timingSafeEqual(given, Buffer.from(t.hash))
    if (!ok) {
      const left = CODE_TRIES - tries
      if (left > 0) throw new AppError(`That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.`, 400)
      await redisDel(key)
      if (t.kind === 'login' && tries === CODE_TRIES) {
        logger.warn(`Sign-in stopped after ${CODE_TRIES} wrong codes — userId: ${t.userId}`)
        await mailer.send({
          to: t.to, subject: `${env.brand.name}: someone tried to sign in to your account`,
          lines: [`Someone entered your password correctly, then the wrong sign-in code ${CODE_TRIES} times. They were not let in.`, 'If this was not you, change your password now.'],
          button: { label: 'Reset your password', url: `${appUrl('agent')}/forgot-password` },
        })
      }
      throw new AppError('Too many wrong codes. Start again.', 400, 'CODE_RESTART')
    }
    await redisDel(key)
    if (t.kind === 'register') return this.createAccount(t.signup!)

    const user = await User.findByPk(t.userId, { include: [{ model: Agent, as: 'agent' }] })
    if (!user || !user.is_active) throw new AppError('Account deactivated — contact support', 403, 'CODE_RESTART')
    if ((user.token_version ?? 0) !== t.tv) throw new AppError('Your sign-in details changed. Sign in again.', 401, 'CODE_RESTART')
    return t.kind === 'email' ? this.applyEmail(user, t.to) : this.finishLogin(user)
  }

  private async finishLogin(user: User): Promise<LoginResult> {
    await user.update({ last_login_at: new Date() })
    logger.info(`Login — userId: ${user.id}`)
    return this._buildLoginResult(user, (user.agent as Agent | undefined)?.id)
  }

  // ── Sign-up ────────────────────────────────────────────────────────────

  /**
   * Checks the sign-up details and emails a code. The account is created only
   * once the code is entered, so every account has an email that works. While
   * email is switched off the account is created straight away.
   */
  async register(dto: RegisterDto): Promise<LoginResult | CodeRequired> {
    const email = dto.email.toLowerCase().trim()
    const phone = requireKePhone(dto.phone)
    const bank = bankByCode(dto.payoutBank)
    const paybill = bank?.paybill ?? (dto.payoutPaybill ?? '').trim()
    if (!/^\d{5,7}$/.test(paybill) && paybill !== 'MPESA') throw new AppError('Choose your bank, or enter its paybill number', 400)
    const payoutAccount = checkPayoutAccount(dto.payoutAccount, paybill)

    const existing = await User.findOne({ where: { email } })
    if (existing) throw new AppError('An account with this email already exists — sign in instead', 409)

    const password_hash = await bcrypt.hash(dto.password, SALT_ROUNDS)
    const signup: PendingSignup = {
      email, password_hash, phone,
      full_name: `${dto.firstName.trim()} ${dto.lastName.trim()}`,
      business_name: dto.businessName.trim(),
      office_location: dto.officeLocation?.trim() || null,
      id_number: dto.idNumber?.trim() || null,
      kra_pin: dto.kraPin?.trim().toUpperCase() || null,
      payout_bank: bank?.code ?? 'other',
      payout_paybill: paybill,
      payout_account: payoutAccount,
      payout_account_name: dto.payoutAccountName.trim(),
    }
    if (!(await mailer.stored()).enabled) return this.createAccount(signup)
    const step = await this.startCode({ kind: 'register', to: email, phone, signup })
    if (!step) throw new AppError(`We could not send a code to ${email}. Check the address and try again.`, 503)
    return step
  }

  private async createAccount(s: PendingSignup): Promise<LoginResult> {
    const taken = () => new AppError('An account with this email already exists — sign in instead', 409, 'CODE_RESTART')
    if (await User.findOne({ where: { email: s.email } })) throw taken()
    const { user, agent } = await sequelize.transaction(async (transaction) => {
      const { email, password_hash, full_name, phone, ...agency } = s
      const user = await User.create({ email, password_hash, full_name, phone, role: UserRole.AGENT, is_active: true, last_login_at: new Date() }, { transaction })
      const agent = await Agent.create({ user_id: user.id, ...agency }, { transaction })
      return { user, agent }
    }).catch((err: Error) => { throw err.name === 'SequelizeUniqueConstraintError' ? taken() : err })
    logger.info(`New agent registered — userId: ${user.id}, agentId: ${agent.id}`)
    const [first] = s.full_name.split(' ')
    const { payout_paybill: paybill, payout_account: payoutAccount, phone } = s
    const bankName = bankByCode(s.payout_bank)?.name ?? 'your bank'
    const appLink = appUrl('agent')
    const nairobi = new Intl.DateTimeFormat('en-KE', { timeZone: 'Africa/Nairobi', dateStyle: 'medium', timeStyle: 'short' }).format(new Date())
    // Both go out together; neither can stop the sign-up.
    await Promise.allSettled([
      mailer.send({
        to: user.email,
        subject: `Welcome to ${env.brand.name}, ${first}`,
        preheader: `${agent.business_name} is set up. Every rent payment is now matched to its unit automatically.`,
        heading: `Welcome aboard, ${first}.`,
        lines: [
          `${agent.business_name} is set up on ${env.brand.name}. Every rent payment that comes through the paybill is matched to the right unit, tenant and landlord, and marked paid, without anyone reconciling by hand.`,
          'Below is the full guide, from adding your first property to sending landlords their statements. Follow it in order and you will be collecting rent today. Keep this email: the same guide is in the app under Help.',
        ],
        sections: await guideSections(),
        facts: [
          { label: 'Sign-in email', value: user.email },
          { label: 'Payouts go to', value: paybill === 'MPESA' ? `M-Pesa · number ending ${String(payoutAccount).slice(-3)}` : `${bankName} · account ending ${String(payoutAccount).slice(-4)}` },
          { label: 'Pricing', value: 'Manage everything for free. 0.5% only on rent paid through the paybill.' },
        ],
        button: { label: 'Open your dashboard', url: appLink },
        footnote: 'You are receiving this because an account was created with this address. If it was not you, reply to this email and we will close it.',
      }),
      this.signupAlert({ name: s.full_name, business: agent.business_name, email: user.email, phone, office: agent.office_location, bank: bankName, account: String(payoutAccount), when: nairobi, kra: !!agent.kra_pin, idNumber: !!agent.id_number }),
    ])
    return this._buildLoginResult(user, agent.id)
  }

  /** Tells the operators about every new agent, with the details they need to follow up. */
  private async signupAlert(d: { name: string; business: string; email: string; phone: string; office: string | null; bank: string; account: string; when: string; kra: boolean; idNumber: boolean }): Promise<void> {
    const to = await mailer.alertRecipients().catch(() => [] as string[])
    const total = await Agent.count().catch(() => null)
    await Promise.allSettled(to.map((address) => mailer.send({
      to: address,
      subject: `New sign-up: ${d.business}`,
      preheader: `${d.name} just created an agent account.`,
      heading: 'A new agency signed up',
      lines: [`${d.name} created an account for ${d.business}${total ? `. That makes ${total} agencies on the platform` : ''}.`],
      facts: [
        { label: 'Agency', value: d.business },
        { label: 'Name', value: d.name },
        { label: 'Email', value: d.email },
        { label: 'Phone', value: d.phone },
        ...(d.office ? [{ label: 'Office', value: d.office }] : []),
        { label: 'Payout bank', value: `${d.bank} · ending ${d.account.slice(-4)}` },
        { label: 'ID number / KRA PIN', value: `${d.idNumber ? 'given' : 'not given'} / ${d.kra ? 'given' : 'not given'}` },
        { label: 'Signed up', value: `${d.when} (Nairobi)` },
      ],
      button: { label: 'Open agents', url: `${appUrl(UserRole.SUPER_ADMIN)}/agents` },
      footnote: 'Sent to the sign-up alert addresses set in Email settings (or every super admin when none are set).',
    })))
  }

  async login(rawEmail: string, password: string): Promise<LoginResult | CodeRequired> {
    // PRD 3.10 fix: normalise email before any comparison
    const email = rawEmail.toLowerCase().trim()
    const user = await User.findOne({
      where: { email: email.toLowerCase().trim() },
      include: [{ model: Agent, as: 'agent' }],
    })

    if (user?.locked_until && user.locked_until.getTime() > Date.now()) {
      const mins = Math.max(1, Math.ceil((user.locked_until.getTime() - Date.now()) / 60_000))
      throw new AppError(`Too many wrong passwords. For your security this account is locked — try again in ${mins} minute${mins === 1 ? '' : 's'}, or reset your password.`, 429)
    }

    // Timing-safe: always run bcrypt even if user not found
    const hash = user?.password_hash ?? '$2b$12$invalidhashfortimingsafety000000000000000000000'
    const valid = await bcrypt.compare(password, hash)

    if (user && !valid) {
      const failed = (user.failed_logins ?? 0) + 1
      const lock = failed >= MAX_FAILED
      await user.update({ failed_logins: lock ? 0 : failed, locked_until: lock ? new Date(Date.now() + LOCK_MINUTES * 60_000) : user.locked_until })
      if (lock) {
        logger.warn(`Account locked after ${MAX_FAILED} wrong passwords — userId: ${user.id}`)
        void mailer.send({
          to: user.email, subject: `${env.brand.name}: your account was locked`,
          lines: [`Someone entered the wrong password ${MAX_FAILED} times for this account, so it is locked for ${LOCK_MINUTES} minutes.`, 'If this was not you, reset your password as soon as the lock ends.'],
        })
      }
    }
    if (!user || !valid) throw new AppError('Invalid email or password', 401)
    if (!user.is_active) throw new AppError('Account deactivated — contact support', 403)

    if (user.failed_logins || user.locked_until) await user.update({ failed_logins: 0, locked_until: null })
    if (!(await mailer.stored()).enabled) return this.finishLogin(user)
    const step = await this.startCode({ kind: 'login', to: user.email, phone: user.phone ?? null, userId: user.id, tv: user.token_version ?? 0 })
    if (step) return step
    // Only a super admin can repair the email settings, so a broken mailbox must not lock them out
    if (String(user.role) === UserRole.SUPER_ADMIN) {
      logger.error(`Sign-in code could not be sent; super admin let in on the password alone — userId: ${user.id}`)
      return this.finishLogin(user)
    }
    throw new AppError('Your password is right, but we could not send your sign-in code. Try again in a few minutes.', 503)
  }

  async refresh(refreshToken: string): Promise<{ accessToken: string }> {
    let payload: { id: string }
    try {
      payload = jwt.verify(refreshToken, env.jwt.refreshSecret) as { id: string }
    } catch {
      throw new AppError('Invalid or expired refresh token', 401)
    }

    const stored = await redisGet(refreshKey(payload.id))
    if (!stored || stored !== refreshToken) {
      throw new AppError('Refresh token revoked — please login again', 401)
    }

    const user = await User.findByPk(payload.id, {
      include: [{ model: Agent, as: 'agent' }],
    })
    if (!user || !user.is_active) throw new AppError('User not found or deactivated', 401)

    const agent = user.agent as Agent | undefined
    const accessToken = signAccess({
      id: user.id,
      agentId: agent?.id,
      role: user.role as unknown as import('@shared-types/auth.types').UserRole,
      email: user.email,
      tv: user.token_version ?? 0,
    })

    return { accessToken }
  }

  async logout(userId: string): Promise<void> {
    await redisDel(refreshKey(userId))
    logger.info(`Logout — userId: ${userId}`)
  }

  async getMe(userId: string): Promise<unknown> {
    const user = await User.findByPk(userId, {
      include: [{ model: Agent, as: 'agent' }],
    })
    if (!user) throw new AppError('User not found', 404)
    return user.toJSON()
  }

  /**
   * Changes the password. Every other sign-in (other phones, other browsers)
   * stops working; this one gets fresh tokens so it carries on.
   */
  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<LoginResult> {
    const user = await User.findByPk(userId, { include: [{ model: Agent, as: 'agent' }] })
    if (!user) throw new AppError('User not found', 404)

    // First change after a temporary password: the session already proves it, so it is not asked again
    if (!user.must_change_password) {
      const typed = String(currentPassword ?? '')
      // Spaces picked up when copying the password are ignored
      const valid = (await bcrypt.compare(typed, user.password_hash)) || (typed.trim() !== typed && await bcrypt.compare(typed.trim(), user.password_hash))
      if (!valid) throw new AppError('Current password is incorrect — it is the one you signed in with. Forgot it? Sign out and choose "Forgot password".', 400)
    }

    if (newPassword.length < 8) throw new AppError('New password must be at least 8 characters', 400)
    if (await bcrypt.compare(newPassword, user.password_hash)) throw new AppError('Choose a password different from the current one', 400)

    const password_hash = await bcrypt.hash(newPassword, SALT_ROUNDS)
    await user.update({ password_hash, must_change_password: false, token_version: (user.token_version ?? 0) + 1 })
    forgetActiveStatus(user.id)
    await redisDel(refreshKey(userId))
    logger.info(`Password changed — userId: ${userId}`)
    await mailer.send({
      to: user.email, subject: `${env.brand.name}: your password was changed`,
      lines: ['The password for your account was just changed, and every other device was signed out.', 'If you did not do this, reset your password now and contact the FPESA MarketSync administrator.'],
    })
    return this._buildLoginResult(user, (user.agent as Agent | undefined)?.id)
  }

  /**
   * Changes the sign-in email after checking the password. The new address
   * must first enter a code sent to it: sign-in codes go there from now on, so
   * a typing mistake would lock the person out.
   */
  async changeEmail(userId: string, password: string, rawEmail: string): Promise<LoginResult | CodeRequired> {
    const next = String(rawEmail ?? '').trim().toLowerCase()
    if (!EMAIL_RE.test(next) || next.length > 160) throw new AppError('Enter a valid email address', 400)
    const user = await User.findByPk(userId, { include: [{ model: Agent, as: 'agent' }] })
    if (!user) throw new AppError('User not found', 404)
    if (!(await bcrypt.compare(String(password ?? ''), user.password_hash))) throw new AppError('Your password is not right', 400)
    if (next === user.email) throw new AppError('That is already your email', 400)
    if (await User.findOne({ where: { email: next } })) throw new AppError('Another account already uses that email', 409)
    if (!(await mailer.stored()).enabled) return this.applyEmail(user, next)
    const step = await this.startCode({ kind: 'email', to: next, phone: null, userId: user.id, tv: user.token_version ?? 0 })
    if (!step) throw new AppError(`We could not send a code to ${next}. Check the address and try again.`, 503)
    return step
  }

  /** The phone that gets codes by text when an email does not arrive. */
  async changePhone(userId: string, password: unknown, rawPhone: unknown): Promise<{ phone: string }> {
    const phone = requireKePhone(String(rawPhone ?? ''))
    const user = await this.confirmPassword(userId, password)
    const old = user.phone
    if (old === phone) return { phone }
    await user.update({ phone })
    logger.info(`Phone changed — userId: ${userId}`)
    await mailer.send({
      to: user.email, subject: `${env.brand.name}: your phone number was changed`,
      lines: [`Sign-in and reset codes can now be sent to the phone ending ${phone.slice(-3)}.`, 'If you did not do this, change your password now.'],
    })
    return { phone }
  }

  /** Makes a confirmed address the sign-in email. Both addresses are told. */
  private async applyEmail(user: User, next: string): Promise<LoginResult> {
    const userId = user.id
    if (await User.findOne({ where: { email: next } })) throw new AppError('Another account already uses that email', 409, 'CODE_RESTART')
    const old = user.email
    await user.update({ email: next, token_version: (user.token_version ?? 0) + 1 })
    forgetActiveStatus(user.id)
    await redisDel(refreshKey(userId))
    logger.info(`Email changed — userId: ${userId}`)
    await mailer.send({
      to: old, subject: `${env.brand.name}: your sign-in email was changed`,
      lines: [`The sign-in email for your account was changed to ${next}. From now on you sign in with that address.`, 'If you did not do this, contact the FPESA MarketSync administrator straight away.'],
    })
    await mailer.send({
      to: next, subject: `${env.brand.name}: this is now your sign-in email`,
      lines: ['You will now sign in to FPESA MarketSync with this email address.'],
      button: { label: 'Open FPESA MarketSync', url: appUrl(String(user.role)) },
    })
    return this._buildLoginResult(user, (user.agent as Agent | undefined)?.id)
  }

  /** Checks a password for a sensitive change (e.g. the payout bank account). */
  async confirmPassword(userId: string, password: unknown): Promise<User> {
    const user = await User.findByPk(userId)
    if (!user) throw new AppError('User not found', 404)
    if (!(await bcrypt.compare(String(password ?? ''), user.password_hash))) {
      throw new AppError('Enter your current password to confirm this change', 400)
    }
    return user
  }

  // ── Forgotten password: a 6-digit code by SMS ──────────────────────────

  private async findForReset(identifier: unknown): Promise<User | null> {
    const raw = String(identifier ?? '').trim()
    if (!raw) throw new AppError('Enter your email or phone number', 400)
    if (raw.includes('@')) return User.findOne({ where: { email: raw.toLowerCase() } })
    const phone = toKePhone(raw)
    if (!phone) throw new AppError('Enter your email, or a Kenyan phone number', 400)
    return User.findOne({ where: { phone }, order: [['created_at', 'ASC']] })
  }

  /** Sends a reset code by SMS and email. Valid 15 minutes, 5 tries. */
  async forgotPassword(identifier: unknown): Promise<{ phoneHint: string; emailHint?: string; devCode?: string }> {
    const user = await this.findForReset(identifier)
    if (!user) throw new AppError('No account found with that email or phone number', 404)
    if (!user.is_active) throw new AppError('This account is deactivated — contact FPESA MarketSync support', 403)
    const emailOn = !!(await mailer.stored()).enabled
    if (!user.phone && !emailOn) throw new AppError('This account has no phone number. Ask the FPESA MarketSync administrator to reset your password.', 400)
    if (await redisGet(`pwreset-wait:${user.id}`)) throw new AppError('A code was just sent. Wait a minute before asking for another.', 429)
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0')
    await redisSet(`pwreset:${user.id}`, JSON.stringify({ hash: this.codeHash(user.id, code) }), 15 * 60)
    await redisDel(`pwreset:${user.id}:tries`)
    await redisSet(`pwreset-wait:${user.id}`, '1', 60)
    let texted = false
    if (user.phone) {
      try {
        await new NotificationService().sendSms(user.phone, `Your FPESA MarketSync password reset code is ${code}. It expires in 15 minutes. If you did not ask for this, ignore this message.`)
        texted = true
      } catch (err) {
        if (!emailOn) throw err
      }
    }
    const mailed = await mailer.send({
      to: user.email, subject: `${env.brand.name}: your password reset code is ${code}`,
      lines: [`Your password reset code is ${code}.`, 'It expires in 15 minutes. If you did not ask for this, ignore this email — your password stays the same.'],
    })
    logger.info(`Password reset code sent — userId: ${user.id}`)
    const [name, domain] = user.email.split('@')
    return {
      phoneHint: texted && user.phone ? `•••• ${user.phone.slice(-3)}` : '',
      ...(mailed ? { emailHint: `${name.slice(0, 2)}•••@${domain}` } : {}),
      // Only for automated tests against a *_test copy of the database
      ...(process.env.EXPOSE_RESET_CODE === '1' && /_test$/.test(process.env.DB_SCHEMA ?? '') ? { devCode: code } : {}),
    }
  }

  private codeHash(userId: string, code: string): string {
    return crypto.createHmac('sha256', env.jwt.secret).update(`${userId}:${code}`).digest('hex')
  }

  async resetPassword(identifier: unknown, code: unknown, newPassword: unknown): Promise<void> {
    const pw = String(newPassword ?? '')
    if (pw.length < 8) throw new AppError('The new password must be at least 8 characters', 400)
    if (pw.length > 128) throw new AppError('The new password is too long', 400)
    const user = await this.findForReset(identifier)
    const key = user ? `pwreset:${user.id}` : ''
    const saved = user ? await redisGet(key) : null
    if (!user || !saved) throw new AppError('The code has expired. Ask for a new one.', 400)
    const state = JSON.parse(saved) as { hash: string }
    // Counted before checking, so parallel guesses cannot get extra tries
    const tries = await redisIncr(`${key}:tries`, 15 * 60)
    if (tries > 5) {
      await redisDel(key)
      throw new AppError('Too many wrong codes. Ask for a new one.', 400)
    }
    const given = this.codeHash(user.id, String(code ?? '').replace(/\D/g, ''))
    const ok = given.length === state.hash.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(state.hash))
    if (!ok) {
      throw new AppError(`That code is not right. ${tries < 5 ? `${5 - tries} ${tries === 4 ? 'try' : 'tries'} left.` : 'Ask for a new one.'}`, 400)
    }
    await redisDel(key)
    await user.update({
      password_hash: await bcrypt.hash(pw, SALT_ROUNDS), token_version: (user.token_version ?? 0) + 1,
      failed_logins: 0, locked_until: null, must_change_password: false,
    })
    forgetActiveStatus(user.id)
    await redisDel(refreshKey(user.id))
    logger.info(`Password reset — userId: ${user.id}`)
    await mailer.send({
      to: user.email, subject: `${env.brand.name}: your password was reset`,
      lines: ['Your password was reset with a code, and every device was signed out.', 'If you did not do this, contact the FPESA MarketSync administrator straight away.'],
    })
  }

  private async _buildLoginResult(user: User, agentId?: string): Promise<LoginResult> {
    const role = user.role as unknown as import('@shared-types/auth.types').UserRole

    const accessToken = signAccess({ id: user.id, agentId, role, email: user.email, tv: user.token_version ?? 0 })
    const refreshToken = signRefresh(user.id)
    await redisSet(refreshKey(user.id), refreshToken, REFRESH_TTL)

    const nameParts = user.full_name.split(' ')
    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        firstName: nameParts[0] ?? '',
        lastName: nameParts.slice(1).join(' ') ?? '',
        role,
        agentId,
        mustChangePassword: !!user.must_change_password,
      },
    }
  }
  /**
   * Register a new admin account — only callable by existing admins.
   * Creates a User with ADMIN role, no Agent record.
   */
  async registerAdmin(dto: { full_name: string; email: string; password: string; phone?: string; super_admin?: boolean; temporary?: boolean }): Promise<{ id: string; full_name: string; email: string; role: string }> {
    const address = String(dto.email ?? '').toLowerCase().trim()
    if (!EMAIL_RE.test(address)) throw new AppError('Enter a valid email address', 400)
    if (!String(dto.full_name ?? '').trim()) throw new AppError('Enter the admin\'s name', 400)
    const existing = await User.findOne({ where: { email: address } })
    if (existing) throw new AppError('Email already registered', 409)
    if (String(dto.password ?? '').length < 10) throw new AppError('Admin passwords must be at least 10 characters', 400)
    const password_hash = await bcrypt.hash(dto.password, SALT_ROUNDS)
    const user = await User.create({
      full_name: dto.full_name.trim(),
      email: address,
      phone: dto.phone ? toKePhone(dto.phone) : null,
      password_hash,
      role: dto.super_admin ? UserRole.SUPER_ADMIN : UserRole.ADMIN,
      is_active: true,
      // A password someone else chose must be replaced at first sign-in
      must_change_password: dto.temporary !== false,
    })
    logger.info('Admin registered — userId: ' + user.id + ', email: ' + user.email)
    return { id: user.id, full_name: user.full_name, email: user.email, role: user.role }
  }

}