import PDFDocument from 'pdfkit'
import jwt from 'jsonwebtoken'
import { OwnerReport, Property, Payment, Maintenance, Owner, Agent, Unit, Tenant, User } from '@models/index'
import { NotificationService } from './NotificationService'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import { env } from '@config/env'
import { billing } from './BillingService'
import { publicLinkUrl } from './MpesaService'
import { email as mailer } from './EmailService'

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const kes = (n: number) => `KES ${Math.round(n).toLocaleString('en-KE')}`
const BRAND = 'FPESA MarketSync'

export interface ReportData {
  property: { id: string; name: string; location: string; pay_code: string | null }
  owner: { full_name: string; phone: string; email: string | null } | null
  agent: { business_name: string; phone: string | null; email: string | null }
  period: { year: number; month: number; label: string }
  units: Array<{ unit_number: string; tenant: string | null; due: number; paid: number; balance: number; status: string }>
  payments: Array<{ date: string; unit: string; tenant: string | null; method: string; receipt: string | null; amount: number }>
  expenses: Array<{ description: string; unit: string | null; amount: number }>
  financials: {
    totalExpected: number; totalCollected: number; platformFeeTotal: number; agentFeeAmount: number
    agentFeePercent: number; maintenanceTotal: number; netToOwner: number; collectionRate: number; arrears: number
    occupied: number; vacant: number
  }
}

const METHOD: Record<string, string> = { paybill: 'M-Pesa', mpesa_stk: 'M-Pesa', cash: 'Cash', bank: 'Bank', kopokopo: 'M-Pesa' }

export class ReportService {
  private notif = new NotificationService()

  async list(agentId: string, filters: Record<string, unknown>): Promise<OwnerReport[]> {
    const where: Record<string, unknown> = {}
    if (filters.month && filters.year) {
      where.month = Number(filters.month)
      where.year = Number(filters.year)
    }
    if (filters.propertyId) where.property_id = filters.propertyId
    return OwnerReport.findAll({
      where,
      include: [{ model: Property, as: 'property', attributes: ['id', 'name', 'location'], where: { agent_id: agentId }, required: true }],
      order: [['year', 'DESC'], ['month', 'DESC'], ['created_at', 'DESC']],
      limit: 120,
    })
  }

  /** All figures for one property and month, from the live records. */
  async build(agentId: string, propertyId: string, year: number, month: number, ready?: Awaited<ReturnType<typeof billing.board>>): Promise<ReportData> {
    const agent = await Agent.findByPk(agentId, { include: [{ model: User, as: 'user', attributes: ['email', 'phone'] }] })
    if (!agent) throw new AppError('Agent not found', 404)
    const property = await Property.findOne({ where: { id: propertyId, agent_id: agentId }, include: [{ model: Owner, as: 'owner' }] })
    if (!property) throw new AppError('Property not found', 404)

    const board = ready ?? await billing.board(agentId, propertyId, `${year}-${month}`)
    const payments = await Payment.findAll({
      where: { property_id: propertyId, month, year, is_voided: false },
      include: [
        { model: Unit, as: 'unit', attributes: ['unit_number'] },
        { model: Tenant, as: 'tenant', attributes: ['full_name'] },
      ],
      order: [['created_at', 'ASC']],
    })
    const expenses = await Maintenance.findAll({
      where: { property_id: propertyId, month, year },
      include: [{ model: Unit, as: 'unit', attributes: ['unit_number'] }],
    })
    const totalCollected = payments.reduce((s, p) => s + p.gross_amount, 0)
    const platformFeeTotal = payments.reduce((s, p) => s + p.platform_fee, 0)
    const agentFeePercent = Number(agent.agent_fee_percent ?? 10)
    const agentFeeAmount = Math.floor(totalCollected * agentFeePercent / 100)
    const maintenanceTotal = expenses.reduce((s, m) => s + m.amount, 0)
    const totalExpected = board.summary.total_expected
    const owner = property.owner as Owner | undefined
    const user = agent.user as User | undefined
    return {
      property: { id: property.id, name: property.name, location: property.location, pay_code: property.pay_code },
      owner: owner ? { full_name: owner.full_name, phone: owner.phone, email: owner.email ?? null } : null,
      agent: { business_name: agent.business_name, phone: user?.phone ?? null, email: user?.email ?? null },
      period: { year, month, label: `${MONTHS[month - 1]} ${year}` },
      units: board.units.map(u => ({
        unit_number: u.unit_number, tenant: u.tenant?.name ?? null,
        due: u.rent_due, paid: u.amount_paid, balance: u.balance, status: u.status,
      })),
      payments: payments.map(p => ({
        date: new Date(p.created_at).toISOString().slice(0, 10),
        unit: (p.unit as Unit | undefined)?.unit_number ?? '',
        tenant: (p.tenant as Tenant | undefined)?.full_name ?? null,
        method: METHOD[p.payment_method] ?? p.payment_method,
        receipt: p.mpesa_receipt, amount: p.gross_amount,
      })),
      expenses: expenses.map(m => ({ description: m.description, unit: (m.unit as Unit | undefined)?.unit_number ?? null, amount: m.amount })),
      financials: {
        totalExpected, totalCollected, platformFeeTotal, agentFeeAmount, agentFeePercent, maintenanceTotal,
        netToOwner: totalCollected - platformFeeTotal - agentFeeAmount - maintenanceTotal,
        collectionRate: totalExpected > 0 ? Math.round((totalCollected / totalExpected) * 100) : 0,
        arrears: board.summary.total_arrears,
        occupied: board.summary.total_units - board.summary.vacant,
        vacant: board.summary.vacant,
      },
    }
  }

  /**
   * Creates the month's report, or brings an existing one up to date, so a
   * report always reflects the latest payments and expenses.
   */
  async generate(agentId: string, data: { propertyId: string; monthYear: string }): Promise<OwnerReport> {
    if (!/^\d{4}-\d{1,2}$/.test(String(data.monthYear ?? ''))) throw new AppError('Choose a month', 400)
    const [year, month] = data.monthYear.split('-').map(Number)
    const d = await this.build(agentId, data.propertyId, year, month)
    const f = d.financials
    const values = {
      total_expected: f.totalExpected,
      total_collected: f.totalCollected,
      platform_fee_total: f.platformFeeTotal,
      agent_fee_amount: f.agentFeeAmount,
      maintenance_total: f.maintenanceTotal,
      net_to_owner: f.netToOwner,
      collection_rate: f.collectionRate,
    }
    const existing = await OwnerReport.findOne({ where: { property_id: data.propertyId, month, year } })
    const owner_token = jwt.sign({ type: 'owner_report', propertyId: data.propertyId, month, year }, env.jwt.ownerSecret, { expiresIn: '90d' })
    if (existing) {
      await existing.update({ ...values, owner_token, pdf_url: null })
      return existing.reload({ include: [{ model: Property, as: 'property', attributes: ['id', 'name', 'location'] }] })
    }
    const report = await OwnerReport.create({ property_id: data.propertyId, month, year, ...values, owner_token, pdf_url: null })
    logger.info(`Report saved — ${d.property.name} ${d.period.label}: collected ${f.totalCollected}, net ${f.netToOwner}`)
    return report.reload({ include: [{ model: Property, as: 'property', attributes: ['id', 'name', 'location'] }] })
  }

  private async owned(agentId: string, reportId: string): Promise<OwnerReport> {
    const report = await OwnerReport.findByPk(reportId, { include: [{ model: Property, as: 'property' }] })
    if (!report || (report.property as Property | undefined)?.agent_id !== agentId) throw new AppError('Report not found', 404)
    return report
  }

  async details(agentId: string, reportId: string) {
    const report = await this.owned(agentId, reportId)
    const data = await this.build(agentId, report.property_id, report.year, report.month)
    return { report, data, statementUrl: report.owner_token ? `${publicLinkUrl()}/owner/report/${report.owner_token}` : null }
  }

  async sendToOwner(agentId: string, reportId: string): Promise<{ sentTo: string }> {
    const report = await this.owned(agentId, reportId)
    const fresh = await this.generate(agentId, { propertyId: report.property_id, monthYear: `${report.year}-${report.month}` })
    const property = await Property.findByPk(report.property_id, { include: [{ model: Owner, as: 'owner' }] })
    const owner = property?.owner as Owner | undefined
    if (!owner?.phone) throw new AppError('The owner has no phone number on file', 400)
    const label = `${MONTHS[fresh.month - 1]} ${fresh.year}`
    const message =
      `Dear ${owner.full_name}, your ${label} statement for ${property!.name} is ready. ` +
      `Collected ${kes(fresh.total_collected)}, net to you ${kes(fresh.net_to_owner)}. ` +
      `View: ${publicLinkUrl()}/owner/report/${fresh.owner_token}`
    await this.notif.sendSms(owner.phone, message)
    await fresh.update({ sent_at: new Date() })
    // By email as well when the landlord has one on file; the SMS already did the job
    if (owner.email) {
      const agent = await Agent.findByPk(agentId, { attributes: ['business_name'] })
      await mailer.send({
        to: owner.email,
        subject: `${label} statement: ${property!.name}`,
        preheader: `Net to you ${kes(fresh.net_to_owner)}.`,
        heading: `${property!.name}, ${label}`,
        lines: [`Dear ${owner.full_name}, here is your statement from ${agent?.business_name ?? 'your agent'}.`],
        facts: [
          { label: 'Rent expected', value: kes(fresh.total_expected) },
          { label: 'Collected', value: kes(fresh.total_collected) },
          { label: 'Fees and charges', value: kes(fresh.platform_fee_total + fresh.agent_fee_amount) },
          { label: 'Expenses & repairs', value: kes(fresh.maintenance_total) },
          { label: 'Net to you', value: kes(fresh.net_to_owner) },
        ],
        button: { label: 'View the full statement', url: `${publicLinkUrl()}/owner/report/${fresh.owner_token}` },
        footnote: 'The link is private to you and works for 90 days.',
      })
    }
    logger.info(`Report ${reportId} sent to owner ${owner.id}`)
    return { sentTo: owner.phone }
  }

  /** Owner's link: the signed token is the key. */
  async getByOwnerToken(token: string): Promise<{ report: OwnerReport; data: ReportData }> {
    let decoded: { propertyId: string; month: number; year: number }
    try {
      decoded = jwt.verify(token, env.jwt.ownerSecret) as typeof decoded
    } catch {
      throw new AppError('Invalid or expired report link', 401)
    }
    const report = await OwnerReport.findOne({
      where: { property_id: decoded.propertyId, month: decoded.month, year: decoded.year },
      include: [{ model: Property, as: 'property' }],
    })
    if (!report) throw new AppError('Report not found', 404)
    const property = report.property as Property
    const data = await this.build(property.agent_id, property.id, report.year, report.month)
    return { report, data }
  }

  async deleteReport(agentId: string, reportId: string): Promise<void> {
    const report = await this.owned(agentId, reportId)
    await report.destroy()
  }

  /** The statement as a PDF document. */
  async pdf(agentId: string, reportId: string): Promise<{ buffer: Buffer; filename: string }> {
    const report = await this.owned(agentId, reportId)
    const d = await this.build(agentId, report.property_id, report.year, report.month)
    const buffer = await renderStatementPdf(d)
    const safe = d.property.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')
    return { buffer, filename: `${safe}-statement-${d.period.year}-${String(d.period.month).padStart(2, '0')}.pdf` }
  }
}

/** A clean, printable A4 statement. */
export function renderStatementPdf(d: ReportData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `${d.property.name} — ${d.period.label}`, Author: BRAND } })
    const chunks: Buffer[] = []
    doc.on('data', c => chunks.push(c as Buffer))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)

    const ink = '#111418', muted = '#6B7280', line = '#E5E7EB', accent = '#A07A1F'
    const left = 48, width = doc.page.width - 96

    doc.fillColor(accent).fontSize(8).font('Helvetica-Bold').text(BRAND.toUpperCase(), left, 48, { characterSpacing: 1.5 })
    doc.moveDown(0.6)
    doc.fillColor(ink).fontSize(20).text('Owner statement')
    doc.fillColor(muted).fontSize(10).font('Helvetica').text(`${d.property.name} · ${d.property.location}`)
    doc.text(`Period: ${d.period.label}`)
    if (d.owner) doc.text(`Owner: ${d.owner.full_name}`)
    doc.text(`Managed by: ${d.agent.business_name}${d.agent.phone ? ` · ${d.agent.phone}` : ''}`)
    doc.moveDown(1)

    const f = d.financials
    const rows: Array<[string, string, boolean?]> = [
      ['Expected this month', kes(f.totalExpected)],
      ['Collected', kes(f.totalCollected)],
      ['Collection rate', `${f.collectionRate}%`],
      ['Fees and charges', `− ${kes(f.platformFeeTotal + f.agentFeeAmount)}`],
      ['Expenses & repairs', `− ${kes(f.maintenanceTotal)}`],
      ['Net to owner', kes(f.netToOwner), true],
      ['Outstanding tenant balances', kes(f.arrears)],
      ['Occupied / vacant units', `${f.occupied} / ${f.vacant}`],
    ]
    let y = doc.y
    doc.rect(left, y, width, rows.length * 22 + 12).strokeColor(line).lineWidth(1).stroke()
    y += 8
    for (const [label, value, strong] of rows) {
      doc.font(strong ? 'Helvetica-Bold' : 'Helvetica').fontSize(strong ? 11 : 10).fillColor(strong ? ink : '#374151')
      doc.text(label, left + 14, y, { width: width / 2 })
      doc.text(value, left + width / 2, y, { width: width / 2 - 14, align: 'right' })
      y += 22
    }
    doc.y = y + 18

    const table = (title: string, headers: string[], widths: number[], data: string[][], alignRight: number[]) => {
      if (doc.y > doc.page.height - 140) doc.addPage()
      doc.font('Helvetica-Bold').fontSize(11).fillColor(ink).text(title, left, doc.y)
      doc.moveDown(0.4)
      const draw = (cells: string[], bold: boolean) => {
        if (doc.y > doc.page.height - 70) doc.addPage()
        let x = left
        const top = doc.y
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 8 : 9).fillColor(bold ? muted : '#1F2937')
        cells.forEach((c, i) => {
          doc.text(c, x + 4, top, { width: widths[i] - 8, align: alignRight.includes(i) ? 'right' : 'left', lineBreak: false, ellipsis: true })
          x += widths[i]
        })
        doc.moveTo(left, top + 15).lineTo(left + width, top + 15).strokeColor(line).stroke()
        doc.y = top + 20
      }
      draw(headers, true)
      if (!data.length) draw(['None this month', ...headers.slice(1).map(() => '')], false)
      data.forEach(r => draw(r, false))
      doc.moveDown(0.8)
    }
    const w = width
    table('Units', ['Unit', 'Tenant', 'Due', 'Paid', 'Balance', 'Status'],
      [w * 0.12, w * 0.32, w * 0.14, w * 0.14, w * 0.14, w * 0.14],
      d.units.map(u => [u.unit_number, u.tenant ?? '—', kes(u.due), kes(u.paid), kes(u.balance), u.status]), [2, 3, 4])
    table('Payments received', ['Date', 'Unit', 'Tenant', 'Method', 'Receipt', 'Amount'],
      [w * 0.14, w * 0.1, w * 0.28, w * 0.12, w * 0.18, w * 0.18],
      d.payments.map(p => [p.date, p.unit, p.tenant ?? '—', p.method, p.receipt ?? '—', kes(p.amount)]), [5])
    table('Expenses', ['Description', 'Unit', 'Amount'], [w * 0.6, w * 0.2, w * 0.2],
      d.expenses.map(e => [e.description, e.unit ?? '—', kes(e.amount)]), [2])

    doc.font('Helvetica').fontSize(8).fillColor(muted)
      .text(`Generated ${new Date().toLocaleString('en-KE', { timeZone: 'Africa/Nairobi' })} · ${BRAND}`, left, doc.page.height - 60, { width, align: 'center' })
    doc.end()
  })
}
