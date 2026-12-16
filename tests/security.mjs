// Shared-paybill matching, sign-in security and console settings, against a running API.
//   API=https://... ADMIN_EMAIL=... ADMIN_PASSWORD=... node tests/security.mjs
// Creates a throwaway agent (sec+<time>@example.com) and admin (sectmp+<time>@example.com),
// pays to the paybill hook with rent and non-rent accounts, then deletes the agent.
// Test addresses (@example.com) and numbers (+2547000000xx) never get real email or SMS.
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
const claims = (jwt) => JSON.parse(Buffer.from(String(jwt).split('.')[1] ?? '', 'base64url').toString() || '{}')
const run = Date.now().toString().slice(-7)

// ── Admin and the paybill hook ───────────────────────────────────────────────
const adminLogin = await call('POST', '/api/auth/login', { body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } })
const admin = adminLogin?.data?.accessToken
{
  const c = claims(admin)
  check(c.exp - c.iat === 12 * 3600, `admin sessions last 12 hours (${(c.exp - c.iat) / 3600}h)`)
}
const mp = await call('GET', '/api/admin/platform/mpesa', { token: admin })
const hook = (mp?.data?.confirmationUrl ?? '').replace(/^https?:\/\/[^/]+/, '').replace(/\/c2b\/confirm$/, '')
check(/^\/hooks\/pay\/[0-9a-f]{20,}$/.test(hook), 'paybill hook found')

// ── Agent with "Kilimani Apartments", unit A20 ───────────────────────────────
const email = `sec+${run}@example.com`
const password = 'SecTest!2345'
await call('POST', '/api/auth/register', { body: { firstName: 'Sec', lastName: 'Test', email, password, phone: '0700000011', businessName: 'Sec Lettings', officeLocation: 'Kilimani', payoutBank: 'equity', payoutAccount: '0123456789', payoutAccountName: 'Sec Lettings' } })
await call('POST', '/api/auth/register', { body: { firstName: 'No', lastName: 'Email', password, phone: '0700000012', businessName: 'X', payoutBank: 'equity', payoutAccount: '0123456789', payoutAccountName: 'X' }, expect: 400 })
const tA = (await call('POST', '/api/auth/login', { body: { email, password } }))?.data?.accessToken
const tB = (await call('POST', '/api/auth/login', { body: { email, password } }))?.data?.accessToken
const owner = await call('POST', '/api/owners', { token: tA, body: { full_name: 'Sec Owner', phone: '0700000013' } })
const prop = await call('POST', '/api/properties', { token: tA, body: { owner_id: owner?.data?.id, name: 'Kilimani Apartments', location: 'Kilimani', default_rent: 20000, rent_due_day: 5 } })
const propId = prop?.data?.id
const code = prop?.data?.pay_code
check(/^[A-Z]{2}\d{2}$/.test(code ?? ''), `pay code is 2 letters + 2 digits (${code})`)
await call('POST', `/api/properties/${propId}/rent-groups`, { token: tA, body: { name: '2 Bedroom', rent_amount: 20000, unit_count: 1, unit_prefix: 'A', starting_number: 20 } })
const units = (await call('GET', `/api/properties/${propId}`, { token: tA }))?.data?.units ?? []
const a20 = units.find((u) => u.unit_number === 'A20')
check(!!a20, 'unit A20 created')
const account = `${code}A20`

// ── Safaricom validation: before the tenant's money moves ────────────────────
const v = async (ref) => (await call('POST', `${hook}/c2b/validate`, { body: { BillRefNumber: ref, TransAmount: '100' } }))?.ResultCode
check(await v(account) === '0', `validation accepts ${account}`)
check(await v(`${code.toLowerCase()} a-20`) === '0', 'validation accepts spaces, dashes and small letters')
check(await v(`${code}Z99`) === 'C2B00012', 'validation turns away a real pay code with a unit that does not exist')
check(await v('INV-55821') === '0', 'another business’s account is accepted (not FPESA’s to refuse)')

// ── Confirmations ────────────────────────────────────────────────────────────
const conf = (TransID, amount, BillRefNumber) => call('POST', `${hook}/c2b/confirm`, { body: { TransID, TransAmount: String(amount), BillRefNumber, MSISDN: '254700000014', FirstName: 'SEC' } })
const rentId = `SEC${run}R`, foreignId = `SEC${run}F`, wrongUnitId = `SEC${run}W`
await conf(rentId, 20000, `${code.toLowerCase()} a20`)
await conf(foreignId, 700, 'INV-55821')
await conf(foreignId, 700, 'INV-55821') // Safaricom retry
await conf(wrongUnitId, 300, `${code}Z99`)
{
  const pays = (await call('GET', '/api/payments', { token: tA }))?.data ?? []
  const rent = pays.find((p) => p.mpesa_receipt === rentId)
  check(rent && rent.unit_id === a20?.id && rent.gross_amount === 20000, 'rent with the pay code + unit lands on A20')
  check(rent && rent.platform_fee === 100 && rent.agent_amount === 19900, `0.5% kept, rest to the agent (${rent?.platform_fee}/${rent?.agent_amount})`)
  check(!pays.some((p) => p.mpesa_receipt === foreignId), 'another business’s payment is not the agent’s')
  const foreign = (await call('GET', '/api/admin/platform/foreign', { token: admin }))?.data ?? []
  const f = foreign.filter((r) => r.trans_id === foreignId)
  check(f.length === 1, 'another business’s payment kept apart, once')
  check(f[0] && !('raw' in f[0]), 'the original callback is not sent to the console')
  const unmatched = (await call('GET', '/api/admin/platform/unmatched', { token: admin }))?.data ?? []
  check(!unmatched.some((r) => r.trans_id === foreignId), 'it is not in the unmatched list')
  check(unmatched.some((r) => r.trans_id === wrongUnitId), 'a known pay code with a wrong unit waits in unmatched')
  if (f[0]) await call('POST', `/api/admin/platform/foreign/${f[0].id}/forward`, { token: admin, expect: 400 }) // no address set
}

// ── Money overview ───────────────────────────────────────────────────────────
{
  const m = (await call('GET', '/api/admin/platform/money', { token: admin }))?.data
  check(m?.month?.paybill >= 20000 && m?.month?.fees >= 100, `money: this month's paybill and fees (${m?.month?.paybill}, ${m?.month?.fees})`)
  check(m?.held?.foreign_count >= 1 && m?.held?.foreign_amount >= 700, 'money: other businesses counted apart')
  check(Array.isArray(m?.agents) && m.agents.some((r) => r.paybill >= 20000), 'money: per-agent rows')
  check(Array.isArray(m?.trend) && m.trend.length >= 1, 'money: monthly trend')
  await call('GET', '/api/admin/platform/money', { token: tA, expect: 403 })
  await call('GET', '/api/admin/platform/money', { expect: 401 })
}

// ── Forwarding addresses: public https only ──────────────────────────────────
for (const bad of ['http://example.com/c2b', 'https://localhost/c2b', 'https://10.0.0.5/c2b', 'https://169.254.169.254/latest', 'https://user:pw@example.com/c2b', 'https://[::1]/c2b'])
  await call('PUT', '/api/admin/platform/mpesa/forwarding', { token: admin, body: { confirmUrl: bad }, expect: 400 })
{
  const r = await call('PUT', '/api/admin/platform/mpesa/forwarding', { token: admin, body: { confirmUrl: 'https://example.com/c2b/confirm' } })
  check(r?.data?.forwardConfirmUrl === 'https://example.com/c2b/confirm', 'forwarding address saved')
  await call('PUT', '/api/admin/platform/mpesa/forwarding', { token: admin, body: { confirmUrl: '', validateUrl: '' } })
}

// ── Email and SMS settings ───────────────────────────────────────────────────
{
  const e = (await call('GET', '/api/admin/platform/email', { token: admin }))?.data
  check(e && e.enabled === false && !('password' in e) && !('apiKey' in e), 'email status, no secrets')
  await call('PUT', '/api/admin/platform/email', { token: admin, body: { provider: 'smtp', fromAddress: 'not-an-email' }, expect: 400 })
  await call('PUT', '/api/admin/platform/email', { token: admin, body: { provider: 'smtp', fromAddress: 'no-reply@example.com', host: 'localhost', port: 587, password: 'x' }, expect: 400 })
  await call('PUT', '/api/admin/platform/email', { token: admin, body: { provider: 'resend', fromAddress: 'no-reply@example.com' }, expect: 400 })
  const s = (await call('GET', '/api/admin/platform/sms', { token: admin }))?.data
  check(s && !('apiKey' in s), 'SMS status, no key')
  await call('PUT', '/api/admin/platform/sms', { token: admin, body: { username: '' }, expect: 400 })
  await call('GET', '/api/admin/platform/email', { token: tA, expect: 403 })
}

// ── Changes that need the password ───────────────────────────────────────────
const newBank = { payout_bank: 'kcb', payout_account: '1122334455', payout_account_name: 'Sec Lettings' }
await call('PATCH', '/api/agents/profile', { token: tA, body: newBank, expect: 400 })
await call('PATCH', '/api/agents/profile', { token: tA, body: { ...newBank, current_password: 'wrong-password' }, expect: 400 })
await call('PATCH', '/api/agents/profile', { token: tA, body: { ...newBank, current_password: password } })
await call('PATCH', '/api/agents/profile', { token: tA, body: { phone: '0700000015' }, expect: 400 })
await call('PATCH', '/api/agents/profile', { token: tA, body: { phone: '0700000011', business_name: 'Sec Lettings Ltd' } }) // same phone: no password
{
  const a = (await call('GET', '/api/agents/profile', { token: tA }))?.data?.agent
  check(a?.payout_account === '1122334455' && a?.business_name === 'Sec Lettings Ltd', 'payout account changed with the password')
}

// ── Email change ends the other sign-ins ─────────────────────────────────────
const email2 = `sec2+${run}@example.com`
await call('PATCH', '/api/auth/change-email', { token: tA, body: { email: email2, password: 'wrong-password' }, expect: 400 })
await call('PATCH', '/api/auth/change-email', { token: tA, body: { email: process.env.ADMIN_EMAIL, password }, expect: 409 })
const tC = (await call('PATCH', '/api/auth/change-email', { token: tA, body: { email: email2, password } }))?.data?.accessToken
await call('GET', '/api/auth/me', { token: tA, expect: 401 })
await call('GET', '/api/auth/me', { token: tB, expect: 401 })
await call('GET', '/api/auth/me', { token: tC })
await call('POST', '/api/auth/login', { body: { email, password }, expect: 401 })
await call('POST', '/api/auth/login', { body: { email: email2, password } })

// ── Password change ends the other sign-ins ──────────────────────────────────
const password2 = 'SecTest!6789'
await call('PATCH', '/api/auth/change-password', { token: tC, body: { currentPassword: password, newPassword: password }, expect: 400 })
const tD = (await call('PATCH', '/api/auth/change-password', { token: tC, body: { currentPassword: password, newPassword: password2 } }))?.data?.accessToken
await call('GET', '/api/auth/me', { token: tC, expect: 401 })
await call('GET', '/api/properties', { token: tD })

// ── Temporary admin must choose a password ───────────────────────────────────
const tmpEmail = `sectmp+${run}@example.com`
const tmpPw = `Tmp-${run}-Pass!`
await call('POST', '/api/admin/register-admin', { token: admin, body: { full_name: 'Temp Admin', email: tmpEmail, password: 'Short1!' }, expect: 400 })
await call('POST', '/api/admin/register-admin', { token: tD, body: { full_name: 'Nope', email: `x${tmpEmail}`, password: tmpPw }, expect: 403 })
await call('POST', '/api/admin/register-admin', { token: admin, body: { full_name: 'Temp Admin', email: tmpEmail, password: tmpPw } })
{
  const r = (await call('POST', '/api/auth/login', { body: { email: tmpEmail, password: tmpPw } }))?.data
  check(r?.user?.mustChangePassword === true, 'temporary admin is told to change the password')
  const blocked = await call('GET', '/api/admin/summary', { token: r?.accessToken, expect: 403 })
  check(blocked?.code === 'PASSWORD_CHANGE_REQUIRED', 'console stays closed until it is changed')
  await call('GET', '/api/auth/me', { token: r?.accessToken })
  const fresh = (await call('PATCH', '/api/auth/change-password', { token: r?.accessToken, body: { currentPassword: tmpPw, newPassword: `${tmpPw}2` } }))?.data
  check(fresh?.user?.mustChangePassword === false, 'changed: the flag is cleared')
  await call('GET', '/api/admin/summary', { token: fresh?.accessToken })
}

// ── Lockout after repeated wrong passwords ───────────────────────────────────
for (let i = 0; i < 6; i++) await call('POST', '/api/auth/login', { body: { email: email2, password: `wrong-${i}` }, expect: 401 })
{
  const r = await call('POST', '/api/auth/login', { body: { email: email2, password: password2 }, expect: 429 })
  check(/locked/i.test(r?.message ?? ''), 'locked: even the right password waits 15 minutes')
}

// ── Clean up ─────────────────────────────────────────────────────────────────
{
  const list = (await call('GET', '/api/admin/agents', { token: admin, body: undefined }))?.data ?? []
  const mine = (Array.isArray(list) ? list : list.rows ?? []).find((a) => a.email === email2)
  if (mine) await call('DELETE', `/api/admin/agents/${mine.agentId}`, { token: admin })
  else check(false, 'found the test agent to delete')
}

console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED')
process.exit(failures ? 1 : 0)
