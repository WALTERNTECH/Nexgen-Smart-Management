// Rent payment situations, end to end, against a stand-in Safaricom.
//
// Runs the real backend code (sms-backend/dist) on a *_test schema with every
// call to Safaricom answered by the fake below, so payouts, timeouts, refusals
// and lost callbacks can all be played out. Set-up goes through the API.
//
//   node .local/run-local.mjs sim nexgen_sms_test tests/payments-sim.mjs
//   (needs the API running on the same schema: run-local.mjs api nexgen_sms_test)
//   (start from an empty schema: gateway-sim leaves a fee transfer open on purpose)
//   env: ADMIN_EMAIL, ADMIN_PASSWORD (a test admin on that schema)
import { createRequire } from 'module'
import path from 'path'
import crypto from 'crypto'
import { fileURLToPath } from 'url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
if (!/_test$/.test(process.env.DB_SCHEMA ?? '')) throw new Error('Run on a *_test schema only')
const API = (process.env.API ?? 'http://localhost:5370').replace(/\/$/, '')
const req = createRequire(path.join(root, 'sms-backend/dist/app.js'))

// ── Stand-in Safaricom ──────────────────────────────────────────────────────
const axios = req('axios')
const sent = { b2b: [], forwards: [], balance: 0, validates: [] }
let b2bMode = 'ok' // ok | refuse | hang | error500
let forwardMode = 'ok'
let conv = 0
const answer = (config, status, data) => {
  if (status >= 400) throw new axios.AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_RESPONSE', config, null, { status, data, headers: {}, config, statusText: '' })
  return { data, status, statusText: 'OK', headers: {}, config }
}
axios.defaults.adapter = async (config) => {
  const url = String(config.url)
  const body = typeof config.data === 'string' ? JSON.parse(config.data || '{}') : (config.data ?? {})
  if (url.includes('/oauth/v1/generate')) return answer(config, 200, { access_token: 'sim-token', expires_in: '3599' })
  if (url.includes('/mpesa/b2b/v1/paymentrequest')) {
    if (b2bMode === 'hang') throw new axios.AxiosError('timeout of 8000ms exceeded', 'ECONNABORTED', config, null, undefined)
    if (b2bMode === 'error500') return answer(config, 500, { errorMessage: 'Internal Server Error' })
    if (b2bMode === 'refuse') return answer(config, 400, { errorMessage: 'Invalid Initiator' })
    const id = `AG_SIM_${run}_${++conv}`
    sent.b2b.push({ ...body, ConversationID: id })
    return answer(config, 200, { ResponseCode: '0', ConversationID: id, OriginatorConversationID: `OC_${conv}`, ResponseDescription: 'Accept the service request successfully.' })
  }
  if (url.includes('/mpesa/accountbalance/v1/query')) { sent.balance++; return answer(config, 200, { ResponseCode: '0', ConversationID: `AG_BAL_${run}_${++conv}` }) }
  if (url.startsWith('https://other.example.com/confirm')) {
    if (forwardMode !== 'ok') return answer(config, 503, 'down')
    sent.forwards.push(body); return answer(config, 200, { ResultCode: 0 })
  }
  if (url.startsWith('https://other.example.com/validate')) {
    sent.validates.push(body)
    return answer(config, 200, /^SHOP/.test(String(body.BillRefNumber)) ? { ResultCode: '0', ResultDesc: 'Accepted' } : { ResultCode: 'C2B00012', ResultDesc: 'Rejected' })
  }
  return answer(config, 200, {}) // SMS etc. (test numbers are suppressed anyway)
}

const { sequelize } = req('./config/db')
const M = req('./models/index')
const { paymentEngine: engine, calculatePlatformFee, sameMsisdn, unitKey } = req('./services/PaymentEngine')
const { fees } = req('./services/FeeService')
const { reconcile, readStatement, toTransTime } = req('./services/ReconcileService')
const { AgentService } = req('./services/AgentService')
const { seal } = req('./services/secretBox')
const { Op } = req('sequelize')

let failures = 0
let passed = 0
const check = (ok, label, extra) => { if (ok) passed++; else failures++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok || extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 300)}`) }
const throws = async (fn, re, label) => {
  try { await fn(); check(false, label, 'did not throw') } catch (e) { check(re.test(String(e.message)), label, e.message) }
}
async function call(method, p, { token, body, expect = [200, 201] } = {}) {
  const res = await fetch(API + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })
  let data = null
  try { data = await res.json() } catch { /* not json */ }
  if (![].concat(expect).includes(res.status)) { failures++; console.log(`FAIL ${res.status} ${method} ${p} ${JSON.stringify(data).slice(0, 300)}`) }
  return data?.data
}

const run = Date.now().toString().slice(-6)
const nairobi = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const [year, month] = nairobi.split('-').map(Number)
const stamp = `${nairobi.replace(/-/g, '')}101500`
const rid = (s) => `S${run}${s}`.slice(0, 20)
const cb = (id, amount, ref, msisdn = '254799999999') => engine.recordMpesa({ source: 'paybill', transId: rid(id), amount, billRef: ref, msisdn, payerName: 'SIM PAYER', transTime: stamp, raw: { TransID: rid(id), TransAmount: String(amount), BillRefNumber: ref, MSISDN: msisdn } })
const pay = (id) => M.Payment.findOne({ where: { mpesa_receipt: rid(id) } })
const b2bFor = (id) => sent.b2b.filter(r => String(r.Remarks).includes(rid(id)))

// ── M-Pesa set up as if the admin pasted real keys ──────────────────────────
const before = await M.PlatformSetting.findByPk('mpesa')
// A run that crashed leaves the stand-in keys behind: restore to the token only
if (before?.value?.consumerKey === 'sim-key') before.value = { callbackToken: before.value.callbackToken }
await M.PlatformSetting.upsert({ key: 'mpesa', value: {
  ...(before?.value ?? {}), environment: 'sandbox', shortcode: '600999', consumerKey: 'sim-key', consumerSecret: seal('sim-secret'),
  passkey: seal('sim-passkey'), initiatorName: 'simapi', securityCredential: seal('Q'.repeat(344)), live: true,
  registeredAt: new Date().toISOString(), forwardConfirmUrl: 'https://other.example.com/confirm', forwardValidateUrl: '',
} })
// These situations are about each payment's own payout; daily batches are in gateway-sim
await M.PlatformSetting.upsert({ key: 'payout_schedule', value: { mode: 'instant', hour: 18 } })
await req('./config/redis').redisDel?.('mpesa:token')

// ── Two agents, ten buildings, each with an A20 ─────────────────────────────
const admin = (await call('POST', '/api/auth/login', { body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } }))?.accessToken
const password = 'SimTest!23456'
async function makeAgent(tag, phone, account, nProps, phone0) {
  const email = `sim${tag}+${run}@example.com`
  await call('POST', '/api/auth/register', { body: { firstName: 'Sim', lastName: `Agent${tag}`, email, password, phone, businessName: `${tag} Lettings`, officeLocation: 'Kilimani', payoutBank: 'equity', payoutAccount: account, payoutAccountName: `${tag} Lettings` } })
  const t = (await call('POST', '/api/auth/login', { body: { email, password } }))?.accessToken
  const owner = await call('POST', '/api/owners', { token: t, body: { full_name: `${tag} Owner`, phone } })
  const props = []
  for (let i = 0; i < nProps; i++) {
    const p = await call('POST', '/api/properties', { token: t, body: { owner_id: owner?.id, name: `Kilimani Heights ${tag}${i}`, location: 'Kilimani', default_rent: 10000, rent_due_day: 5 } })
    await call('POST', `/api/properties/${p.id}/rent-groups`, { token: t, body: { name: 'One bedroom', rent_amount: 10000, unit_count: 3, unit_prefix: 'A', starting_number: 19 } })
    const units = await call('GET', `/api/units/property/${p.id}`, { token: t })
    const u = Object.fromEntries(units.map(x => [x.unit_number, x]))
    const tenantPhone = `07000000${String(phone0 + i).padStart(2, '0')}`
    const tenant = await call('POST', '/api/tenants', { token: t, body: { unit_id: u.A20.id, full_name: `Tenant ${tag}${i}`, phone: tenantPhone, lease_start: `${year}-${String(month).padStart(2, '0')}-01`, deposit_amount: 10000, deposit_paid: true } })
    props.push({ ...p, u, tenant, msisdn: `2547000000${String(phone0 + i).padStart(2, '0')}` })
  }
  const user = await M.User.findOne({ where: { email: email.toLowerCase() } })
  const agent = await M.Agent.findOne({ where: { user_id: user.id } })
  return { t, email, user, agent, props }
}
const [A, B] = await Promise.all([makeAgent('A', '0700000031', '0123456789', 6, 40), makeAgent('B', '0700000032', '0987654321', 4, 50)])
const P = [...A.props, ...B.props]
check(P.length === 10 && new Set(P.map(p => p.pay_code)).size === 10, `ten buildings, ten different pay codes (${P.map(p => p.pay_code).join(' ')})`)
check(P.every(p => /^[A-HJKMNP-Z]{2}\d{2}$/.test(p.pay_code)), 'pay codes are 2 letters + 2 digits')

// ── 1. A20 in ten buildings: each payment goes to its own building ──────────
for (const [i, p] of P.entries()) await cb(`T${i}`, 10000 + i, `${p.pay_code}A20`, p.msisdn)
for (const [i, p] of P.entries()) {
  const row = await pay(`T${i}`)
  const agent = i < 6 ? A.agent : B.agent
  check(row?.unit_id === p.u.A20.id && row?.property_id === p.id && row?.agent_id === agent.id && row?.tenant_id === p.tenant?.id,
    `${p.pay_code}A20 → ${p.name} A20, ${agent.business_name}`, row && { unit: row.unit_id, prop: row.property_id })
  check(row?.platform_fee === calculatePlatformFee(10000 + i) && row?.agent_amount === 10000 + i - row?.platform_fee, `  0.5% kept (${row?.platform_fee}), ${row?.agent_amount} to the agent`)
  const out = b2bFor(`T${i}`)
  check(out.length === 1 && out[0].PartyB === '247247' && out[0].AccountReference === (i < 6 ? '0123456789' : '0987654321') && out[0].Amount === row?.agent_amount && row?.payout_status === 'processing',
    '  payout sent at once to the agent\'s own bank account', out)
}

// ── 2. The ways tenants actually type it ────────────────────────────────────
const p0 = P[0]
const typed = [`${p0.pay_code.toLowerCase()} a20`, `${p0.pay_code}-A20`, `${p0.pay_code} HSE A20`, `${p0.pay_code}A020`, `A20 ${p0.pay_code}`, ` ${p0.pay_code}a20 `, `${p0.pay_code}/A20`, `${p0.pay_code} House A20`]
for (const [i, ref] of typed.entries()) {
  await cb(`V${i}`, 100, ref, p0.msisdn)
  check((await pay(`V${i}`))?.unit_id === p0.u.A20.id, `"${ref}" → ${p0.pay_code}A20`)
}
check(unitKey('Unit 1') === unitKey('1') && unitKey('HSE A20') === 'A20', 'unit names with UNIT/HSE in front match without it')

// ── 3. Right building, wrong or missing unit ────────────────────────────────
const [p1, p2, p3, p4] = P.slice(1, 5)
await cb('W1', 9000, `${p1.pay_code}A99`, p1.msisdn)
check((await pay('W1'))?.unit_id === p1.u.A20.id, 'wrong unit, payer\'s phone is a tenant there → recorded on their unit')
await cb('W2', 9000, `${p2.pay_code}A55`, crypto.createHash('sha256').update(p2.msisdn).digest('hex'))
check((await pay('W2'))?.unit_id === p2.u.A20.id, 'same with Safaricom\'s hashed phone number')
await cb('W3', 9000, `${p3.pay_code}`, `${p3.msisdn.slice(0, 4)}****${p3.msisdn.slice(-4)}`)
check((await pay('W3'))?.unit_id === p3.u.A20.id, 'pay code only, masked phone number → their unit')
await cb('W4', 9000, `${p4.pay_code}A99`, '254711111111')
const w4 = await M.SuspensePayment.findOne({ where: { trans_id: rid('W4') } })
check(!(await pay('W4')) && w4?.status === 'open' && w4?.agent_id === A.agent.id, 'wrong unit, unknown phone → held in Unmatched for that building\'s agent, not paid out')
check(sameMsisdn('254700000040', '0700000040') && !sameMsisdn('254700000041', '0700000040') && !sameMsisdn('2547****', '0700000040'), 'phone matching: plain yes, other no, too masked no')
// A phone shared by two tenants in the building is not enough to decide
await M.Tenant.update({ phone: '+254700000041' }, { where: { id: p1.tenant.id } })
await call('POST', '/api/tenants', { token: A.t, body: { unit_id: p1.u.A21.id, full_name: 'Same Phone', phone: '0700000041', deposit_amount: 10000, deposit_paid: true, lease_start: `${year}-${String(month).padStart(2, '0')}-01` } })
await cb('W5', 9000, `${p1.pay_code}A99`, p1.msisdn)
check((await M.SuspensePayment.findOne({ where: { trans_id: rid('W5') } }))?.status === 'open', 'two tenants with that phone in the building → held, not guessed')

// ── 4. Safaricom's validation (before the tenant's money moves) ─────────────
const v = async (ref) => (await engine.validate({ BillRefNumber: ref, TransID: 'X', TransAmount: '10' })).ResultCode
check(await v(`${p0.pay_code}A20`) === '0', 'validation: real account accepted')
check(await v(`${p0.pay_code}A99`) === 'C2B00012', 'validation: real pay code, unit that does not exist → refused, tenant re-enters it')
check(await v('INV-445') === '0', 'validation: another business\'s account accepted')
const mp = await M.PlatformSetting.findByPk('mpesa')
await mp.update({ value: { ...mp.value, forwardValidateUrl: 'https://other.example.com/validate' } })
await new Promise(r => setTimeout(r, 31_000)) // config cache
check(await v('SHOP12') === '0' && await v('JUNK1') === 'C2B00012', 'validation with the other system: it decides for its own accounts')
check(await v(`${p0.pay_code}A20`) === '0' && sent.validates.every(x => x.BillRefNumber !== `${p0.pay_code}A20`), 'FPESA accounts are never sent to the other system')
check(await v(`${p0.pay_code}A99`) === 'C2B00012', 'wrong unit still refused when the other system does not claim it')

// ── 5. Other businesses on the shared paybill ───────────────────────────────
await cb('F1', 2500, 'INV-445')
const f1 = await M.SuspensePayment.findOne({ where: { trans_id: rid('F1') } })
check(f1?.status === 'foreign' && !(await pay('F1')), 'non-FPESA account → kept apart, no payment, no fee, no payout')
check(b2bFor('F1').length === 0, '  nothing paid out for it')
forwardMode = 'down'
await cb('F2', 800, 'SHOP22')
check((await M.SuspensePayment.findOne({ where: { trans_id: rid('F2') } }))?.forward_status === 'failed', 'other system down → passing on fails and waits')
forwardMode = 'ok'
await engine.retryForwards()
check((await M.SuspensePayment.findOne({ where: { trans_id: rid('F2') } }))?.forward_status === 'sent' && sent.forwards.some(f => f.TransID === rid('F2')), 'retried later → passed on, exactly as Safaricom sent it')
// "A20" with no pay code, paid from a tenant's phone
await engine.recordMpesa({ source: 'paybill', transId: rid('F3'), amount: 10000, billRef: 'A20', msisdn: P[5].msisdn, payerName: 'SIM', transTime: stamp, raw: { TransID: rid('F3') } })
const foreign = await call('GET', '/api/admin/platform/foreign', { token: admin })
const f3 = foreign?.find(r => r.trans_id === rid('F3'))
check(f3?.possible?.[0]?.unit_id === P[5].u.A20.id && f3.possible[0].by === 'payer phone', '"A20" alone: the admin sees it is probably that tenant\'s rent', f3?.possible)
check(f3?.possible?.length > 1 && f3.possible.every(x => x.unit === 'A20'), '  and the other A20s as possibilities')
await engine.assignSuspense(f3.id, P[5].u.A20.id, { isAdmin: true })
const p3pay = await pay('F3')
check(p3pay?.unit_id === P[5].u.A20.id && p3pay?.platform_fee === 50 && b2bFor('F3').length === 1, 'admin assigns it → recorded, fee kept, agent paid out')

// ── 6. Safaricom sends the same callback twice / at the same moment ─────────
await cb('D1', 5000, `${p0.pay_code}A20`, p0.msisdn)
await cb('D1', 5000, `${p0.pay_code}A20`, p0.msisdn)
await Promise.all([cb('D2', 5000, `${p0.pay_code}A20`), cb('D2', 5000, `${p0.pay_code}A20`), cb('D2', 5000, `${p0.pay_code}A20`)])
check(await M.Payment.count({ where: { mpesa_receipt: rid('D1') } }) === 1 && b2bFor('D1').length === 1, 'repeated callback → recorded once, paid out once')
check(await M.Payment.count({ where: { mpesa_receipt: rid('D2') } }) === 1 && b2bFor('D2').length === 1, 'three at the same moment → recorded once, paid out once')

// ── 7. Payout outcomes ──────────────────────────────────────────────────────
const t0 = await pay('T0')
const c0 = b2bFor('T0')[0].ConversationID
await engine.handlePayoutResult({ Result: { ResultCode: 0, ConversationID: c0, TransactionID: 'SIMBANK001' } })
await engine.handlePayoutResult({ Result: { ResultCode: 2001, ConversationID: c0, ResultDesc: 'late duplicate' } })
check((await t0.reload()).payout_status === 'sent' && t0.payout_receipt === 'SIMBANK001', 'Safaricom confirms → sent, with its receipt; a late duplicate changes nothing')

const t1 = await pay('T1')
await engine.handlePayoutResult({ Result: { ResultCode: 2001, ConversationID: b2bFor('T1')[0].ConversationID, ResultDesc: 'The initiator information is invalid.' } })
await t1.reload()
check(t1.payout_status === 'failed' && /initiator/i.test(t1.payout_error), 'refused → failed, with a reason the admin can act on', t1.payout_error)
await engine.retryPayouts()
check(b2bFor('T1').length === 1, '  not resent straight away (waits 10 minutes, then longer each time)')
await M.Payment.update({ payout_last_attempt_at: new Date(Date.now() - 11 * 60_000) }, { where: { id: t1.id } })
await engine.retryPayouts()
check(b2bFor('T1').length === 2 && (await t1.reload()).payout_status === 'processing', '  after the wait → sent again')

b2bMode = 'refuse'
await cb('X1', 6000, `${p0.pay_code}A20`)
const x1 = await pay('X1')
check(x1.payout_status === 'failed' && x1.payout_attempts === 1, 'Safaricom refuses the request → failed, will retry')
b2bMode = 'ok'
await Promise.all([engine.payout(x1.id), engine.payout(x1.id), engine.payout(x1.id)])
check(b2bFor('X1').length === 1, 'three payout runs at once → only one goes to Safaricom')

b2bMode = 'hang'
await cb('X2', 6000, `${p0.pay_code}A20`)
const x2 = await pay('X2')
check(x2.payout_status === 'unconfirmed', 'no answer from Safaricom → "unconfirmed", never resent on its own (it may have gone through)')
b2bMode = 'error500'
await cb('X3', 6000, `${p0.pay_code}A20`)
check((await pay('X3')).payout_status === 'unconfirmed', 'Safaricom server error → also unconfirmed')
b2bMode = 'ok'
await M.Payment.update({ payout_last_attempt_at: new Date(Date.now() - 24 * 3600_000) }, { where: { id: x2.id } })
await engine.retryPayouts()
check(b2bFor('X2').length === 0 && (await x2.reload()).payout_status === 'unconfirmed', '  the 10-minute run leaves it alone')
await engine.resendPayout(x2.id)
check(b2bFor('X2').length === 1 && (await x2.reload()).payout_status === 'processing', '  admin checked, it did not go → send again')
await engine.markPayoutSent((await pay('X3')).id, 'SIMSTMT01')
check((await pay('X3')).payout_status === 'sent', '  admin checked, it went → marked paid')

await engine.handlePayoutTimeout({ Result: { ConversationID: b2bFor('X2')[0].ConversationID } })
check((await x2.reload()).payout_status === 'failed', 'Safaricom\'s queue timed out → failed, retried later')
const t2 = await pay('T2')
await M.Payment.update({ payout_last_attempt_at: new Date(Date.now() - 4 * 3600_000) }, { where: { id: t2.id } })
await engine.retryPayouts()
check((await t2.reload()).payout_status === 'unconfirmed', 'sent 3+ hours ago with no answer → flagged for checking')

// ── 8. The agent saves a bank account: waiting payouts go out at once ───────
await M.Agent.update({ payout_account: '01234567890123' }, { where: { id: B.agent.id } })
await cb('H1', 10000, `${P[6].pay_code}A20`, P[6].msisdn)
const h1 = await pay('H1')
check(h1.payout_status === 'held' && /13 characters/.test(h1.payout_error), 'account number too long for M-Pesa → held, not cut short', h1.payout_error)
const agents = new AgentService()
await throws(() => agents.update(B.agent.id, { payout_bank: 'equity', payout_account: '01234567890123', payout_account_name: 'B Lettings', current_password: password }), /13 characters/, '  saving a 14-character account is refused with the reason')
await throws(() => agents.update(B.agent.id, { payout_bank: 'equity', payout_account: '0987654321', payout_account_name: 'B Lettings', current_password: 'wrong-password' }), /password/i, '  changing the account needs the password')
await agents.update(B.agent.id, { payout_bank: 'equity', payout_account: '0987654321', payout_account_name: 'B Lettings', current_password: password })
check((await h1.reload()).payout_status === 'processing' && b2bFor('H1')[0]?.AccountReference === '0987654321', 'saved a valid account → the held rent went to the bank straight away')

// ── 9. "Paid but it didn't reflect" ─────────────────────────────────────────
const manual = (agent, unit, receipt, amount, method = 'paybill') => engine.recordManual(agent.agent.id, agent.user.id, { unit_id: unit.id, gross_amount: amount, month, year, payment_method: method, mpesa_receipt: receipt })
const m1 = await manual(A, p0.u.A20, rid('M1'), 7000)
check(m1.payout_status === 'none' && m1.platform_fee === 0, 'agent types the tenant\'s receipt before it reaches FPESA → recorded, nothing paid out yet')
await cb('M1', 7000, `${p0.pay_code}A20`)
const m1b = await pay('M1')
check(m1b.id === m1.id && m1b.platform_fee === 35 && b2bFor('M1').length === 1 && await M.Payment.count({ where: { mpesa_receipt: rid('M1') } }) === 1, 'Safaricom\'s confirmation arrives → same entry becomes a paybill payment, fee kept, paid out, no duplicate')
const m2 = await manual(B, P[7].u.A20, rid('M2'), 4000)
await cb('M2', 4000, `${p0.pay_code}A20`)
check((await m2.reload()).payout_status === 'none' && (await M.SuspensePayment.findOne({ where: { trans_id: rid('M2') } }))?.status === 'open', 'receipt typed by agent B, but the money is for agent A\'s building → B gets nothing, admin decides')
const m3 = await manual(A, p4.u.A20, rid('W4'), 9000)
check(m3.payment_method === 'paybill' && m3.platform_fee === 45 && (await M.SuspensePayment.findOne({ where: { trans_id: rid('W4') } }))?.status === 'assigned', 'agent types the receipt of money waiting in Unmatched → it goes to that unit and is paid out')
await M.SuspensePayment.update({ agent_id: null }, { where: { trans_id: rid('W5') } })
await throws(() => manual(B, P[7].u.A20, rid('W5'), 1), /not the amount/, 'unclaimed money cannot be taken with the receipt alone: the amount must match')
await throws(() => manual(A, p0.u.A19, rid('T3'), 10003), /already recorded/, 'a receipt already recorded cannot be entered again')
const cash = await manual(A, p0.u.A20, rid('V9'), 3000, 'cash')
await cash.update({ is_voided: true })
await cb('V9', 3000, `${p0.pay_code}A20`)
const v9 = await pay('V9')
check(v9 && v9.id !== cash.id && v9.payout_status === 'processing', 'a voided entry with the same receipt does not swallow the real payment')

// ── 10. Your 0.5%: sent to your bank ────────────────────────────────────────
await throws(() => fees.sweep(A.user.id), /bank account/, 'no fee account set → nothing is sent')
await throws(() => fees.saveSettings({ bank: 'kcb', account: '11223344556677', accountName: 'Platform' }, A.user.id), /13/, 'fee account longer than 13 characters refused')
await fees.saveSettings({ bank: 'kcb', account: '1122334455', accountName: 'FPESA Platform', minAmount: 10 }, A.user.id)
await M.Payment.update({ created_at: new Date(Date.now() - 20 * 60_000) }, { where: { created_at: { [Op.gt]: new Date(Date.now() - 6 * 3600_000) } } })
const before1 = (await fees.status()).waiting
const [{ sum }] = await sequelize.query(`SELECT COALESCE(sum(platform_fee),0)::int AS sum FROM "${process.env.DB_SCHEMA}".payments WHERE NOT is_voided AND fee_sweep_id IS NULL`, { type: 'SELECT' })
check(before1.amount === sum && sum > 0, `fees waiting = sum of unsent fees (KES ${sum})`)
const s1 = await fees.sweep(A.user.id)
const out1 = sent.b2b.find(r => r.ConversationID === s1.ref)
check(s1.status === 'processing' && out1?.PartyB === '522522' && out1?.AccountReference === '1122334455' && out1?.Amount === sum, 'Send → one transfer of all the fees to your KCB account', out1)
check((await fees.status()).waiting.amount === 0, '  every fee is marked as sent')
await throws(() => fees.sweep(A.user.id), /on its way/, '  a second transfer cannot start while one is on its way')
await engine.handlePayoutResult({ Result: { ResultCode: 0, ConversationID: s1.ref, TransactionID: 'SIMFEE001' } })
check((await s1.reload()).status === 'sent' && s1.receipt === 'SIMFEE001', '  Safaricom confirms → in your bank')
await throws(() => fees.sweep(A.user.id), /nothing sent|Less than/i, '  nothing new waiting → nothing sent')

await cb('FE1', 20000, `${P[8].pay_code}A20`, P[8].msisdn)
await M.Payment.update({ created_at: new Date(Date.now() - 20 * 60_000) }, { where: { mpesa_receipt: rid('FE1') } })
b2bMode = 'refuse'
const s2 = await fees.sweep(A.user.id)
check(s2.status === 'failed' && (await fees.status()).waiting.amount === 100, 'transfer refused → fees go back to waiting (100)')
b2bMode = 'hang'
const s3 = await fees.sweep(A.user.id)
check(s3.status === 'unconfirmed' && (await fees.status()).waiting.amount === 0, 'no answer → held as "check it", fees not sent twice')
await throws(() => fees.sweep(A.user.id), /no answer/i, '  next transfer waits until it is checked')
await fees.resolve(s3.id, 'failed')
check((await fees.status()).waiting.amount === 100, '  admin: it did not go → fees back in waiting')
b2bMode = 'ok'
const s4 = await fees.sweep(A.user.id)
await engine.handlePayoutResult({ Result: { ResultCode: 1, ConversationID: s4.ref, ResultDesc: 'The balance is insufficient for the transaction.' } })
check((await s4.reload()).status === 'failed' && /could not cover this payout/i.test(s4.error) && (await fees.status()).waiting.amount === 100, 'Safaricom: not enough in the paying account → explained, fees back in waiting', s4.error)
const fs5 = await fees.sweep(A.user.id)
await engine.handlePayoutTimeout({ Result: { ConversationID: fs5.ref } })
check((await fs5.reload()).status === 'failed' && (await fees.status()).waiting.amount === 100, 'queue timeout on a fee transfer → back in waiting')

// ── 11. Statement check (lost callbacks, reversals) ─────────────────────────
const manualR = await manual(A, p0.u.A19, rid('R5'), 4500)
const t7 = await pay('T7'), t8 = await pay('T8'), t9 = await pay('T9')
const day = nairobi.split('-').reverse().join('-')
const csv = [
  '"Account Holder:","600999 - SIM PROPERTIES"',
  '"Time Period:","01-12-2026 - 31-12-2026"',
  '',
  '"Receipt No.","Completion Time","Initiation Time","Details","Transaction Status","Paid In","Withdrawn","Balance","Balance Confirmed","Reason Type","Other Party Info","Linked Transaction ID","A/C No."',
  `"${rid('R1')}","${day} 09:10:00","${day} 09:10:00","Pay Bill from 2547****0046 - TENANT A6 Acc. ${P[6].pay_code} a20","Completed","1,500.00","","","true","Pay Bill","254700000046 - TENANT A6","","${P[6].pay_code} a20"`,
  `"${rid('R2')}","${day} 09:11:00","${day} 09:11:00","Pay Bill from 2547****9999 - SHOPPER","Completed","750.00","","","true","Pay Bill","254799999999 - SHOPPER","","SHOP99"`,
  `"${t7.mpesa_receipt}","${day} 09:12:00","","Pay Bill","Completed","${t7.gross_amount}.00","","","true","Pay Bill","","","${P[7].pay_code}A20"`,
  `"${t8.mpesa_receipt}","${day} 09:13:00","","Pay Bill","Completed","99.00","","","true","Pay Bill","","","${P[8].pay_code}A20"`,
  `"${rid('R5')}","${day} 09:14:00","","Pay Bill","Completed","4500.00","","","true","Pay Bill","254700000040 - TENANT A0","","${p0.pay_code}A19"`,
  `"${rid('R6')}","${day} 09:15:00","","Pay Bill Online Reversal","Completed","","-${t9.gross_amount}.00","","true","Reversal","","${t9.mpesa_receipt}",""`,
  `"${rid('R7')}","${day} 09:16:00","","Pay Bill","Failed","300.00","","","false","Pay Bill","","","${p0.pay_code}A20"`,
  `"${rid('R8')}","${day} 09:17:00","","Business Payment to 247247 - Equity Bank","Completed","","-${t2.agent_amount}.00","","true","Business Pay Bill","247247 - EQUITY","",""`,
].join('\r\n')
check(readStatement(csv).length === 8 && toTransTime(`${day} 09:10:00`) === `${nairobi.replace(/-/g, '')}091000`, 'statement read: header found after the account lines, 8 transactions, times understood')
const preview = await reconcile.run({ csv, apply: false }, A.user.id)
check(preview.totals.missing === 3 && !(await pay('R1')) && !(await M.SuspensePayment.findOne({ where: { trans_id: rid('R2') } })), 'preview: 3 missing (2 never reached FPESA + 1 typed by hand), nothing changed yet', preview.totals)
const L = (r, id) => r.lines.find(l => l.receipt === id)
check(L(preview, t8.mpesa_receipt)?.result === 'amount_differs', '  an amount that differs is flagged')
check(L(preview, rid('R6'))?.result === 'reversed' && /Void/.test(L(preview, rid('R6')).note), '  a reversal of recorded rent is flagged with what to do')
check(L(preview, rid('R7'))?.result === 'not_completed' && !L(preview, t7.mpesa_receipt), '  failed transactions are not added; matching ones are not listed')
check(preview.payoutHints.find(h => h.paymentId === t2.id)?.statementMatches?.[0]?.receipt === rid('R8'), '  the unanswered payout is matched to the money leaving the paybill')
const applied = await reconcile.run({ csv, apply: true }, A.user.id)
const r1 = await pay('R1')
check(applied.totals.added === 3 && r1?.unit_id === P[6].u.A20.id && r1?.platform_fee === 7 && b2bFor('R1').length === 1, 'apply: lost payment recorded on its unit, fee kept, agent paid out', applied.totals)
const r2 = await M.SuspensePayment.findOne({ where: { trans_id: rid('R2') } })
check(r2?.status === 'foreign' && r2.forward_status === 'skipped' && !sent.forwards.some(f => JSON.stringify(f).includes(rid('R2'))), '  another business\'s payment kept apart and not sent to their system again')
check((await manualR.reload()).payout_status === 'processing' && manualR.platform_fee === 22, '  the hand-typed one is confirmed and paid out')
const again = await reconcile.run({ csv, apply: true }, A.user.id)
check(again.totals.added === 0 && again.totals.missing === 0 && await M.Payment.count({ where: { mpesa_receipt: rid('R1') } }) === 1, 'running it again adds nothing')
await throws(() => reconcile.run({ csv: 'name,amount,date\nrent for december,1500,2026-12-01\n' }, A.user.id), /does not look like an M-Pesa statement/, 'a file that is not a statement is refused clearly')

// ── 12. Admin routes answer ─────────────────────────────────────────────────
const fs1 = await call('GET', '/api/admin/platform/fees', { token: admin })
check(fs1?.settings?.account === '1122334455' && fs1.sweeps.length >= 5, 'console: fee account and transfers listed')
const unconf = await call('GET', '/api/admin/platform/payouts', { token: admin, body: undefined })
check(Array.isArray(unconf) && unconf.some(p => p.payout_status === 'unconfirmed'), 'console: unanswered payouts show in Payouts')
const money = await call('GET', `/api/admin/platform/money?month=${year}-${String(month).padStart(2, '0')}`, { token: admin })
check(money?.month?.fees > 0 && money.month.needs_attention >= 0, 'console: money overview loads')
await call('POST', '/api/admin/platform/reconcile', { token: admin, body: { csv, apply: false } })

// ── Clean up the settings this run changed ──────────────────────────────────
if (before) await M.PlatformSetting.upsert({ key: 'mpesa', value: before.value }); else await M.PlatformSetting.destroy({ where: { key: 'mpesa' } })
await M.PlatformSetting.destroy({ where: { key: 'fee_payout' } })

console.log(`\n${passed} passed, ${failures} failed`)
await sequelize.close()
process.exit(failures ? 1 : 0)
