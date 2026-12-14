// End-to-end smoke test against a running API.
//   API=https://... ADMIN_EMAIL=... ADMIN_PASSWORD=... [CRON_SECRET=...] node tests/smoke.mjs
// Creates a throwaway agent (smoke+<time>@example.com) with an owner, property,
// units, tenant and payment, checks every main screen's endpoints, then deletes it.
const API = (process.env.API ?? 'http://localhost:5055').replace(/\/$/, '')
let failures = 0

async function call(method, path, { token, body, expect = [200, 201] } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  let data = null
  try { data = await res.json() } catch { /* empty */ }
  const ok = [].concat(expect).includes(res.status)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${res.status} ${method} ${path}${ok ? '' : '  ' + JSON.stringify(data).slice(0, 300)}`)
  return data
}

const now = new Date()
const month = now.getMonth() + 1
const year = now.getFullYear()
const monthStr = `${year}-${String(month).padStart(2, '0')}`

await call('GET', '/health')
{
  const r = await fetch(`${API}/owner/report/not-a-token`)
  const ok = r.status === 404 && (await r.text()).includes('Statement not found')
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${r.status} bad statement link shows a page`)
}
await call('GET', '/api/health')

// ── Admin ────────────────────────────────────────────────────────────────────
const adminLogin = await call('POST', '/api/auth/login', { body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } })
const admin = adminLogin?.data?.accessToken ?? adminLogin?.data?.token
await call('POST', '/api/auth/login', { body: { email: process.env.ADMIN_EMAIL, password: 'wrong-password' }, expect: 401 })
for (const p of ['/api/auth/me', '/api/admin/stats', '/api/admin/summary', '/api/admin/activity', '/api/admin/agents',
  '/api/admin/owners', '/api/admin/payments/recent', '/api/admin/users/search?q=a']) {
  await call('GET', p, { token: admin })
}

// ── Agent sign-up ────────────────────────────────────────────────────────────
const email = `smoke+${Date.now()}@example.com`
const password = 'SmokeTest!2345'
await call('POST', '/api/auth/register', { body: { firstName: 'Smoke', lastName: 'Test', email, password, phone: '+254700000001', businessName: 'Smoke Lettings' } })
const login = await call('POST', '/api/auth/login', { body: { email: email.toUpperCase(), password } })
const t = login?.data?.accessToken ?? login?.data?.token
await call('GET', '/api/auth/me', { token: t })
await call('GET', '/api/agents/profile', { token: t })
await call('PATCH', '/api/agents/profile', { token: t, body: { business_name: 'Smoke Lettings Ltd', phone: '+254700000099', waltern_fee_percent: 0, user_id: '00000000-0000-0000-0000-000000000000' } })
{
  const p = await call('GET', '/api/agents/profile', { token: t })
  const fee = Number(p?.data?.agent?.waltern_fee_percent)
  const okFields = p?.data?.phone === '+254700000099' && fee > 0 && p?.data?.agent?.business_name === 'Smoke Lettings Ltd'
  if (!okFields) failures++
  console.log(`${okFields ? 'ok  ' : 'FAIL'} profile: phone saved, platform fee not editable (${p?.data?.phone}, ${fee})`)
}
await call('PATCH', '/api/agents/profile', { token: t, body: { phone: 'not-a-phone' }, expect: 400 })
await call('GET', '/api/agents/stats', { token: t })
await call('GET', '/api/agents/commission', { token: t })

// ── Owner, property, units ───────────────────────────────────────────────────
const owner = await call('POST', '/api/owners', { token: t, body: { full_name: 'Smoke Owner', phone: '+254700000002', email: 'owner@example.com' } })
const ownerId = owner?.data?.id
await call('GET', '/api/owners', { token: t })
const prop = await call('POST', '/api/properties', { token: t, body: { owner_id: ownerId, name: 'Smoke Court', location: 'Nairobi', default_rent: 15000 } })
const propId = prop?.data?.id
await call('POST', `/api/properties/${propId}/rent-groups`, { token: t, body: { name: '1 Bedroom', rent_amount: 15000, unit_count: 3, unit_prefix: 'A', starting_number: 1 } })
const groups = await call('GET', `/api/properties/${propId}/rent-groups`, { token: t })
const groupId = groups?.data?.[0]?.id
if (groupId) await call('PATCH', `/api/rent-groups/${groupId}`, { token: t, body: { rent_amount: 16000 } })
await call('GET', '/api/properties', { token: t })
await call('PATCH', `/api/properties/${propId}`, { token: t, body: { name: 'Smoke Court II', agent_id: '00000000-0000-0000-0000-000000000000' } })
const full = await call('GET', `/api/properties/${propId}`, { token: t })
if (full?.data?.name !== 'Smoke Court II') { failures++; console.log('FAIL property rename / agent_id must be ignored') }
await call('GET', `/api/properties/${propId}/summary`, { token: t })
const units = await call('GET', `/api/units/property/${propId}`, { token: t })
const unitId = (units?.data ?? full?.data?.units ?? [])[0]?.id

// ── Tenant, payments ─────────────────────────────────────────────────────────
const tenant = await call('POST', '/api/tenants', { token: t, body: { unit_id: unitId, full_name: 'Smoke Tenant', phone: '+254700000003', lease_start: now.toISOString().slice(0, 10), deposit_amount: 16000, deposit_paid: true } })
const tenantId = tenant?.data?.id
await call('GET', '/api/tenants', { token: t })
await call('GET', `/api/tenants/${tenantId}`, { token: t })
// Like the web form: no tenant_id — the unit's tenant should be credited
const pay = await call('POST', '/api/payments/manual', { token: t, body: { unit_id: unitId, gross_amount: 16000, month, year, payment_method: 'cash' } })
if (pay?.data?.tenant_id !== tenantId) { failures++; console.log('FAIL payment not credited to the unit\'s tenant') }
await call('GET', '/api/payments', { token: t })
await call('GET', `/api/payments?month=${monthStr}`, { token: t })
await call('GET', '/api/payments/summary', { token: t })
await call('GET', `/api/properties/${propId}/payment-status?month=${monthStr}`, { token: t })
await call('GET', `/api/units/${unitId}/status`, { token: t })

// ── Maintenance, reminders, reports ──────────────────────────────────────────
await call('GET', '/api/maintenance', { token: t })
await call('GET', '/api/reminders/logs', { token: t })
const report = await call('POST', '/api/reports/generate', { token: t, body: { propertyId: propId, monthYear: monthStr } })
await call('GET', '/api/reports', { token: t })
if (report?.data?.owner_token) {
  await call('GET', `/api/reports/owner/${report.data.owner_token}`)
  // The page owners open from the WhatsApp/SMS link
  const r = await fetch(`${API}/owner/report/${report.data.owner_token}`)
  const html = await r.text()
  const ok = r.status === 200 && html.includes('Net to owner') && html.includes('Smoke Court II')
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${r.status} owner statement page`)
}

// ── Admin sees the new agent ─────────────────────────────────────────────────
const agents = await call('GET', '/api/admin/agents', { token: admin })
const mine = agents?.data?.find(a => a.email === email)
if (!mine) { failures++; console.log('FAIL admin list does not show the new agent') }
if (mine) {
  await call('GET', `/api/admin/agents/${mine.agentId}`, { token: admin })
  // Deactivation cuts off an existing session straight away
  await call('PATCH', `/api/admin/agents/${mine.agentId}/deactivate`, { token: admin, body: { reason: 'smoke test' } })
  await call('GET', '/api/properties', { token: t, expect: 401 })
  await call('PATCH', `/api/admin/agents/${mine.agentId}/reactivate`, { token: admin })
  await call('GET', '/api/properties', { token: t })
}
{
  const s = await call('GET', '/api/admin/stats', { token: admin })
  if (!(s?.data?.owners?.total >= 1)) { failures++; console.log('FAIL admin stats: owners total should count the owner') }
}

// ── Cron endpoints ───────────────────────────────────────────────────────────
await call('GET', '/api/cron/reminders', { expect: 401 })
if (process.env.CRON_SECRET) {
  const h = { authorization: `Bearer ${process.env.CRON_SECRET}` }
  for (const j of ['reminders', 'reports', 'b2c-retry']) {
    const r = await fetch(`${API}/api/cron/${j}`, { headers: h })
    const ok = r.status === 200
    if (!ok) failures++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${r.status} cron ${j}  ${(await r.text()).slice(0, 160)}`)
  }
}

// ── Deletes ──────────────────────────────────────────────────────────────────
if (report?.data?.id) await call('DELETE', `/api/reports/${report.data.id}`, { token: t })
if (pay?.data?.id) {
  await call('DELETE', `/api/payments/${pay.data.id}`, { token: t, expect: 400 }) // must void first
  await call('PATCH', `/api/payments/${pay.data.id}/void`, { token: t, body: { reason: 'smoke test' } })
  await call('DELETE', `/api/payments/${pay.data.id}`, { token: t })
}
if (tenantId) await call('DELETE', `/api/tenants/${tenantId}`, { token: t })
// A unit that had a (now vacated) tenant can be deleted
const unit2 = (units?.data ?? [])[1]?.id
if (unit2) {
  const t2 = await call('POST', '/api/tenants', { token: t, body: { unit_id: unit2, full_name: 'Smoke Tenant Two', phone: '+254700000004', lease_start: now.toISOString().slice(0, 10) } })
  if (t2?.data?.id) await call('DELETE', `/api/tenants/${t2.data.id}`, { token: t })
  await call('DELETE', `/api/units/${unit2}`, { token: t })
}
// Owner with properties can't be deleted (clear message, not a 500)
if (ownerId) await call('DELETE', `/api/admin/owners/${ownerId}`, { token: admin, expect: 409 })
if (mine) await call('DELETE', `/api/admin/agents/${mine.agentId}`, { token: admin })

console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED')
process.exit(failures ? 1 : 0)
