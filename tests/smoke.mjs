// End-to-end smoke test against a running API.
//   API=https://... ADMIN_EMAIL=... ADMIN_PASSWORD=... [CRON_SECRET=...] node tests/smoke.mjs
// Creates a throwaway agent (smoke+<time>@example.com) with an owner, property,
// units and tenants; pays rent through the paybill hook; checks billing, meter
// readings, unmatched payments, reports (incl. the PDF) and the admin console's
// endpoints; then deletes the agent and everything it created.
const API = (process.env.API ?? 'http://localhost:5370').replace(/\/$/, '')
let failures = 0
const check = (ok, label) => { if (!ok) failures++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`) }

async function call(method, path, { token, body, expect = [200, 201] } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  let data = null
  try { data = await res.json() } catch { /* empty */ }
  const ok = [].concat(expect).includes(res.status)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${res.status} ${method} ${path.replace(/\/hooks\/pay\/[^/]+/, '/hooks/pay/••••')}${ok ? '' : '  ' + JSON.stringify(data).slice(0, 300)}`)
  return data
}

const nairobi = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const [year, month] = nairobi.split('-').map(Number)
const monthStr = `${year}-${String(month).padStart(2, '0')}`
const run = Date.now().toString().slice(-7)

await call('GET', '/health')
await call('GET', '/api/health')
{
  const r = await fetch(`${API}/owner/report/not-a-token`)
  check(r.status === 404 && (await r.text()).includes('Statement not found'), `${r.status} bad statement link shows a page`)
}

// ── Admin ────────────────────────────────────────────────────────────────────
const adminLogin = await call('POST', '/api/auth/login', { body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } })
const admin = adminLogin?.data?.accessToken
await call('POST', '/api/auth/login', { body: { email: process.env.ADMIN_EMAIL, password: 'wrong-password' }, expect: 401 })
for (const p of ['/api/auth/me', '/api/admin/summary', '/api/admin/agents?search=a', '/api/admin/payments/recent?limit=5',
  '/api/admin/platform/payouts', '/api/admin/platform/payouts?status=sent', '/api/admin/platform/unmatched']) {
  await call('GET', p, { token: admin })
}
const mp = await call('GET', '/api/admin/platform/mpesa', { token: admin })
const hook = (mp?.data?.confirmationUrl ?? '').replace(/^https?:\/\/[^/]+/, '').replace(/\/c2b\/confirm$/, '')
check(/^\/hooks\/pay\/[0-9a-f]{20,}$/.test(hook), 'admin sees the paybill confirmation URL')
check(!/"(consumerSecret|passkey|securityCredential)"\s*:\s*"/.test(JSON.stringify(mp?.data ?? {})), 'M-Pesa status never returns secrets')
await call('PUT', '/api/admin/platform/mpesa', { token: admin, body: { shortcode: '12' }, expect: [400, 403] })

// ── Agent sign-up ────────────────────────────────────────────────────────────
const email = `smoke+${run}@example.com`
const password = 'SmokeTest!2345'
const reg = {
  firstName: 'Smoke', lastName: 'Test', email, password, phone: '0700000001', businessName: 'Smoke Lettings',
  officeLocation: 'Westlands, Nairobi', payoutBank: 'equity', payoutAccount: '0123456789', payoutAccountName: 'Smoke Lettings',
}
await call('POST', '/api/auth/register', { body: { ...reg, phone: '12345' }, expect: 400 })
await call('POST', '/api/auth/register', { body: { ...reg, payoutAccount: '' }, expect: 400 })
await call('POST', '/api/auth/register', { body: reg })
await call('POST', '/api/auth/register', { body: reg, expect: 409 })
const login = await call('POST', '/api/auth/login', { body: { email: email.toUpperCase(), password } })
const t = login?.data?.accessToken
await call('GET', '/api/auth/me', { token: t })
{
  const p = await call('GET', '/api/agents/profile', { token: t })
  const a = p?.data?.agent ?? p?.data
  check(JSON.stringify(p).includes('+254700000001'), 'phone saved as +254')
  check(a?.payout_paybill === '247247' && a?.payout_account === '0123456789', 'payout bank saved at sign-up')
  check(!JSON.stringify(p).includes('password_hash'), 'profile does not leak the password hash')
}
await call('PATCH', '/api/agents/profile', { token: t, body: { business_name: 'Smoke Lettings Ltd', platform_fee_percent: 0 } })
{
  const p = await call('GET', '/api/agents/profile', { token: t })
  const a = p?.data?.agent ?? p?.data
  check(Number(a?.platform_fee_percent) > 0 && a?.business_name === 'Smoke Lettings Ltd', 'platform fee not editable by the agent')
}
await call('PATCH', '/api/agents/profile', { token: t, body: { phone: 'not-a-phone' }, expect: 400 })
await call('GET', '/api/meta/banks', { token: t })
await call('GET', '/api/meta/payments', { token: t })
await call('GET', '/api/agents/stats', { token: t })

// ── Owner, property, units ───────────────────────────────────────────────────
await call('POST', '/api/owners', { token: t, body: { full_name: 'Bad Phone', phone: '123' }, expect: 400 })
const owner = await call('POST', '/api/owners', { token: t, body: { full_name: 'Smoke Owner', phone: '0700000002', email: 'owner@example.com' } })
const ownerId = owner?.data?.id
await call('GET', '/api/owners', { token: t })
const prop = await call('POST', '/api/properties', { token: t, body: {
  owner_id: ownerId, name: 'Smoke Court', location: 'Nairobi', default_rent: 15000,
  rent_due_day: 5, service_charge: 500, water_billing: 'metered', water_rate: 150, electricity_billing: 'none',
} })
const propId = prop?.data?.id
const payCode = prop?.data?.pay_code
check(/^[A-Z0-9]{4}$/.test(payCode ?? ''), `property has a pay code (${payCode})`)
await call('POST', `/api/properties/${propId}/rent-groups`, { token: t, body: { name: '1 Bedroom', rent_amount: 15000, unit_count: 3, unit_prefix: 'A', starting_number: 1 } })
const groups = await call('GET', `/api/properties/${propId}/rent-groups`, { token: t })
const groupId = groups?.data?.[0]?.id
if (groupId) {
  await call('PATCH', `/api/rent-groups/${groupId}`, { token: t, body: { rent_amount: 16000 } })
  await call('POST', `/api/rent-groups/${groupId}/units`, { token: t, body: { count: 1, prefix: 'A', starting_number: 1 }, expect: [400, 409] }) // A1 exists
  await call('POST', `/api/rent-groups/${groupId}/units`, { token: t, body: { count: 1, prefix: 'A', starting_number: 4 } })
}
await call('GET', '/api/properties', { token: t })
await call('PATCH', `/api/properties/${propId}`, { token: t, body: { name: 'Smoke Court II', agent_id: '00000000-0000-0000-0000-000000000000' } })
const full = await call('GET', `/api/properties/${propId}`, { token: t })
check(full?.data?.name === 'Smoke Court II', 'property rename saved, agent_id ignored')
const units = (await call('GET', `/api/units/property/${propId}`, { token: t }))?.data ?? []
check(units.length === 4, `4 units (${units.map(u => u.unit_number).join(',')})`)
const [u1, u2, u3] = units.slice().sort((a, b) => a.unit_number.localeCompare(b.unit_number))

// ── Tenants ──────────────────────────────────────────────────────────────────
const tenant = await call('POST', '/api/tenants', { token: t, body: { unit_id: u1.id, full_name: 'Smoke Tenant', phone: '0700000003', lease_start: `${monthStr}-01`, deposit_amount: 16000, deposit_paid: true } })
const tenantId = tenant?.data?.id
await call('POST', '/api/tenants', { token: t, body: { unit_id: u1.id, full_name: 'Second On Same Unit', phone: '0700000005', lease_start: `${monthStr}-01` }, expect: [400, 409] })
const tenant2 = await call('POST', '/api/tenants', { token: t, body: { unit_id: u2.id, full_name: 'Smoke Tenant Two', phone: '0700000004', lease_start: `${monthStr}-02`, deposit_amount: 15000, deposit_paid: true } })
const tenant2Id = tenant2?.data?.id
{
  const l = await call('GET', '/api/tenants?sort=recent&status=active', { token: t })
  check(Array.isArray(l?.data) && l?.meta?.total === 2 && l.data[0]?.id === tenant2Id, 'tenants list: latest move-in first, with meta')
}
await call('GET', `/api/tenants/${tenantId}`, { token: t })

// ── Rent board, paybill payment, fee split ───────────────────────────────────
let board = (await call('GET', `/api/billing/board/${propId}?month=${monthStr}`, { token: t }))?.data
let row = board?.units?.find(r => r.unit_id === u1.id)
check(row?.status === 'unpaid' && row?.rent_due === 16500, `board: tenant owes rent + service charge (${row?.status}, ${row?.rent_due})`)
check(row?.account === `${payCode}${u1.unit_number.toUpperCase()}`, `paybill account number ${row?.account}`)

const transId = `SMK${run}A`
const transTime = `${monthStr.replace('-', '')}10120000`
await call('POST', `/hooks/pay/not-the-token/c2b/confirm`, { body: { TransID: 'FAKE1', TransAmount: '100', BillRefNumber: row?.account }, expect: 404 })
await call('POST', `${hook}/c2b/validate`, { body: {} })
await call('POST', `${hook}/c2b/confirm`, { body: { TransID: transId, TransAmount: '16500.00', BillRefNumber: row?.account?.toLowerCase(), MSISDN: '254700000003', FirstName: 'SMOKE', TransTime: transTime } })
await call('POST', `${hook}/c2b/confirm`, { body: { TransID: transId, TransAmount: '16500.00', BillRefNumber: row?.account, MSISDN: '254700000003', TransTime: transTime } }) // Safaricom retry
board = (await call('GET', `/api/billing/board/${propId}?month=${monthStr}`, { token: t }))?.data
row = board?.units?.find(r => r.unit_id === u1.id)
check(row?.status === 'paid' && row?.amount_paid === 16500, `paybill payment marks the tenant paid (${row?.status}, ${row?.amount_paid})`)
const pays = await call('GET', `/api/payments?month=${monthStr}`, { token: t })
const paid = (pays?.data ?? []).filter(p => p.mpesa_receipt === transId)
check(paid.length === 1, 'duplicate confirmation recorded once')
const p1 = paid[0]
check(p1 && p1.platform_fee === Math.floor(16500 * 0.005) && p1.agent_amount === 16500 - p1.platform_fee, `0.5% fee split (fee ${p1?.platform_fee}, agent ${p1?.agent_amount})`)
check(p1 && ['held', 'processing', 'pending', 'sent'].includes(p1.payout_status), `payout queued (${p1?.payout_status}${p1?.payout_error ? ': ' + p1.payout_error : ''})`)
check(pays?.meta?.total >= 1, 'payments list has meta')
await call('PATCH', `/api/payments/${p1?.id}/void`, { token: t, body: { reason: 'smoke' }, expect: 400 }) // paybill money can't be voided by the agent

// Wrong unit typed from a tenant's own phone → recorded on that tenant's unit
const transId3 = `SMK${run}C`
await call('POST', `${hook}/c2b/confirm`, { body: { TransID: transId3, TransAmount: '700', BillRefNumber: `${payCode}Z98`, MSISDN: '254700000004', TransTime: transTime } })
const byPhone = ((await call('GET', `/api/payments?month=${monthStr}`, { token: t }))?.data ?? []).find(p => p.mpesa_receipt === transId3)
check(byPhone?.unit_id === u2.id, 'wrong unit from a tenant\'s phone → recorded on that tenant\'s unit')

// Wrong unit typed → unmatched; agent assigns it
const transId2 = `SMK${run}B`
await call('POST', `${hook}/c2b/confirm`, { body: { TransID: transId2, TransAmount: '5000', BillRefNumber: `${payCode}Z99`, MSISDN: '254700000098', TransTime: transTime } })
const un = await call('GET', '/api/payments/unmatched', { token: t })
const s = (un?.data ?? []).find(x => x.trans_id === transId2)
check(!!s, 'unmatched payment shows for the agent whose code was typed')
if (s) await call('POST', `/api/payments/unmatched/${s.id}/assign`, { token: t, body: { unitId: u2.id } })
board = (await call('GET', `/api/billing/board/${propId}?month=${monthStr}`, { token: t }))?.data
row = board?.units?.find(r => r.unit_id === u2.id)
check(row?.status === 'partial' && row?.amount_paid === 5700, `assigned payment credits the unit (5000 + the 700 matched by phone) (${row?.status}, ${row?.amount_paid})`)

// Manual cash payment
const cash = await call('POST', '/api/payments/manual', { token: t, body: { unit_id: u2.id, gross_amount: 2000, month, year, payment_method: 'cash' } })
check(cash?.data?.tenant_id === tenant2Id && cash?.data?.payout_status === 'none', 'cash payment credited to the unit\'s tenant, not paid out')
await call('GET', '/api/payments/summary', { token: t })

// ── Water meter, statement, charges ──────────────────────────────────────────
await call('GET', `/api/billing/readings/${propId}?utility=water&month=${monthStr}`, { token: t })
await call('POST', `/api/billing/readings/${propId}`, { token: t, body: { utility: 'water', month: monthStr, rate: 150, readings: [{ unit_id: u1.id, previous_reading: 100, current_reading: 112 }] } })
{
  const st = await call('GET', `/api/billing/statement/${tenantId}`, { token: t })
  check(/water/i.test(JSON.stringify(st?.data ?? {})) && st?.data?.totals?.balance === 1800, `water bill 12 units × 150 on the statement (balance ${st?.data?.totals?.balance})`)
}
const ch = await call('POST', '/api/billing/charges', { token: t, body: { tenant_id: tenantId, amount: 700, description: 'Key replacement' } })
if (ch?.data?.id) await call('POST', `/api/billing/charges/${ch.data.id}/waive`, { token: t })
await call('GET', '/api/billing/overview', { token: t })

// ── Expenses, reminders, reports ─────────────────────────────────────────────
await call('POST', '/api/maintenance', { token: t, body: { property_id: propId, unit_id: u3.id, description: 'Fix tap', amount: 1200, month, year } })
await call('GET', '/api/maintenance', { token: t })
await call('GET', '/api/reminders/logs', { token: t })
const report = await call('POST', '/api/reports/generate', { token: t, body: { propertyId: propId, monthYear: monthStr } })
await call('GET', '/api/reports', { token: t })
if (report?.data?.id) {
  await call('GET', `/api/reports/${report.data.id}/details`, { token: t })
  const r = await fetch(`${API}/api/reports/${report.data.id}/pdf`, { headers: { authorization: `Bearer ${t}` } })
  const buf = Buffer.from(await r.arrayBuffer())
  check(r.status === 200 && buf.subarray(0, 4).toString() === '%PDF' && /attachment/.test(r.headers.get('content-disposition') ?? ''), `${r.status} report PDF download (${buf.length} bytes)`)
}
if (report?.data?.owner_token) {
  await call('GET', `/api/reports/owner/${report.data.owner_token}`)
  const r = await fetch(`${API}/owner/report/${report.data.owner_token}`)
  const html = await r.text()
  check(r.status === 200 && html.includes('Smoke Court II') && html.includes('FPESA MarketSync') && !/waltern/i.test(html), `${r.status} owner statement page`)
}

// ── Move out ─────────────────────────────────────────────────────────────────
await call('POST', `/api/tenants/${tenant2Id}/move-out`, { token: t, body: { move_out_date: nairobi, deposit_refunded: 0, note: 'smoke' } })
{
  const l = await call('GET', '/api/tenants?status=former', { token: t })
  check(l?.data?.some(x => x.id === tenant2Id), 'moved-out tenant listed under former')
}

// ── Admin sees the new agent ─────────────────────────────────────────────────
const agents = await call('GET', `/api/admin/agents?search=${encodeURIComponent(email)}`, { token: admin })
const mine = agents?.data?.find(a => a.email === email)
check(!!mine && mine.payoutReady === true, 'admin list shows the new agent with a payout bank')
if (mine) {
  await call('GET', `/api/admin/agents/${mine.agentId}`, { token: admin })
  await call('PATCH', `/api/admin/agents/${mine.agentId}/deactivate`, { token: admin, body: { reason: 'smoke test' } })
  await call('GET', '/api/properties', { token: t, expect: 401 })
  await call('PATCH', `/api/admin/agents/${mine.agentId}/reactivate`, { token: admin })
  await call('GET', '/api/properties', { token: t })
}
{
  const p = await call('GET', '/api/admin/platform/payouts', { token: admin })
  check((p?.data ?? []).some(x => x.mpesa_receipt === transId), 'admin payouts page shows the paybill payment')
}

// ── Cron endpoints ───────────────────────────────────────────────────────────
await call('GET', '/api/cron/reminders', { expect: 401 })
if (process.env.CRON_SECRET) {
  const h = { authorization: `Bearer ${process.env.CRON_SECRET}` }
  for (const j of ['reminders', 'reports', 'payouts', 'b2c-retry', 'billing']) {
    const r = await fetch(`${API}/api/cron/${j}`, { headers: h })
    check(r.status === 200, `${r.status} cron ${j}  ${(await r.text()).slice(0, 140)}`)
  }
}

// ── Clean up ─────────────────────────────────────────────────────────────────
if (report?.data?.id) await call('DELETE', `/api/reports/${report.data.id}`, { token: t })
if (cash?.data?.id) {
  await call('DELETE', `/api/payments/${cash.data.id}`, { token: t, expect: 400 }) // must void first
  await call('PATCH', `/api/payments/${cash.data.id}/void`, { token: t, body: { reason: 'smoke test' } })
  await call('DELETE', `/api/payments/${cash.data.id}`, { token: t })
}
await call('DELETE', `/api/units/${u3.id}`, { token: t })
if (ownerId) await call('DELETE', `/api/admin/owners/${ownerId}`, { token: admin, expect: 409 }) // still has a property
if (mine) await call('DELETE', `/api/admin/agents/${mine.agentId}`, { token: admin })
await call('POST', '/api/auth/login', { body: { email, password }, expect: 401 })

console.log(`\nSmoke receipts: ${transId}, ${transId2}`)
console.log(failures ? `${failures} FAILED` : 'ALL PASSED')
process.exit(failures ? 1 : 0)
