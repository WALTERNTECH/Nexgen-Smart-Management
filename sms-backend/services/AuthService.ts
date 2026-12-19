import bcrypt from 'bcrypt'
import jwt from 'jsonwebtoken'
import { User, Agent } from '@models/index'
import { UserRole } from '@models/User'
import { env } from '@config/env'
import { logger } from '@config/logger'
import { AppError } from '@middleware/errorHandler'
import { redisSet, redisGet, redisDel } from '@config/redis'
import { LoginResult, RegisterDto, JwtPayload } from '@shared-types/auth.types'
import { requireKePhone, toKePhone } from './phone'
import crypto from 'crypto'
import { NotificationService } from './NotificationService'
import { bankByCode, checkPayoutAccount } from './banks'
import { sequelize } from '@config/db'
import { email as mailer } from './EmailService'
import { forgetActiveStatus } from '@middleware/authenticate'

const SALT_ROUNDS = 12
const REFRESH_TTL = 30 * 24 * 60 * 60 // 30 days in seconds

const ADMIN_ROLES = ['admin', 'super_admin']
/** Wrong passwords in a row before the account locks, and for how long */
const MAX_FAILED = 6
const LOCK_MINUTES = 15
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function signAccess(payload: Omit<JwtPayload, 'iat' | 'exp'>): string {
  // Admin sessions are shorter: an admin can move platform money settings
  const expiresIn = ADMIN_ROLES.includes(String(payload.role)) ? '12h' : env.jwt.expiresIn
  return jwt.sign(payload as object, env.jwt.secret, {
    expiresIn: expiresIn as jwt.SignOptions['expiresIn'],
  })
}

function appUrl(role: string): string {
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

  async register(dto: RegisterDto): Promise<LoginResult> {
    const email = dto.email.toLowerCase().trim()
    const phone = requireKePhone(dto.phone)
    const bank = bankByCode(dto.payoutBank)
    const paybill = bank?.paybill ?? (dto.payoutPaybill ?? '').trim()
    if (!/^\d{5,7}$/.test(paybill) && paybill !== 'MPESA') throw new AppError('Choose your bank, or enter its paybill number', 400)
    const payoutAccount = checkPayoutAccount(dto.payoutAccount, paybill)

    const existing = await User.findOne({ where: { email } })
    if (existing) throw new AppError('An account with this email already exists — sign in instead', 409)

    const password_hash = await bcrypt.hash(dto.password, SALT_ROUNDS)
    const { user, agent } = await sequelize.transaction(async (transaction) => {
      const user = await User.create({
        email,
        password_hash,
        full_name: `${dto.firstName.trim()} ${dto.lastName.trim()}`,
        phone,
        role: UserRole.AGENT,
        is_active: true,
      }, { transaction })
      const agent = await Agent.create({
        user_id: user.id,
        business_name: dto.businessName.trim(),
        office_location: dto.officeLocation?.trim() || null,
        id_number: dto.idNumber?.trim() || null,
        kra_pin: dto.kraPin?.trim().toUpperCase() || null,
        payout_bank: bank?.code ?? 'other',
        payout_paybill: paybill,
        payout_account: payoutAccount,
        payout_account_name: dto.payoutAccountName.trim(),
      }, { transaction })
      return { user, agent }
    })
    logger.info(`New agent registered — userId: ${user.id}, agentId: ${agent.id}`)
    const first = dto.firstName.trim()
    const bankName = bank?.name ?? 'your bank'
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
          `${agent.business_name} is set up on ${env.brand.name}. From here, every rent payment that comes through the paybill is matched to the right unit, tenant and landlord, and marked paid, without anyone reconciling by hand.`,
          'Three steps and your portfolio is live:',
        ],
        steps: [
          { title: 'Add your properties and units', text: 'Each property gets its own pay code. You can add units one by one or import them from a spreadsheet.' },
          { title: 'Add your tenants', text: 'Each tenant gets an account number: the pay code plus their unit, for example KA27A20.' },
          { title: 'Share the account numbers', text: 'Tenants pay the paybill with their account number. Payments are matched and marked paid the moment they land.' },
        ],
        facts: [
          { label: 'Sign-in email', value: user.email },
          { label: 'Payouts go to', value: paybill === 'MPESA' ? `M-Pesa · number ending ${String(payoutAccount).slice(-3)}` : `${bankName} · account ending ${String(payoutAccount).slice(-4)}` },
          { label: 'Pricing', value: 'Manage everything for free. 0.5% only on rent paid through the paybill.' },
        ],
        button: { label: 'Open your dashboard', url: appLink },
        footnote: 'You are receiving this because an account was created with this address. If it was not you, reply to this email and we will close it.',
      }),
      this.signupAlert({ name: `${first} ${dto.lastName.trim()}`, business: agent.business_name, email: user.email, phone, office: agent.office_location, bank: bankName, account: String(payoutAccount), when: nairobi, kra: !!agent.kra_pin, idNumber: !!agent.id_number }),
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

  async login(rawEmail: string, password: string): Promise<LoginResult> {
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

    const agent = user.agent as Agent | undefined
    // Track last login time
    await user.update({ last_login_at: new Date(), failed_logins: 0, locked_until: null })
    logger.info(`Login — userId: ${user.id}`)
    return this._buildLoginResult(user, agent?.id)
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

  /** Changes the sign-in email after checking the password. Both addresses are told. */
  async changeEmail(userId: string, password: string, rawEmail: string): Promise<LoginResult> {
    const next = String(rawEmail ?? '').trim().toLowerCase()
    if (!EMAIL_RE.test(next) || next.length > 160) throw new AppError('Enter a valid email address', 400)
    const user = await User.findByPk(userId, { include: [{ model: Agent, as: 'agent' }] })
    if (!user) throw new AppError('User not found', 404)
    if (!(await bcrypt.compare(String(password ?? ''), user.password_hash))) throw new AppError('Your password is not right', 400)
    if (next === user.email) throw new AppError('That is already your email', 400)
    if (await User.findOne({ where: { email: next } })) throw new AppError('Another account already uses that email', 409)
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
    await redisSet(`pwreset:${user.id}`, JSON.stringify({ hash: this.codeHash(user.id, code), tries: 0 }), 15 * 60)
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
    const state = JSON.parse(saved) as { hash: string; tries: number }
    if (state.tries >= 5) {
      await redisDel(key)
      throw new AppError('Too many wrong codes. Ask for a new one.', 400)
    }
    const given = this.codeHash(user.id, String(code ?? '').replace(/\D/g, ''))
    const ok = given.length === state.hash.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(state.hash))
    if (!ok) {
      await redisSet(key, JSON.stringify({ ...state, tries: state.tries + 1 }), 15 * 60)
      throw new AppError(`That code is not right. ${4 - state.tries > 0 ? `${4 - state.tries} tries left.` : 'Ask for a new one.'}`, 400)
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