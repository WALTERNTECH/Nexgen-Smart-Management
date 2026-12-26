import crypto from 'crypto'
import PDFDocument from 'pdfkit'
import { PDFDocument as PdfLib, StandardFonts, rgb } from 'pdf-lib'
import { Op } from 'sequelize'
import { Agent, LeaseAgreement, LeaseTemplate, Owner, Property, Tenant, TenantDocument, Unit, User, UnitTypeGroup } from '@models/index'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import { NotificationService } from './NotificationService'
import { inNameOf } from './smsName'
import { publicLinkUrl, mpesa } from './MpesaService'
import { accountFor } from './payCode'

const BRAND = 'FPESA MarketSync'
const LINK_DAYS = 30
const MAX_PDF = 3 * 1024 * 1024
const MAX_SIGNATURE = 200_000

const sha256 = (v: string | Buffer) => crypto.createHash('sha256').update(v).digest('hex')
const kes = (n: unknown) => `KES ${Math.round(Number(n ?? 0)).toLocaleString('en-KE')}`
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))
export const longDate = (d: string | Date | null | undefined) => d
  ? new Date(typeof d === 'string' && d.length === 10 ? `${d}T00:00:00Z` : d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: typeof d === 'string' && d.length === 10 ? 'UTC' : 'Africa/Nairobi' })
  : '—'
const eatDateTime = (d: Date) => d.toLocaleString('en-GB', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' EAT'

/** The agreement offered when an agency has not written its own. Agencies should have it checked by their lawyer. */
export const DEFAULT_LEASE_BODY = `RESIDENTIAL TENANCY AGREEMENT

This agreement is made on [Agreement Date] between [Agency Name], acting as managing agent for the landlord [Landlord Name] ("the Agent"), and [Tenant Name], ID number [Tenant ID], phone [Tenant Phone] ("the Tenant").

1. PREMISES
The Agent lets to the Tenant the residential premises known as Unit [Unit Number], [Property Name], [Property Location] ("the Premises").

2. TERM
The tenancy starts on [Start Date] and runs [Lease Term]. Either party may end the tenancy by giving [Notice Period] written notice.

3. RENT
The rent is [Monthly Rent] per month, payable in advance on or before day [Rent Due Day] of each month, by M-Pesa or bank app to Paybill [Paybill], Account [Account]. Rent paid after the due day attracts a late fee of [Late Fee].

4. SERVICE CHARGE AND UTILITIES
The Tenant pays a service charge of [Service Charge] per month. Water: [Water]. Electricity: [Electricity].

5. DEPOSIT
The Tenant pays a deposit of [Deposit] before moving in. It is refunded when the tenancy ends, less any unpaid rent or bills and the cost of repairing damage beyond normal wear and tear.

6. USE AND CARE OF THE PREMISES
The Tenant shall use the Premises as a private residence only, keep them clean and in good condition, and not make alterations, sublet or assign the tenancy without the Agent's written consent.

7. REPAIRS
The Tenant shall report any damage or needed repair to the Agent promptly. The Tenant pays for damage caused by the Tenant, household members or visitors.

8. ACCESS
The Agent may enter the Premises at reasonable times, after giving notice, to inspect or carry out repairs.

9. CONDUCT
The Tenant shall not cause a nuisance to neighbours and shall follow the rules of the property.

10. END OF TENANCY
At the end of the tenancy the Tenant shall hand back the Premises and all keys in the condition received, except for normal wear and tear.

By signing below, the Tenant confirms that they have read and agree to the terms of this agreement.`

type Ctx = { tenant: Tenant; unit: Unit; property: Property; agent: Agent; agentUser: User | null; owner: Owner | null; rent: number }

export class LeaseService {
  private notify = new NotificationService()

  // ── Templates ────────────────────────────────────────────────────────────

  async listTemplates(agentId: string) {
    return LeaseTemplate.findAll({
      where: { agent_id: agentId, is_archived: false },
      attributes: { exclude: ['file'] },
      order: [['created_at', 'DESC']],
    })
  }

  async createTemplate(agentId: string, input: { name?: string; kind?: string; body?: string; file_base64?: string; file_name?: string }) {
    const name = String(input.name ?? '').trim().slice(0, 120)
    if (name.length < 2) throw new AppError('Give the agreement a name', 400)
    const count = await LeaseTemplate.count({ where: { agent_id: agentId, is_archived: false } })
    if (count >= 50) throw new AppError('You can keep up to 50 lease agreements — delete one you no longer use', 400)
    if (input.kind === 'pdf') {
      const file = Buffer.from(String(input.file_base64 ?? '').replace(/^data:[^,]+,/, ''), 'base64')
      if (!file.length) throw new AppError('Choose the PDF file', 400)
      if (file.length > MAX_PDF) throw new AppError('The PDF is larger than 3 MB — save it smaller and try again', 400)
      if (file.subarray(0, 5).toString('latin1') !== '%PDF-') throw new AppError('That file is not a PDF', 400)
      try { await PdfLib.load(file, { ignoreEncryption: false }) } catch {
        throw new AppError('This PDF cannot be read or is password-protected — export it again without a password', 400)
      }
      return LeaseTemplate.create({
        agent_id: agentId, name, kind: 'pdf', body: null, file,
        file_name: String(input.file_name ?? 'lease.pdf').replace(/[^\w .()-]/g, '').slice(0, 160) || 'lease.pdf',
        file_size: file.length, file_sha256: sha256(file),
      }).then(t => { const j = t.toJSON() as Record<string, unknown>; delete j.file; return j })
    }
    const body = String(input.body ?? '').trim()
    if (body.length < 50) throw new AppError('Write the agreement (at least a few sentences)', 400)
    if (body.length > 40_000) throw new AppError('The agreement is too long (40,000 characters at most)', 400)
    return LeaseTemplate.create({ agent_id: agentId, name, kind: 'text', body })
  }

  async updateTemplate(agentId: string, id: string, input: { name?: string; body?: string }) {
    const t = await LeaseTemplate.findOne({ where: { id, agent_id: agentId, is_archived: false }, attributes: { exclude: ['file'] } })
    if (!t) throw new AppError('Agreement not found', 404)
    const changes: Record<string, unknown> = {}
    if (input.name !== undefined) {
      const name = String(input.name).trim().slice(0, 120)
      if (name.length < 2) throw new AppError('Give the agreement a name', 400)
      changes.name = name
    }
    if (input.body !== undefined) {
      if (t.kind !== 'text') throw new AppError('An uploaded PDF cannot be edited — upload a new one', 400)
      const body = String(input.body).trim()
      if (body.length < 50 || body.length > 40_000) throw new AppError('The agreement must be between 50 and 40,000 characters', 400)
      changes.body = body
    }
    await t.update(changes)
    return t
  }

  /** Deleted outright when unused; kept out of sight when leases were sent from it. */
  async deleteTemplate(agentId: string, id: string) {
    const t = await LeaseTemplate.findOne({ where: { id, agent_id: agentId }, attributes: ['id'] })
    if (!t) throw new AppError('Agreement not found', 404)
    const used = await LeaseAgreement.count({ where: { template_id: id } })
    if (used) await LeaseTemplate.update({ is_archived: true }, { where: { id } })
    else await t.destroy()
    return { removed: true }
  }

  async templateFile(agentId: string, id: string) {
    const t = await LeaseTemplate.findOne({ where: { id, agent_id: agentId } })
    if (!t || t.kind !== 'pdf' || !t.file) throw new AppError('File not found', 404)
    return { data: t.file, name: t.file_name ?? 'lease.pdf' }
  }

  // ── Filling an agreement for one tenant ─────────────────────────────────

  private async context(agentId: string, tenantId: string): Promise<Ctx> {
    const tenant = await Tenant.findByPk(tenantId, {
      include: [{ model: Unit, as: 'unit', include: [
        { model: Property, as: 'property', include: [{ model: Owner, as: 'owner' }] },
        { model: UnitTypeGroup, as: 'unit_type_group', attributes: ['rent_amount'] },
      ] }],
    })
    const unit = tenant?.unit as Unit | undefined
    const property = unit?.property as Property | undefined
    if (!tenant || !unit || !property || property.agent_id !== agentId) throw new AppError('Tenant not found', 404)
    const agent = await Agent.findByPk(agentId, { include: [{ model: User, as: 'user', attributes: ['email', 'phone', 'full_name'] }] })
    if (!agent) throw new AppError('Agent not found', 404)
    const rent = (unit.unit_type_group as UnitTypeGroup | undefined)?.rent_amount ?? property.default_rent ?? 0
    return { tenant, unit, property, agent, agentUser: (agent.user as User | undefined) ?? null, owner: (property.owner as Owner | undefined) ?? null, rent }
  }

  private terms(c: Ctx, input: { start_date?: string; end_date?: string | null; rent?: number; deposit?: number; notice?: string }, paybill: string) {
    const start = isDate(input.start_date) ? input.start_date : c.tenant.lease_start
    const end = input.end_date === null || input.end_date === '' ? null : isDate(input.end_date) ? input.end_date : c.tenant.lease_end
    if (end && end <= start) throw new AppError('The lease must end after it starts', 400)
    const rent = input.rent !== undefined && String(input.rent) !== '' ? Math.round(Number(input.rent)) : c.rent
    const deposit = input.deposit !== undefined && String(input.deposit) !== '' ? Math.round(Number(input.deposit)) : (c.tenant.deposit_amount ?? 0)
    for (const [k, v] of [['Rent', rent], ['Deposit', deposit]] as const) {
      if (!Number.isFinite(v) || v < 0 || v > 10_000_000) throw new AppError(`${k} must be between 0 and 10,000,000`, 400)
    }
    const months = end ? Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / (30.44 * 86400_000))) : null
    const p = c.property
    const utility = (mode: string, rate: number, what: string) => mode === 'flat' ? `${kes(rate)} per month (flat rate)`
      : mode === 'metered' ? `billed monthly by meter reading at ${kes(rate)} per unit` : `not billed by the Agent; the Tenant pays ${what} directly`
    return {
      start_date: start, end_date: end, rent, deposit,
      term: end ? `for ${months} month${months === 1 ? '' : 's'}, until ${longDate(end)}` : 'month to month until ended by notice',
      notice: String(input.notice ?? '').trim().slice(0, 40) || 'one month’s',
      due_day: p.rent_due_day ?? 5, late_fee: p.late_fee ?? 0, service_charge: p.service_charge ?? 0,
      water: utility(p.water_billing, p.water_rate, 'water'),
      electricity: p.electricity_billing === 'token' || c.unit.electricity_token
        ? `prepaid: the Tenant buys their own tokens${c.unit.electricity_meter ? ` for meter number ${c.unit.electricity_meter}` : ''}`
        : utility(p.electricity_billing, p.electricity_rate, 'electricity'),
      paybill: paybill || 'the FPESA paybill', account: accountFor(p.pay_code, c.unit.unit_number),
    }
  }

  private fill(body: string, c: Ctx, t: ReturnType<LeaseService['terms']>): string {
    const v: Record<string, string> = {
      'Agreement Date': longDate(new Date()),
      'Agency Name': c.agent.business_name,
      'Agency Phone': c.agentUser?.phone ?? '',
      'Agency Email': c.agentUser?.email ?? '',
      'Landlord Name': c.owner?.full_name ?? 'the landlord',
      'Tenant Name': c.tenant.full_name,
      'Tenant ID': c.tenant.national_id || '__________',
      'Tenant Phone': c.tenant.phone,
      'Tenant Email': c.tenant.email ?? '',
      'Property Name': c.property.name,
      'Property Location': c.property.location,
      'Unit Number': c.unit.unit_number,
      'Monthly Rent': kes(t.rent),
      'Rent': kes(t.rent),
      'Deposit': kes(t.deposit),
      'Start Date': longDate(t.start_date),
      'End Date': t.end_date ? longDate(t.end_date) : 'no fixed end date',
      'Lease Term': t.term,
      'Rent Due Day': String(t.due_day),
      'Late Fee': t.late_fee > 0 ? kes(t.late_fee) : 'no fee',
      'Service Charge': kes(t.service_charge),
      'Water': t.water,
      'Electricity': t.electricity,
      'Paybill': t.paybill,
      'Account': t.account,
      'Notice Period': t.notice,
    }
    const text = /^\d+$/.test(t.paybill) ? body : body.replace(/(to\s+)?Paybill\s+(no\.?\s*|number\s*)?\[Paybill\]/gi, (_m, to) => `${to ? 'to ' : ''}the FPESA paybill`)
    return text.replace(/\[([A-Za-z ]{2,24})\]/g, (m, key: string) => {
      const hit = Object.keys(v).find(k => k.toLowerCase() === key.trim().toLowerCase())
      return hit !== undefined ? v[hit] : m
    })
  }

  private async paybill(): Promise<string> {
    const c = await mpesa.config().catch(() => null)
    return c?.source === 'console' ? c.shortcode : ''
  }

  /** The agreement filled in for one tenant, to read before sending. */
  async preview(agentId: string, input: { tenant_id: string; template_id?: string; body?: string; start_date?: string; end_date?: string | null; rent?: number; deposit?: number; notice?: string }) {
    const c = await this.context(agentId, input.tenant_id)
    const t = this.terms(c, input, await this.paybill())
    let kind: 'text' | 'pdf' = 'text', body = input.body ?? DEFAULT_LEASE_BODY, title = 'Tenancy agreement'
    if (input.template_id) {
      const tpl = await LeaseTemplate.findOne({ where: { id: input.template_id, agent_id: agentId }, attributes: { exclude: ['file'] } })
      if (!tpl) throw new AppError('Agreement not found', 404)
      kind = tpl.kind
      title = tpl.name
      if (tpl.kind === 'text' && input.body === undefined) body = tpl.body ?? ''
    }
    return { kind, title, terms: t, body: kind === 'text' ? this.fill(body, c, t) : null, tenant: { id: c.tenant.id, full_name: c.tenant.full_name, phone: c.tenant.phone, lease_start: c.tenant.lease_start } }
  }

  // ── Sending ──────────────────────────────────────────────────────────────

  private newToken() {
    const token = crypto.randomBytes(24).toString('base64url')
    return { token, hash: sha256(token), expires: new Date(Date.now() + LINK_DAYS * 86400_000) }
  }

  link(token: string) { return `${publicLinkUrl()}/lease/${token}` }

  private async sms(lease: LeaseAgreement, tenant: Tenant, agent: Agent, propertyName: string, unitNumber: string, token: string) {
    const first = tenant.full_name.split(' ')[0]
    await this.notify.sendSms(tenant.phone, inNameOf(agent,
      `Dear ${first}, your lease for ${unitNumber}, ${propertyName} is ready. Read and sign it here: ${this.link(token)}`))
  }

  /** Saves the lease for this tenant and texts them the signing link. */
  async send(agentId: string, userId: string, input: {
    tenant_id: string; template_id?: string; body?: string; title?: string
    start_date?: string; end_date?: string | null; rent?: number; deposit?: number; notice?: string
  }) {
    const c = await this.context(agentId, input.tenant_id)
    if (!c.tenant.is_active) throw new AppError('This tenant has moved out', 400)
    const t = this.terms(c, input, await this.paybill())
    let kind: 'text' | 'pdf' = 'text', body: string | null = null, title = String(input.title ?? '').trim().slice(0, 160) || 'Tenancy agreement'
    let fingerprint = ''
    let templateId: string | null = null
    if (input.template_id) {
      const tpl = await LeaseTemplate.findOne({ where: { id: input.template_id, agent_id: agentId, is_archived: false }, attributes: { exclude: ['file'] } })
      if (!tpl) throw new AppError('Agreement not found', 404)
      templateId = tpl.id
      kind = tpl.kind
      if (!input.title) title = tpl.name
      if (tpl.kind === 'pdf') fingerprint = tpl.file_sha256 ?? ''
      else body = this.fill(input.body ?? tpl.body ?? '', c, t)
    } else {
      body = this.fill(input.body ?? DEFAULT_LEASE_BODY, c, t)
    }
    if (kind === 'text' && (!body || body.trim().length < 50)) throw new AppError('The agreement is empty', 400)
    if (body && body.length > 40_000) throw new AppError('The agreement is too long', 400)

    // Only one open lease per tenant: a new one replaces any unsigned one
    await LeaseAgreement.update({ status: 'cancelled', token_hash: null }, { where: { tenant_id: c.tenant.id, status: { [Op.in]: ['sent', 'viewed'] } } })
    const { token, hash, expires } = this.newToken()
    const lease = await LeaseAgreement.create({
      agent_id: agentId, tenant_id: c.tenant.id, unit_id: c.unit.id, property_id: c.property.id, template_id: templateId,
      title, kind, body, terms: t, start_date: t.start_date, end_date: t.end_date, status: 'sent',
      token_hash: hash, token_expires_at: expires, document_hash: sha256(`${body ?? fingerprint}\n${JSON.stringify(t)}`),
      sent_at: new Date(), created_by: userId,
    })
    let smsError: string | null = null
    try { await this.sms(lease, c.tenant, c.agent, c.property.name, c.unit.unit_number, token) } catch (err) {
      smsError = (err as Error).message
      logger.warn(`Lease SMS not sent for lease ${lease.id}: ${smsError}`)
    }
    logger.info(`Lease sent — lease ${lease.id}, tenant ${c.tenant.id}`)
    return { lease: this.summary(lease), link: this.link(token), sms_sent: !smsError, sms_error: smsError }
  }

  /** A fresh link (the old one stops working), texted again. */
  async resend(agentId: string, id: string) {
    const lease = await LeaseAgreement.findOne({ where: { id, agent_id: agentId } })
    if (!lease) throw new AppError('Lease not found', 404)
    if (lease.status === 'cancelled') throw new AppError('This lease was cancelled — send a new one', 400)
    const c = await this.context(agentId, lease.tenant_id)
    const { token, hash, expires } = this.newToken()
    await lease.update({ token_hash: hash, token_expires_at: expires })
    let smsError: string | null = null
    try {
      if (lease.status === 'signed') {
        await this.notify.sendSms(c.tenant.phone, inNameOf(c.agent, `Dear ${c.tenant.full_name.split(' ')[0]}, here is your signed lease for ${c.unit.unit_number}, ${c.property.name}: ${this.link(token)}`))
      } else {
        await this.sms(lease, c.tenant, c.agent, c.property.name, c.unit.unit_number, token)
      }
    } catch (err) { smsError = (err as Error).message }
    return { lease: this.summary(lease), link: this.link(token), sms_sent: !smsError, sms_error: smsError }
  }

  async cancel(agentId: string, id: string) {
    const lease = await LeaseAgreement.findOne({ where: { id, agent_id: agentId } })
    if (!lease) throw new AppError('Lease not found', 404)
    if (lease.status === 'signed') throw new AppError('A signed lease cannot be cancelled', 400)
    await lease.update({ status: 'cancelled', token_hash: null })
    return this.summary(lease)
  }

  summary(l: LeaseAgreement) {
    return {
      id: l.id, tenant_id: l.tenant_id, unit_id: l.unit_id, property_id: l.property_id, title: l.title, kind: l.kind,
      status: l.status, start_date: l.start_date, end_date: l.end_date, terms: l.terms,
      sent_at: l.sent_at, viewed_at: l.viewed_at, signed_at: l.signed_at, signer_name: l.signer_name,
      link_expires_at: l.token_expires_at, created_at: l.created_at,
    }
  }

  async list(agentId: string, q: { tenantId?: string; status?: string; page?: unknown }) {
    const where: Record<string, unknown> = { agent_id: agentId }
    if (q.tenantId) where.tenant_id = q.tenantId
    if (q.status && ['sent', 'viewed', 'signed', 'cancelled'].includes(q.status)) where.status = q.status
    else if (!q.tenantId) where.status = { [Op.ne]: 'cancelled' }
    const page = Math.max(Number(q.page) || 1, 1)
    const { rows, count } = await LeaseAgreement.findAndCountAll({
      where,
      attributes: { exclude: ['signature', 'body', 'token_hash'] },
      order: [['created_at', 'DESC']],
      limit: 100, offset: (page - 1) * 100,
    })
    const tenants = await Tenant.findAll({
      where: { id: [...new Set(rows.map(r => r.tenant_id))] }, attributes: ['id', 'full_name', 'phone', 'lease_start'],
      include: [{ model: Unit, as: 'unit', attributes: ['id', 'unit_number'], include: [{ model: Property, as: 'property', attributes: ['id', 'name'] }] }],
    })
    const byId = new Map(tenants.map(t => [t.id, t]))
    return {
      rows: rows.map(l => {
        const t = byId.get(l.tenant_id)
        return { ...this.summary(l), tenant: t ? { id: t.id, full_name: t.full_name, phone: t.phone, lease_start: t.lease_start, unit: (t.unit as Unit)?.unit_number, property: ((t.unit as Unit)?.property as Property)?.name } : null }
      }),
      meta: { page, pageSize: 100, total: count },
    }
  }

  // ── The tenant's side: open, read, sign ─────────────────────────────────

  async byToken(token: string) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new AppError('Link not valid', 404)
    const lease = await LeaseAgreement.findOne({ where: { token_hash: sha256(token) } })
    if (!lease || lease.status === 'cancelled') throw new AppError('Link not valid', 404)
    if (lease.status !== 'signed' && lease.token_expires_at && new Date(lease.token_expires_at).getTime() < Date.now()) {
      throw new AppError('This link has expired. Ask your agent to send it again.', 410)
    }
    const tenant = await Tenant.findByPk(lease.tenant_id, { attributes: ['id', 'full_name', 'phone', 'national_id', 'lease_start'] })
    const unit = await Unit.findByPk(lease.unit_id, { attributes: ['id', 'unit_number'] })
    const property = await Property.findByPk(lease.property_id, { attributes: ['id', 'name', 'location'] })
    const agent = await Agent.findByPk(lease.agent_id, { attributes: ['id', 'business_name', 'user_id'], include: [{ model: User, as: 'user', attributes: ['phone', 'email'] }] })
    if (!tenant || !unit || !property || !agent) throw new AppError('Link not valid', 404)
    return { lease, tenant, unit, property, agent }
  }

  async markViewed(lease: LeaseAgreement) {
    if (lease.status === 'sent') await lease.update({ status: 'viewed', viewed_at: new Date() })
  }

  async sign(token: string, input: { name?: string; signature?: string; agree?: boolean }, meta: { ip: string; device: string }) {
    const { lease, tenant, unit, property, agent } = await this.byToken(token)
    if (lease.status === 'signed') throw new AppError('This lease is already signed', 409)
    if (!input.agree) throw new AppError('Tick the box to confirm you agree', 400)
    const name = String(input.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
    if (name.length < 3) throw new AppError('Type your full name', 400)
    const signature = String(input.signature ?? '')
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signature) || signature.length > MAX_SIGNATURE || signature.length < 400) {
      throw new AppError('Draw your signature in the box', 400)
    }
    await lease.update({
      status: 'signed', signed_at: new Date(), signer_name: name, signature,
      signer_ip: meta.ip.slice(0, 64), signer_device: meta.device.slice(0, 255),
      // The link keeps working for a year so the tenant can download their copy
      token_expires_at: new Date(Date.now() + 365 * 86400_000),
    })
    // The lease end date goes on the tenant's record (for renewal reminders)
    const t = await Tenant.findByPk(tenant.id)
    if (t && t.is_active && lease.end_date && (!t.lease_end || t.lease_end < lease.end_date)) await t.update({ lease_end: lease.end_date })
    logger.info(`Lease signed — lease ${lease.id}, tenant ${tenant.id}`)
    const agentPhone = (agent.user as User | undefined)?.phone
    if (agentPhone) {
      this.notify.sendSms(agentPhone, `${tenant.full_name} has signed the lease for ${unit.unit_number}, ${property.name}. It is saved on their tenant record in FPESA MarketSync.`)
        .catch(err => logger.warn('Lease-signed SMS to agent not sent: ' + (err as Error).message))
    }
    return { signed_at: lease.signed_at }
  }

  // ── Documents ────────────────────────────────────────────────────────────

  /** The lease as a PDF: with the signature page once signed. */
  async pdf(lease: LeaseAgreement): Promise<Buffer> {
    const [tenant, unit, property, agent] = await Promise.all([
      Tenant.findByPk(lease.tenant_id, { attributes: ['full_name', 'phone', 'national_id'] }),
      Unit.findByPk(lease.unit_id, { attributes: ['unit_number'] }),
      Property.findByPk(lease.property_id, { attributes: ['name', 'location'] }),
      Agent.findByPk(lease.agent_id, { attributes: ['business_name'] }),
    ])
    const info = {
      tenant: tenant?.full_name ?? '', phone: tenant?.phone ?? '', idNo: tenant?.national_id ?? '',
      unit: unit?.unit_number ?? '', property: property?.name ?? '', location: property?.location ?? '', agency: agent?.business_name ?? '',
    }
    if (lease.kind === 'pdf') {
      const tpl = lease.template_id ? await LeaseTemplate.findByPk(lease.template_id) : null
      if (!tpl?.file) throw new AppError('The original document is missing', 404)
      return this.pdfWithSignaturePage(tpl.file, lease, info)
    }
    return this.textPdf(lease, info)
  }

  private textPdf(lease: LeaseAgreement, info: Record<string, string>): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: `${lease.title} — ${info.tenant}`, Author: info.agency } })
      const chunks: Buffer[] = []
      doc.on('data', c => chunks.push(c as Buffer))
      doc.on('end', () => resolve(Buffer.concat(chunks)))
      doc.on('error', reject)
      const ink = '#111418', muted = '#6B7280', accent = '#A07A1F', line = '#E5E7EB'
      const left = 56, width = doc.page.width - 112
      doc.fillColor(accent).font('Helvetica-Bold').fontSize(8).text(`${info.agency.toUpperCase()} · ${BRAND.toUpperCase()}`, left, 50, { characterSpacing: 1.2 })
      doc.moveDown(0.6).fillColor(ink).fontSize(18).text(lease.title)
      doc.moveDown(0.4).font('Helvetica').fontSize(9.5).fillColor(muted)
        .text(`${info.property}, Unit ${info.unit} · Tenant: ${info.tenant} · Lease starts ${longDate(lease.start_date)}${lease.end_date ? ` · ends ${longDate(lease.end_date)}` : ''}`)
      doc.moveTo(left, doc.y + 8).lineTo(left + width, doc.y + 8).strokeColor(line).stroke()
      doc.moveDown(1.2).font('Helvetica').fontSize(10.5).fillColor('#1F2937')
      for (const para of String(lease.body ?? '').split(/\n{2,}/)) {
        const text = para.trim()
        if (!text) continue
        const heading = text.length < 70 && /^([0-9]+\.|[A-Z][A-Z \-&]+$)/.test(text.split('\n')[0]) && text.split('\n').length <= 2
        if (heading && !text.includes('\n')) doc.font('Helvetica-Bold').text(text, { width }).font('Helvetica')
        else if (/^[0-9]+\.\s/.test(text)) {
          const [first, ...rest] = text.split('\n')
          doc.font('Helvetica-Bold').text(first, { width }).font('Helvetica')
          if (rest.length) doc.text(rest.join('\n'), { width, align: 'justify' })
        } else doc.text(text, { width, align: 'justify' })
        doc.moveDown(0.7)
      }
      this.signatureBlock(doc, lease, info)
      doc.end()
    })
  }

  private signatureBlock(doc: PDFKit.PDFDocument, lease: LeaseAgreement, info: Record<string, string>) {
    const left = 56, width = doc.page.width - 112, ink = '#111418', muted = '#6B7280', line = '#E5E7EB'
    if (doc.y > doc.page.height - 260) doc.addPage()
    doc.moveDown(0.8)
    const top = doc.y
    doc.rect(left, top, width, 190).strokeColor(line).stroke()
    doc.font('Helvetica-Bold').fontSize(11).fillColor(ink).text('Signature', left + 16, top + 14)
    if (lease.status === 'signed' && lease.signature) {
      try {
        const png = Buffer.from(lease.signature.split(',')[1], 'base64')
        doc.image(png, left + 16, top + 36, { fit: [220, 80] })
      } catch { /* unreadable image: the typed name and audit details still stand */ }
      doc.font('Helvetica').fontSize(9.5).fillColor('#1F2937')
      const x = left + 260
      doc.text(`Signed by: ${lease.signer_name}`, x, top + 40, { width: width - 280 })
      doc.text(`Tenant: ${info.tenant}${info.idNo ? ` (ID ${info.idNo})` : ''}`, x, doc.y + 2, { width: width - 280 })
      doc.text(`Phone: ${info.phone}`, x, doc.y + 2, { width: width - 280 })
      doc.text(`Date: ${lease.signed_at ? eatDateTime(new Date(lease.signed_at)) : ''}`, x, doc.y + 2, { width: width - 280 })
      doc.moveTo(left + 16, top + 122).lineTo(left + 236, top + 122).strokeColor('#9CA3AF').stroke()
      doc.font('Helvetica').fontSize(7.5).fillColor(muted)
        .text(`Signed electronically through a link sent by SMS to ${info.phone}. Device address ${lease.signer_ip ?? '—'}. Document fingerprint (SHA-256): ${lease.document_hash}`, left + 16, top + 140, { width: width - 32 })
    } else {
      doc.font('Helvetica').fontSize(10).fillColor(muted).text('Not signed yet. The tenant signs through the link sent to their phone.', left + 16, top + 40, { width: width - 32 })
      doc.moveTo(left + 16, top + 122).lineTo(left + 236, top + 122).strokeColor('#9CA3AF').stroke()
      doc.fontSize(8).text('Tenant signature', left + 16, top + 128)
    }
  }

  private async pdfWithSignaturePage(original: Buffer, lease: LeaseAgreement, info: Record<string, string>): Promise<Buffer> {
    const pdf = await PdfLib.load(original)
    const page = pdf.addPage([595.28, 841.89])
    const font = await pdf.embedFont(StandardFonts.Helvetica)
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
    const ink = rgb(0.07, 0.08, 0.09), muted = rgb(0.42, 0.45, 0.5), gold = rgb(0.63, 0.48, 0.12)
    let y = 790
    const text = (s: string, x: number, size: number, f = font, color = ink) => { page.drawText(s.replace(/[^\x20-\x7E]/g, '-'), { x, y, size, font: f, color }) }
    text(`${info.agency.toUpperCase()} - ${BRAND.toUpperCase()}`, 56, 8, bold, gold); y -= 28
    text(`${lease.title} - signature page`, 56, 16, bold); y -= 26
    const rows: Array<[string, string]> = [
      ['Tenant', `${info.tenant}${info.idNo ? ` (ID ${info.idNo})` : ''}`], ['Phone', info.phone],
      ['Premises', `Unit ${info.unit}, ${info.property}, ${info.location}`],
      ['Lease starts', longDate(lease.start_date)], ['Lease ends', lease.end_date ? longDate(lease.end_date) : 'No fixed end date'],
      ['Monthly rent', kes((lease.terms as { rent?: number }).rent)], ['Deposit', kes((lease.terms as { deposit?: number }).deposit)],
    ]
    for (const [k, v] of rows) { text(k, 56, 10, font, muted); text(v, 170, 10); y -= 18 }
    y -= 16
    if (lease.status === 'signed' && lease.signature) {
      text('The tenant has read the attached agreement and signed it electronically.', 56, 10); y -= 20
      try {
        const img = await pdf.embedPng(Buffer.from(lease.signature.split(',')[1], 'base64'))
        const scale = Math.min(240 / img.width, 90 / img.height, 1)
        page.drawImage(img, { x: 56, y: y - img.height * scale, width: img.width * scale, height: img.height * scale })
        y -= img.height * scale + 8
      } catch { /* the typed name and audit details still stand */ }
      page.drawLine({ start: { x: 56, y }, end: { x: 300, y }, thickness: 0.7, color: muted }); y -= 16
      text(`Signed by ${lease.signer_name} on ${lease.signed_at ? eatDateTime(new Date(lease.signed_at)) : ''}`, 56, 10); y -= 22
      text(`Signed through a link sent by SMS to ${info.phone}. Device address ${lease.signer_ip ?? '-'}.`, 56, 8, font, muted); y -= 12
      text(`Document fingerprint (SHA-256): ${lease.document_hash}`, 56, 7, font, muted)
    } else {
      text('Not signed yet. The tenant signs through the link sent to their phone.', 56, 10, font, muted)
    }
    return Buffer.from(await pdf.save())
  }

  async pdfForAgent(agentId: string, id: string) {
    const lease = await LeaseAgreement.findOne({ where: { id, agent_id: agentId } })
    if (!lease) throw new AppError('Lease not found', 404)
    const tenant = await Tenant.findByPk(lease.tenant_id, { attributes: ['full_name'] })
    const file = await this.pdf(lease)
    const slug = (tenant?.full_name ?? 'tenant').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '')
    return { file, name: `Lease-${slug}${lease.status === 'signed' ? '-signed' : ''}.pdf` }
  }

  // ── Files on a tenant's record ──────────────────────────────────────────

  private async ownTenant(agentId: string, tenantId: string) {
    const tenant = await Tenant.findByPk(tenantId, { attributes: ['id', 'unit_id'], include: [{ model: Unit, as: 'unit', attributes: ['id'], include: [{ model: Property, as: 'property', attributes: ['agent_id'] }] }] })
    if (!tenant || ((tenant.unit as Unit)?.property as Property)?.agent_id !== agentId) throw new AppError('Tenant not found', 404)
    return tenant
  }

  /** Signed leases and uploaded files on one tenant's record, newest first. */
  async documents(agentId: string, tenantId: string) {
    await this.ownTenant(agentId, tenantId)
    const [leases, files] = await Promise.all([
      LeaseAgreement.findAll({ where: { tenant_id: tenantId, agent_id: agentId, status: { [Op.ne]: 'cancelled' } }, attributes: { exclude: ['signature', 'body', 'token_hash'] }, order: [['created_at', 'DESC']] }),
      TenantDocument.findAll({ where: { tenant_id: tenantId, agent_id: agentId }, attributes: { exclude: ['data'] }, order: [['created_at', 'DESC']] }),
    ])
    return { leases: leases.map(l => this.summary(l)), files }
  }

  async upload(agentId: string, userId: string, tenantId: string, input: { title?: string; kind?: string; file_base64?: string; file_name?: string; mime?: string }) {
    await this.ownTenant(agentId, tenantId)
    const data = Buffer.from(String(input.file_base64 ?? '').replace(/^data:[^,]+,/, ''), 'base64')
    if (!data.length) throw new AppError('Choose a file', 400)
    if (data.length > MAX_PDF) throw new AppError('The file is larger than 3 MB', 400)
    const head = data.subarray(0, 8)
    const mime = head.subarray(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf'
      : head[0] === 0xFF && head[1] === 0xD8 ? 'image/jpeg'
      : head.subarray(1, 4).toString('latin1') === 'PNG' ? 'image/png' : null
    if (!mime) throw new AppError('Upload a PDF, JPG or PNG file', 400)
    const count = await TenantDocument.count({ where: { tenant_id: tenantId } })
    if (count >= 30) throw new AppError('This tenant already has 30 files — delete one first', 400)
    const title = String(input.title ?? '').trim().slice(0, 160) || String(input.file_name ?? 'Document')
    const kind = ['lease', 'id', 'other'].includes(String(input.kind)) ? String(input.kind) : 'other'
    const doc = await TenantDocument.create({
      agent_id: agentId, tenant_id: tenantId, title, kind, mime, size: data.length, data, created_by: userId,
      file_name: String(input.file_name ?? 'document').replace(/[^\w .()-]/g, '').slice(0, 160) || 'document',
    })
    const j = doc.toJSON() as Record<string, unknown>
    delete j.data
    return j
  }

  async file(agentId: string, tenantId: string, docId: string) {
    const doc = await TenantDocument.findOne({ where: { id: docId, tenant_id: tenantId, agent_id: agentId } })
    if (!doc) throw new AppError('File not found', 404)
    return doc
  }

  async deleteFile(agentId: string, tenantId: string, docId: string) {
    const n = await TenantDocument.destroy({ where: { id: docId, tenant_id: tenantId, agent_id: agentId } })
    if (!n) throw new AppError('File not found', 404)
    return { removed: true }
  }
}

export const leases = new LeaseService()
