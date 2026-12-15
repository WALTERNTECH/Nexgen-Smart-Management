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
import { bankByCode } from './banks'
import { sequelize } from '@config/db'

const SALT_ROUNDS = 12
const REFRESH_TTL = 30 * 24 * 60 * 60 // 30 days in seconds

function signAccess(payload: Omit<JwtPayload, 'iat' | 'exp'>): string {
  return jwt.sign(payload as object, env.jwt.secret, {
    expiresIn: env.jwt.expiresIn as jwt.SignOptions['expiresIn'],
  })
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
    if (!/^\d{5,7}$/.test(paybill)) throw new AppError('Choose your bank, or enter its paybill number', 400)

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
        payout_account: dto.payoutAccount.trim(),
        payout_account_name: dto.payoutAccountName.trim(),
      }, { transaction })
      return { user, agent }
    })
    logger.info(`New agent registered — userId: ${user.id}, agentId: ${agent.id}`)
    return this._buildLoginResult(user, agent.id)
  }

  async login(rawEmail: string, password: string): Promise<LoginResult> {
    // PRD 3.10 fix: normalise email before any comparison
    const email = rawEmail.toLowerCase().trim()
    const user = await User.findOne({
      where: { email: email.toLowerCase().trim() },
      include: [{ model: Agent, as: 'agent' }],
    })

    // Timing-safe: always run bcrypt even if user not found
    const hash = user?.password_hash ?? '$2b$12$invalidhashfortimingsafety000000000000000000000'
    const valid = await bcrypt.compare(password, hash)

    if (!user || !valid) throw new AppError('Invalid email or password', 401)
    if (!user.is_active) throw new AppError('Account deactivated — contact support', 403)

    const agent = user.agent as Agent | undefined
    // Track last login time
    await user.update({ last_login_at: new Date() } as any)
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

  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
    const user = await User.findByPk(userId)
    if (!user) throw new AppError('User not found', 404)

    const valid = await bcrypt.compare(currentPassword, user.password_hash)
    if (!valid) throw new AppError('Current password is incorrect', 400)

    if (newPassword.length < 8) throw new AppError('New password must be at least 8 characters', 400)

    const password_hash = await bcrypt.hash(newPassword, SALT_ROUNDS)
    await user.update({ password_hash })
    await redisDel(refreshKey(userId))
    logger.info(`Password changed — userId: ${userId}`)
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

  /** Texts a reset code to the phone on the account. Valid 15 minutes, 5 tries. */
  async forgotPassword(identifier: unknown): Promise<{ phoneHint: string; devCode?: string }> {
    const user = await this.findForReset(identifier)
    if (!user) throw new AppError('No account found with that email or phone number', 404)
    if (!user.is_active) throw new AppError('This account is deactivated — contact FPESA MarketSync support', 403)
    if (!user.phone) throw new AppError('This account has no phone number. Ask the FPESA MarketSync administrator to reset your password.', 400)
    if (await redisGet(`pwreset-wait:${user.id}`)) throw new AppError('A code was just sent. Wait a minute before asking for another.', 429)
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0')
    await redisSet(`pwreset:${user.id}`, JSON.stringify({ hash: this.codeHash(user.id, code), tries: 0 }), 15 * 60)
    await redisSet(`pwreset-wait:${user.id}`, '1', 60)
    await new NotificationService().sendSms(user.phone, `Your FPESA MarketSync password reset code is ${code}. It expires in 15 minutes. If you did not ask for this, ignore this message.`)
    logger.info(`Password reset code sent — userId: ${user.id}`)
    return {
      phoneHint: `•••• ${user.phone.slice(-3)}`,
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
    await user.update({ password_hash: await bcrypt.hash(pw, SALT_ROUNDS) })
    await redisDel(refreshKey(user.id))
    logger.info(`Password reset — userId: ${user.id}`)
  }

  private async _buildLoginResult(user: User, agentId?: string): Promise<LoginResult> {
    const role = user.role as unknown as import('@shared-types/auth.types').UserRole

    const accessToken = signAccess({ id: user.id, agentId, role, email: user.email })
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
      },
    }
  }
  /**
   * Register a new admin account — only callable by existing admins.
   * Creates a User with ADMIN role, no Agent record.
   */
  async registerAdmin(dto: { full_name: string; email: string; password: string; phone?: string }): Promise<{ id: string; full_name: string; email: string; role: string }> {
    const bcrypt = require('bcrypt')
    const existing = await User.findOne({ where: { email: dto.email.toLowerCase().trim() } })
    if (existing) throw new AppError('Email already registered', 409)
    if (dto.password.length < 8) throw new AppError('Password must be at least 8 characters', 400)
    const password_hash = await bcrypt.hash(dto.password, 12)
    const user = await User.create({
      full_name: dto.full_name,
      email: dto.email.toLowerCase().trim(),
      phone: dto.phone ?? null,
      password_hash,
      role: UserRole.ADMIN,
      is_active: true,
    })
    logger.info('Admin registered — userId: ' + user.id + ', email: ' + user.email)
    return { id: user.id, full_name: user.full_name, email: user.email, role: user.role }
  }

}