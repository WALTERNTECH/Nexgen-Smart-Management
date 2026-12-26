import { Request, Response } from 'express'
import { ReportService } from '@services/ReportService'

/**
 * GET /owner/report/:token — the statement page an owner opens from the
 * link in their SMS (and the agent's "Open owner view"). No login: the signed
 * token is the key. Read-only, printable.
 */
const svc = new ReportService()

function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}
const kes = (n: unknown) => `KES ${Math.round(Number(n ?? 0)).toLocaleString('en-KE')}`

function page(title: string, body: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
  *{box-sizing:border-box} body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#111418;background:#F4F4F1}
  main{max-width:760px;margin:0 auto;padding:28px 16px 56px}
  .card{background:#fff;border:1px solid #E4E4E0;border-radius:8px;padding:20px;margin-bottom:14px}
  .brand{font-weight:800;color:#111418;font-size:15px;letter-spacing:-.01em;margin:-20px -20px 18px;padding:13px 20px;background:#111418;color:#fff;border-radius:7px 7px 0 0;border-bottom:4px solid #E3B62F}
  h1{font-size:27px;font-weight:800;letter-spacing:-.025em;line-height:1.15;margin:0 0 6px} h2{font-size:18px;font-weight:800;margin:0 0 12px} .muted{color:#4B5563;font-size:15px}
  .grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}
  .stat{border:1px solid #D4D4CF;border-radius:6px;padding:12px} .stat b{display:block;font-size:18px;letter-spacing:-.02em;white-space:nowrap} .stat span{color:#4B5563;font-size:14px}
  .rows div{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid #E4E4E0}
  .rows div>:last-child{white-space:nowrap} .rows div:last-child{border:0} .net{font-weight:800;font-size:20px}
  .scroll{overflow-x:auto} table{width:100%;border-collapse:collapse;font-size:15px;min-width:520px}
  th,td{text-align:left;padding:8px 6px;border-bottom:1px solid #E4E4E0;white-space:nowrap}
  th{color:#4B5563;font-weight:700;font-size:14px} td.r,th.r{text-align:right}
  .pill{display:inline-block;padding:2px 8px;border-radius:4px;font-size:13px;font-weight:700}
  .paid{background:#166534;color:#fff}.partial{background:#E3B62F;color:#0B0D10}.unpaid{background:#B42318;color:#fff}.vacant{background:#E4E4E0;color:#111418}
  button{background:#111418;color:#fff;border:0;border-radius:8px;padding:13px 20px;font:inherit;font-weight:700;cursor:pointer}
  @media print{body{background:#fff} button{display:none} .card{border:0;padding:0 0 12px}}
</style></head><body><main>${body}</main></body></html>`
}

export async function ownerStatementPage(req: Request, res: Response): Promise<void> {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'")

  let d: Awaited<ReturnType<ReportService['getByOwnerToken']>>['data']
  try {
    d = (await svc.getByOwnerToken(req.params.token)).data
  } catch (err) {
    const msg = (err as { statusCode?: number }).statusCode === 404
      ? 'This statement is no longer available.'
      : 'This statement link is invalid or has expired. Ask your agent for a new one.'
    res.status(404).send(page('Statement not found', `<div class="card"><div class="brand">FPESA MarketSync</div><h1>Statement not found</h1><p class="muted">${esc(msg)}</p></div>`))
    return
  }

  const f = d.financials
  const units = d.units.map(u => `<tr><td>${esc(u.unit_number)}</td><td>${esc(u.tenant ?? '—')}</td>
    <td class="r">${kes(u.due)}</td><td class="r">${kes(u.paid)}</td><td class="r">${kes(u.balance)}</td>
    <td><span class="pill ${esc(u.status)}">${esc(u.status)}</span></td></tr>`).join('')
  const payments = d.payments.length
    ? d.payments.map(p => `<tr><td>${esc(p.date)}</td><td>${esc(p.unit)}</td><td>${esc(p.tenant ?? '—')}</td><td>${esc(p.method)}</td><td>${esc(p.receipt ?? '—')}</td><td class="r">${kes(p.amount)}</td></tr>`).join('')
    : '<tr><td colspan="6" class="muted">No payments this month.</td></tr>'
  const expenses = d.expenses.length
    ? d.expenses.map(e => `<tr><td>${esc(e.description)}</td><td>${esc(e.unit ?? '—')}</td><td class="r">${kes(e.amount)}</td></tr>`).join('')
    : '<tr><td colspan="3" class="muted">No expenses this month.</td></tr>'

  res.send(page(`${d.property.name} — ${d.period.label}`, `
    <div class="card">
      <div class="brand">FPESA MarketSync · Owner statement</div>
      <h1>${esc(d.property.name)}</h1>
      <p class="muted">${esc(d.period.label)} · ${esc(d.property.location)}${d.owner ? ` · ${esc(d.owner.full_name)}` : ''}</p>
      <div class="grid" style="margin-top:14px">
        <div class="stat"><b>${kes(f.totalCollected)}</b><span>Collected</span></div>
        <div class="stat"><b>${kes(f.netToOwner)}</b><span>Net to you</span></div>
        <div class="stat"><b>${f.collectionRate}%</b><span>Collection rate</span></div>
        <div class="stat"><b>${f.occupied} / ${f.occupied + f.vacant}</b><span>Units occupied</span></div>
      </div>
    </div>
    <div class="card rows">
      <h2>Summary</h2>
      <div><span>Expected this month</span><span>${kes(f.totalExpected)}</span></div>
      <div><span>Collected</span><span>${kes(f.totalCollected)}</span></div>
      <div><span>Fees and charges</span><span>− ${kes(f.platformFeeTotal + f.agentFeeAmount)}</span></div>
      <div><span>Expenses & repairs</span><span>− ${kes(f.maintenanceTotal)}</span></div>
      <div class="net"><span>Net to you</span><span>${kes(f.netToOwner)}</span></div>
      <div><span>Outstanding tenant balances</span><span>${kes(f.arrears)}</span></div>
    </div>
    <div class="card"><h2>Units</h2><div class="scroll"><table>
      <thead><tr><th>Unit</th><th>Tenant</th><th class="r">Due</th><th class="r">Paid</th><th class="r">Balance</th><th>Status</th></tr></thead>
      <tbody>${units}</tbody></table></div></div>
    <div class="card"><h2>Payments received</h2><div class="scroll"><table>
      <thead><tr><th>Date</th><th>Unit</th><th>Tenant</th><th>Method</th><th>Receipt</th><th class="r">Amount</th></tr></thead>
      <tbody>${payments}</tbody></table></div></div>
    <div class="card"><h2>Expenses</h2><div class="scroll"><table style="min-width:0">
      <thead><tr><th>Description</th><th>Unit</th><th class="r">Amount</th></tr></thead>
      <tbody>${expenses}</tbody></table></div></div>
    <p class="muted">Managed by ${esc(d.agent.business_name)}${d.agent.phone ? ` · ${esc(d.agent.phone)}` : ''}</p>
    <button onclick="window.print()">Print or save as PDF</button>`))
}
