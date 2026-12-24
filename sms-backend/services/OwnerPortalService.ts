import bcrypt from 'bcrypt'
import crypto from 'crypto'
import jwt from 'jsonwebtoken'
import { Op, QueryTypes } from 'sequelize'
import { sequelize, DB_SCHEMA } from '@config/db'
import { env } from '@config/env'
import { logger } from '@config/logger'
import { AppError } from '@middleware/errorHandler'
import { Agent, Owner, OwnerReport, Payment, Property, Tenant, Unit, User } from '@models/index'
import { billing, parseMonth } from './BillingService'
import { appUrl } from './AuthService'
import { email as mailer } from './EmailService'
import { NotificationService } from './NotificationService'
import { MONTHS, ReportService } from './ReportService'
import { publicLinkUrl } from './MpesaService'
import { toKePhone } from './phone'

/**
 * The landlord's own view of their buildings: read-only, and taken from the
 * same rent board and statement the agent works from, so both always see the
 * same figures. A landlord signs in with their phone number and a password
 * they choose themselves from a private link; the agent never sees it.
 */
const S = `"${DB_SCHEMA}"`
const notif = new NotificationService()
const reports = new ReportService()
const INVITE_DAYS = 7
const LATEST = 15
/** Compared when no account matches, so an answer takes as long either way */
const NO_ONE = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 12)

/** Changes with the password: links and sessions made before it stop working. */
const mark = (o: Owner) => crypto.createHash('sha256').update(`${o.id}|${o.password_hash ?? ''}|${o.must_change_password}`).digest('hex').slice(0, 24)

export type PortalOwner = { id: string; fullName: string; phone: string; email: string | null }
const publicOwner = (o: Owner): PortalOwner => ({ id: o.id, fullName: o.full_name, phone: o.phone, email: o.email ?? null })

type PaymentRow = { id: string; amount: number; at: Date; method: string; receipt: string | null; property: string; property_id: string; unit: string; tenant: string | null }

function goodPassword(p: unknown): string {
  const s = String(p ?? '')
  if (s.length < 8) throw new AppError('Use at least 8 characters for your password', 400)
  if (s.length > 100) throw new AppError('That password is too long', 400)
  if (/^(.)\1+$/.test(s) || ['12345678', '123456789', 'password', 'password1'].includes(s.toLowerCase())) throw new AppError('That password is too easy to guess', 400)
  return s
}

export class OwnerPortalService {
  // ── Getting in ───────────────────────────────────────────────────────────

  session(o: Owner) {
    return { accessToken: jwt.sign({ ownerId: o.id, type: 'owner', k: mark(o) }, env.jwt.secret, { expiresIn: '30d' }), owner: publicOwner(o) }
  }

  /** The landlord behind a session, or null once their password has changed. */
  async fromSession(token: string): Promise<Owner | null> {
    let p: { ownerId?: string; type?: string; k?: string }
    try { p = jwt.verify(token, env.jwt.secret) as typeof p } catch { return null }
    if (p.type !== 'owner' || !p.ownerId || !p.k) return null
    const o = await Owner.findByPk(p.ownerId)
    return o && o.password_hash && !o.must_change_password && mark(o) === p.k ? o : null
  }

  async login(phone: unknown, password: unknown) {
    const number = toKePhone(String(phone ?? ''))
    const pw = String(password ?? '')
    if (!number || !pw) throw new AppError('Enter your phone number and password', 400)
    // One landlord can be with several agents: the password picks the account
    const owners = await Owner.findAll({
      where: { phone: number, password_hash: { [Op.ne]: null }, must_change_password: false },
      order: [['created_at', 'DESC']], limit: 10,
    })
    if (!owners.length) await bcrypt.compare(pw, NO_ONE)
    for (const o of owners) {
      if (!(await bcrypt.compare(pw, o.password_hash as string))) continue
      await o.update({ last_login_at: new Date() })
      logger.info(`Owner signed in: ${o.id}`)
      return this.session(o)
    }
    throw new AppError('Wrong phone number or password', 401)
  }

  private link(o: Owner): string {
    const t = jwt.sign({ type: 'owner_join', ownerId: o.id, k: mark(o) }, env.jwt.ownerSecret, { expiresIn: `${INVITE_DAYS}d` })
    return `${appUrl('agent')}/owner/join/${t}`
  }

  private async fromLink(token: unknown): Promise<Owner> {
    let p: { ownerId?: string; type?: string; k?: string } = {}
    try { p = jwt.verify(String(token ?? ''), env.jwt.ownerSecret) as typeof p } catch { /* handled below */ }
    const o = p.type === 'owner_join' && p.ownerId ? await Owner.findByPk(p.ownerId, { include: [{ model: Agent, as: 'agent', attributes: ['business_name'] }] }) : null
    if (!o || mark(o) !== p.k) throw new AppError('This link has been used or has expired. Ask your agent for a new one.', 410)
    return o
  }

  async joinInfo(token: unknown) {
    const o = await this.fromLink(token)
    return { fullName: o.full_name, phone: o.phone, agent: (o.agent as Agent | undefined)?.business_name ?? null }
  }

  /** Sets the password from a private link, which then stops working. */
  async join(token: unknown, password: unknown) {
    const o = await this.fromLink(token)
    const password_hash = await bcrypt.hash(goodPassword(password), 12)
    await o.update({ password_hash, must_change_password: false, last_login_at: new Date() })
    logger.info(`Owner set their password: ${o.id}`)
    return this.session(o)
  }

  async changePassword(o: Owner, current: unknown, next: unknown) {
    if (!(await bcrypt.compare(String(current ?? ''), o.password_hash as string))) throw new AppError('Your current password is not right', 400)
    await o.update({ password_hash: await bcrypt.hash(goodPassword(next), 12), must_change_password: false })
    return this.session(o)
  }

  private async sendLink(o: Owner, link: string, reset: boolean): Promise<{ email: boolean; sms: boolean }> {
    const agent = await Agent.findByPk(o.agent_id, { attributes: ['business_name'] })
    const from = agent?.business_name ?? 'Your agent'
    const [email, sms] = await Promise.all([
      o.email ? mailer.send({
        to: o.email,
        subject: reset ? 'Set a new password for your owner portal' : `${from}: see your rent as it comes in`,
        preheader: reset ? 'The link works once.' : 'Your buildings, tenants and payments in one place.',
        heading: reset ? 'Set a new password' : 'Your owner portal is ready',
        lines: [reset ? `Hello ${o.full_name}, choose a new password with the button below.` : `Hello ${o.full_name}, ${from} has given you a private view of your buildings. See each payment as it arrives, who has paid, and every statement.`],
        button: { label: reset ? 'Choose a new password' : 'Open my portal', url: link },
        footnote: `The link is private to you, works once, and expires in ${INVITE_DAYS} days.`,
      }) : false,
      notif.sendSms(o.phone, `${from}: ${reset ? 'set a new password for' : 'open'} your FPESA MarketSync owner portal: ${link}`)
        .then((r) => r.status !== 'Suppressed').catch(() => false),
    ])
    return { email, sms }
  }

  /** The agent invites a landlord (or sends a fresh link if they are locked out). */
  async invite(agentId: string, ownerId: string) {
    const o = await Owner.findOne({ where: { id: ownerId, agent_id: agentId } })
    if (!o) throw new AppError('Owner not found', 404)
    const link = this.link(o)
    return { link, sent: await this.sendLink(o, link, !!o.password_hash && !o.must_change_password), days: INVITE_DAYS }
  }

  /** "Forgot password": says the same thing whether or not the number is known. */
  async forgot(phone: unknown): Promise<void> {
    const number = toKePhone(String(phone ?? ''))
    if (!number) throw new AppError('Enter a valid phone number', 400)
    const owners = await Owner.findAll({ where: { phone: number, password_hash: { [Op.ne]: null }, must_change_password: false }, limit: 5 })
    await Promise.all(owners.map((o) => this.sendLink(o, this.link(o), true)))
  }

  // ── What they see ────────────────────────────────────────────────────────

  private properties(ownerId: string) {
    return Property.findAll({ where: { owner_id: ownerId, is_active: true }, order: [['created_at', 'ASC']] })
  }

  /** Moves whenever anything on the landlord's screen could have changed. */
  private async version(ownerId: string, month: string): Promise<string> {
    const [r] = await sequelize.query<Record<string, string>>(`
      WITH p AS (SELECT id, updated_at FROM ${S}.properties WHERE owner_id = :ownerId AND is_active)
      SELECT
        (SELECT concat(count(*), '.', max(updated_at)) FROM p) AS a,
        (SELECT concat(count(*), '.', max(x.updated_at), '.', sum(x.gross_amount) FILTER (WHERE x.is_voided IS NOT TRUE)) FROM ${S}.payments x WHERE x.property_id IN (SELECT id FROM p)) AS b,
        (SELECT concat(count(*), '.', max(c.updated_at), '.', sum(c.amount)) FROM ${S}.charges c WHERE c.property_id IN (SELECT id FROM p)) AS c,
        (SELECT concat(count(*), '.', max(u.updated_at)) FROM ${S}.units u WHERE u.property_id IN (SELECT id FROM p)) AS d,
        (SELECT concat(count(*), '.', max(t.updated_at)) FROM ${S}.tenants t JOIN ${S}.units u ON u.id = t.unit_id WHERE u.property_id IN (SELECT id FROM p)) AS e,
        (SELECT concat(count(*), '.', sum(m.amount)) FROM ${S}.maintenance_items m WHERE m.property_id IN (SELECT id FROM p)) AS f`,
    { replacements: { ownerId }, type: QueryTypes.SELECT })
    return crypto.createHash('sha256').update(`${month}|${JSON.stringify(r)}`).digest('hex').slice(0, 20)
  }

  private async paymentRows(where: Record<string, unknown>, limit: number, offset = 0): Promise<PaymentRow[]> {
    const rows = await Payment.findAll({
      where: { ...where, is_voided: false },
      attributes: ['id', 'gross_amount', 'created_at', 'payment_method', 'mpesa_receipt', 'property_id'],
      include: [
        { model: Property, as: 'property', attributes: ['name'] },
        { model: Unit, as: 'unit', attributes: ['unit_number'] },
        { model: Tenant, as: 'tenant', attributes: ['full_name'] },
      ],
      order: [['created_at', 'DESC']], limit, offset,
    })
    return rows.map((p) => ({
      id: p.id, amount: p.gross_amount, at: p.created_at, method: p.payment_method, receipt: p.mpesa_receipt,
      property: (p.property as Property | undefined)?.name ?? '', property_id: p.property_id,
      unit: (p.unit as Unit | undefined)?.unit_number ?? '', tenant: (p.tenant as Tenant | undefined)?.full_name ?? null,
    }))
  }

  /**
   * The home screen, asked for every few seconds. When nothing has changed
   * since the version the screen already has, only that is said.
   */
  async live(o: Owner, monthParam: unknown, since: unknown) {
    const { year, month } = parseMonth(monthParam)
    const key = `${year}-${String(month).padStart(2, '0')}`
    const seen = await this.version(o.id, key)
    if (since && since === seen) return { version: seen, unchanged: true }

    const props = await this.properties(o.id)
    const [boards, latest, agent] = await Promise.all([
      Promise.all(props.map(async (p) => ({ p, b: await billing.board(o.agent_id, p.id, key) }))),
      props.length ? this.paymentRows({ property_id: props.map((p) => p.id) }, LATEST) : [],
      Agent.findByPk(o.agent_id, { attributes: ['business_name'], include: [{ model: User, as: 'user', attributes: ['phone', 'email'] }] }),
    ])
    const sum = (k: 'total_expected' | 'total_collected' | 'total_arrears' | 'total_units' | 'vacant' | 'paid' | 'partial' | 'unpaid') => boards.reduce((s, x) => s + x.b.summary[k], 0)
    const user = agent?.user as User | undefined
    return {
      // Read before the figures: a payment landing in between is picked up next time
      version: seen,
      period: { year, month },
      totals: { expected: sum('total_expected'), collected: sum('total_collected'), arrears: sum('total_arrears'), units: sum('total_units'), vacant: sum('vacant'), paid: sum('paid'), partial: sum('partial'), unpaid: sum('unpaid') },
      properties: boards.map(({ p, b }) => ({ id: p.id, name: p.name, location: p.location, ...b.summary })),
      latest,
      agent: { name: agent?.business_name ?? null, phone: user?.phone ?? null, email: user?.email ?? null },
    }
  }

  private async mine(o: Owner, propertyId: string): Promise<Property> {
    const p = /^[0-9a-f-]{36}$/i.test(propertyId) ? await Property.findOne({ where: { id: propertyId, owner_id: o.id, is_active: true } }) : null
    if (!p) throw new AppError('Property not found', 404)
    return p
  }

  /** One building and month: every unit, and the money down to what is theirs. */
  async property(o: Owner, propertyId: string, monthParam: unknown, since: unknown) {
    const p = await this.mine(o, propertyId)
    const { year, month } = parseMonth(monthParam)
    const key = `${year}-${String(month).padStart(2, '0')}`
    const seen = await this.version(o.id, `${key}|${p.id}`)
    if (since && since === seen) return { version: seen, unchanged: true }
    const board = await billing.board(o.agent_id, p.id, key)
    const [d, payments] = await Promise.all([reports.build(o.agent_id, p.id, year, month, board), this.paymentRows({ property_id: p.id, year, month }, 200)])
    const f = d.financials
    return {
      version: seen,
      property: { id: p.id, name: p.name, location: p.location },
      period: board.period, summary: board.summary,
      units: board.units.map((u) => ({
        id: u.unit_id, unit: u.unit_number, type: u.rent_type, status: u.status, tenant: u.tenant?.name ?? null,
        due: u.rent_due, paid: u.amount_paid, balance: u.balance, last_paid_at: u.last_paid_at, moving_out: u.tenant?.moving_out ?? null,
      })),
      money: { collected: f.totalCollected, fees: f.platformFeeTotal + f.agentFeeAmount, expenses: f.maintenanceTotal, net: f.netToOwner },
      expenses: d.expenses,
      payments,
    }
  }

  async payments(o: Owner, monthParam: unknown) {
    const { year, month } = parseMonth(monthParam)
    const ids = (await this.properties(o.id)).map((p) => p.id)
    const rows = ids.length ? await this.paymentRows({ property_id: ids, year, month }, 1000) : []
    return { period: { year, month }, total: rows.reduce((s, r) => s + r.amount, 0), rows }
  }

  /** Statements the agent has prepared; each opens on a private, dated link. */
  async statements(o: Owner) {
    const ids = (await this.properties(o.id)).map((p) => p.id)
    if (!ids.length) return []
    const rows = await OwnerReport.findAll({
      where: { property_id: ids }, include: [{ model: Property, as: 'property', attributes: ['name'] }],
      order: [['year', 'DESC'], ['month', 'DESC'], ['created_at', 'DESC']], limit: 120,
    })
    return rows.map((r) => ({
      id: r.id, property: r.property?.name ?? '', label: `${MONTHS[r.month - 1]} ${r.year}`,
      url: `${publicLinkUrl()}/owner/report/${jwt.sign({ type: 'owner_report', propertyId: r.property_id, month: r.month, year: r.year }, env.jwt.ownerSecret, { expiresIn: '1d' })}`,
    }))
  }
}

export const ownerPortal = new OwnerPortalService()
