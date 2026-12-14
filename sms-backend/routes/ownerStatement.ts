import { Request, Response } from 'express'
import { ReportService } from '@services/ReportService'
import { env } from '@config/env'

/**
 * GET /owner/report/:token — the statement page an owner opens from the link
 * in their WhatsApp/SMS (and from the agent's "Preview"). No login: the signed
 * token is the key. Read-only HTML, printable to PDF from the browser.
 */
const svc = new ReportService()

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December']

function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}
const kes = (n: unknown) => `KES ${Number(n ?? 0).toLocaleString('en-KE', { maximumFractionDigits: 2 })}`

function page(title: string, body: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
  *{box-sizing:border-box} body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1f2937;background:#f3f4f6}
  main{max-width:720px;margin:0 auto;padding:24px 16px 48px}
  .card{background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:20px;margin-bottom:16px}
  h1{font-size:20px;margin:0 0 2px;color:#1E3A5F} .muted{color:#6b7280;font-size:13px}
  .brand{font-weight:700;color:#1E3A5F;letter-spacing:.04em;font-size:12px;text-transform:uppercase;margin-bottom:12px}
  .rows div{display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid #f3f4f6}
  .rows div:last-child{border:0} .net{font-weight:700;color:#166534;font-size:17px}
  table{width:100%;border-collapse:collapse;font-size:14px} th,td{text-align:left;padding:8px 6px;border-bottom:1px solid #f3f4f6}
  th{color:#6b7280;font-weight:600;font-size:12px;text-transform:uppercase} td.r,th.r{text-align:right}
  button{background:#1E3A5F;color:#fff;border:0;border-radius:10px;padding:10px 16px;font:inherit;cursor:pointer}
  @media print{body{background:#fff} button{display:none} .card{border:0;padding:0}}
</style></head><body><main>${body}</main></body></html>`
}

export async function ownerStatementPage(req: Request, res: Response): Promise<void> {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'private, no-store')
  // Allow the inline <style> on this one page (helmet's default CSP blocks it)
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'")

  let data: { report: any; payments: any[] }
  try {
    data = await svc.getByOwnerToken(req.params.token) as typeof data
  } catch (err) {
    const msg = (err as { statusCode?: number }).statusCode === 404
      ? 'This statement is no longer available.'
      : 'This statement link is invalid or has expired. Ask your agent for a new one.'
    res.status(404).send(page('Statement not found', `<div class="card"><h1>Statement not found</h1><p class="muted">${esc(msg)}</p></div>`))
    return
  }

  const r = data.report
  const property = r.property ?? {}
  const period = `${MONTHS[(r.month ?? 1) - 1]} ${r.year}`
  const rows = data.payments.filter((p: any) => !p.is_voided).map((p: any) => `<tr>
      <td>${esc(new Date(p.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))}</td>
      <td>${esc(p.unit?.unit_number)}</td>
      <td>${esc(p.tenant?.full_name ?? '—')}</td>
      <td>${esc(String(p.payment_method).replace('_', ' '))}</td>
      <td class="r">${kes(p.gross_amount)}</td></tr>`).join('')

  res.send(page(`${property.name ?? 'Property'} — ${period} statement`, `
    <div class="card">
      <div class="brand">${esc(env.waltern.companyName)} · Owner statement</div>
      <h1>${esc(property.name)}</h1>
      <div class="muted">${esc(property.location)} · ${esc(period)}${property.owner ? ' · ' + esc(property.owner.full_name) : ''}</div>
    </div>
    <div class="card rows">
      <div><span>Rent expected</span><span>${kes(r.total_expected)}</span></div>
      <div><span>Rent collected</span><span>${kes(r.total_collected)}</span></div>
      <div><span>Collection rate</span><span>${esc(Number(r.collection_rate ?? 0).toFixed(1))}%</span></div>
      <div><span>Platform fee (0.5%)</span><span>− ${kes(r.waltern_fee_total)}</span></div>
      <div><span>Agent management fee</span><span>− ${kes(r.agent_fee_amount)}</span></div>
      <div><span>Maintenance</span><span>− ${kes(r.maintenance_total)}</span></div>
      <div class="net"><span>Net to owner</span><span>${kes(r.net_to_owner)}</span></div>
    </div>
    <div class="card">
      <h1 style="font-size:16px;margin-bottom:8px">Payments received</h1>
      ${rows ? `<table><thead><tr><th>Date</th><th>Unit</th><th>Tenant</th><th>Method</th><th class="r">Amount</th></tr></thead><tbody>${rows}</tbody></table>`
             : '<p class="muted">No payments were recorded for this period.</p>'}
    </div>
    <button onclick="window.print()">Save as PDF / Print</button>
    <p class="muted" style="margin-top:16px">Questions about this statement? Contact your agent or ${esc(env.waltern.supportPhone)}.</p>`))
}
