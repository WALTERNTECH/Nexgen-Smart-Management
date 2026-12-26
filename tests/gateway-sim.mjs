// FPESA MarketSync through FPESA Markets' gateway, end to end.
//
// The paybill's Daraja app belongs to FPESA Markets, so in gateway mode every
// prompt, payout and fee transfer goes through it, and rent is kept on its own
// ledger there. This plays every situation through both real systems:
//
//   1. FPESA Markets' gateway on this machine (real gateway code and routes,
//      memory ledger, stand-in Safaricom):
//        cd ../Fpesa/server && node_modules/.bin/tsx test/estate-harness.ts
//   2. The MarketSync API on a test schema:
//        node .local/run-local.mjs api nexgen_sms_test
//   3. This script:
//        node .local/run-local.mjs sim nexgen_sms_test tests/gateway-sim.mjs
//
// No real money, SMS or email: test phone numbers and @example.com addresses
// are suppressed, and Safaricom is the stand-in inside the harness.
import { createRequire } from 'module'
import path from 'path'
import { fileURLToPath } from 'url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
if (!/_test$/.test(process.env.DB_SCHEMA ?? '')) throw new Error('Run on a *_test schema only')
const API = 'http://localhost:5370'
const GW = 'http://localhost:5391'
const req = createRequire(path.join(root, 'sms-backend/dist/app.js'))
const bcrypt = req('bcrypt')
const M = req('./models/index')
const { Op } = req('sequelize')

let failures = 0
let passed = 0
const check = (ok, label, extra) => { if (ok) passed++; else failures++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok || extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 400)}`) }
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
async function call(method, p, { token, body, expect = [200, 201], base = API } = {}) {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })
  let data = null
  try { data = await res.json() } catch { /* not json */ }
  if (![].concat(expect).includes(res.status)) { failures++; console.log(`FAIL ${res.status} ${method} ${p} ${JSON.stringify(data).slice(0, 300)}`) }
  return base === API ? (data?.data ?? data) : data
}
const gw = (method, p, body) => call(method, p, { base: GW, body })
const state = () => gw('GET', '/__test/state')
/** Waits until fn() is truthy (Safaricom's answers are relayed asynchronously in places). */
async function until(fn, ms = 12000) {
  const end = Date.now() + ms
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(300) }
  return fn()
}

const run = Date.now().toString().slice(-6)
const rid = (s) => `G${run}${s}`.slice(0, 20)
const nairobi = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const [year, month] = nairobi.split('-').map(Number)
const paybill = (id, amount, ref, msisdn = '254700000071') => gw('POST', '/__test/paybill', {
  TransactionType: 'Pay Bill', TransID: rid(id), TransTime: `${nairobi.replace(/-/g, '')}101500`, TransAmount: String(amount),
  BusinessShortCode: '4416792', BillRefNumber: ref, MSISDN: msisdn, FirstName: 'GW', LastName: 'PAYER',
})
const payment = (id) => M.Payment.findOne({ where: { mpesa_receipt: rid(id) } })

// ── A throwaway super admin on the test schema ─────────────────────────────
const adminEmail = `gwadmin+${run}@example.com`
const adminPassword = 'GwTest!23456'
await M.User.create({ email: adminEmail, password_hash: await bcrypt.hash(adminPassword, 10), full_name: 'Gateway Test', phone: '+254700000070', role: 'super_admin', is_active: true })
const admin = (await call('POST', '/api/auth/login', { body: { email: adminEmail, password: adminPassword } }))?.accessToken
// Payouts one by one for the situations below; daily settlements are checked in 28
await call('PUT', '/api/admin/platform/settlements/schedule', { token: admin, body: { mode: 'instant', hour: 18 } })
check(!!admin, 'test admin signs in')

// ── FPESA Markets side: key made, gateway switched on ──────────────────────
const setup = await gw('POST', '/__test/setup')
// Earlier runs leave rows behind: measure from here, and clear transfers still marked in flight
const base = (await state()).totals
await M.FeeSweep.update({ status: 'sent' }, { where: { status: { [Op.in]: ['processing', 'unconfirmed'] } } })
check(/^fpk_/.test(setup?.key ?? ''), 'FPESA Markets makes a connect key')

// ── Connect from the MarketSync admin console ─────────────────────────────
const bad = await call('PUT', '/api/admin/platform/mpesa/gateway', { token: admin, body: { url: setup.url, key: 'fpk_' + 'x'.repeat(43) }, expect: 400 })
check(/refused the connect key/i.test(JSON.stringify(bad)), 'a wrong key is refused with a clear reason', bad)
await call('PUT', '/api/admin/platform/mpesa/gateway', { token: admin, body: { url: 'https://example.org/other', key: setup.key }, expect: 400 })
const connected = await call('PUT', '/api/admin/platform/mpesa/gateway', { token: admin, body: { url: setup.url, key: setup.key } })
check(connected?.mode === 'gateway', 'connected: MarketSync is in gateway mode', connected?.mode)
check(connected?.gateway?.status?.shortcode === '4416792' && connected?.payoutsReady === true, 'it shows FPESA Markets\' paybill and payouts ready', connected?.gateway)
let st = await state()
check(/\/hooks\/pay\/[0-9a-f]+\/c2b\/confirm$/.test(st.settings.confirm_url ?? '') && st.settings.confirm_url.startsWith(API), 'FPESA Markets learned MarketSync\'s (local) confirmation hook', st.settings.confirm_url)

// ── An agency with a building and a tenant ────────────────────────────────
const password = 'GwAgent!23456'
const agentEmail = `gwagent+${run}@example.com`
await call('POST', '/api/auth/register', { body: { firstName: 'Gate', lastName: 'Way', email: agentEmail, password, phone: '0700000072', businessName: `Gateway Lettings ${run}`, officeLocation: 'Westlands', payoutBank: 'equity', payoutAccount: '0123456789', payoutAccountName: 'Gateway Lettings' } })
const t = (await call('POST', '/api/auth/login', { body: { email: agentEmail, password } }))?.accessToken
check(!!t, 'agent signs up (welcome email and sign-up alert built and skipped for test addresses)')
const owner = await call('POST', '/api/owners', { token: t, body: { full_name: 'Gate Owner', phone: '0700000073' } })
const prop = await call('POST', '/api/properties', { token: t, body: { owner_id: owner?.id, name: `Riverside ${run}`, location: 'Westlands', default_rent: 10000, rent_due_day: 5 } })
await call('POST', `/api/properties/${prop.id}/rent-groups`, { token: t, body: { name: 'Two bedroom', rent_amount: 10000, unit_count: 3, unit_prefix: 'A', starting_number: 1 } })
const units = Object.fromEntries((await call('GET', `/api/units/property/${prop.id}`, { token: t })).map(u => [u.unit_number, u]))
const tenant = await call('POST', '/api/tenants', { token: t, body: { unit_id: units.A1.id, full_name: 'Grace Wanjiku', phone: '0700000071', lease_start: `${year}-${String(month).padStart(2, '0')}-01`, deposit_amount: 10000, deposit_paid: true } })
const code = (await M.Property.findByPk(prop.id)).pay_code
const acct = `${code}A1`
check(!!tenant?.id && /^[A-Z]{2}\d{2}$/.test(code), `building pay code ${code}, tenant account ${acct}`)

// ── 1. Rent through the paybill: matched, paid out through FPESA Markets ──
await paybill('P1', 10000, acct)
let p1 = await until(async () => { const p = await payment('P1'); return p?.payout_ref ? p : null })
check(p1 && p1.unit_id === units.A1.id && p1.tenant_id === tenant.id, 'paybill rent is matched to unit A1 and its tenant', p1?.toJSON?.())
check(p1?.platform_fee === 50 && p1?.agent_amount === 9950, 'fee 0.5% kept, 9,950 for the agent', { fee: p1?.platform_fee, agent: p1?.agent_amount })
check(/^AG_GW_/.test(p1?.payout_ref ?? '') && p1?.payout_status === 'processing', 'the payout went through FPESA Markets\' gateway', { ref: p1?.payout_ref, s: p1?.payout_status })
st = await state()
const in1 = st.rows.find(r => r.receipt === rid('P1'))
const out1 = st.rows.find(r => r.conversation_id === p1?.payout_ref)
check(in1?.status === 'claimed' && in1?.amount === 10000, 'FPESA Markets\' rent ledger: 10,000 in, claimed by MarketSync', in1)
check(out1?.status === 'pending' && out1?.amount === 9950 && out1?.paybill === '247247', 'ledger: 9,950 out to Equity\'s paybill, waiting for Safaricom', out1)
check(st.totals.available === base.available + 50, 'rent on hand at FPESA Markets is the 50 fee', st.totals)
const b2b1 = st.sent.b2b.at(-1)
check(b2b1?.account === '0123456789' && /\/api\/gateway\/estate\/hook\//.test(b2b1?.resultUrl ?? ''), 'Safaricom was asked with the agent\'s account and FPESA Markets\' own result address', b2b1)

await gw('POST', '/__test/payout-result', { code: 0 })
p1 = await until(async () => { const p = await payment('P1'); return p?.payout_status === 'sent' ? p : null })
check(p1?.payout_status === 'sent' && /^TX/.test(p1?.payout_receipt ?? ''), 'Safaricom\'s result is relayed back: payout marked sent with its receipt', { s: p1?.payout_status, r: p1?.payout_receipt })
st = await state()
check(st.rows.find(r => r.conversation_id === p1.payout_ref)?.status === 'sent', 'ledger: payout sent')

// ── 2. The same payment again (Safaricom repeats) ─────────────────────────
await paybill('P1', 10000, acct)
await sleep(800)
check((await M.Payment.count({ where: { mpesa_receipt: rid('P1') } })) === 1, 'a repeated confirmation is recorded once')
st = await state()
check(st.rows.filter(r => r.receipt === rid('P1')).length === 1 && st.totals.received === base.received + 10000, 'and counted once on the ledger', st.totals)

// ── 3. Trading money never reaches MarketSync ─────────────────────────────
await paybill('T1', 500, 'DA12F3B9C01') // a trading reference that also looks like a pay code
await sleep(500)
st = await state()
check(!st.rows.some(r => r.receipt === rid('T1')), 'a trading deposit stays with trading: not on the rent ledger')
check(!(await payment('T1')) && !(await M.SuspensePayment.findOne({ where: { trans_id: rid('T1') } })), 'and MarketSync never sees it')

// ── 4. Another business's payment: offered, refused, kept apart ──────────
await paybill('F1', 1200, 'SHOP42')
const f1 = await until(async () => (await state()).rows.find(r => r.receipt === rid('F1') && r.status !== 'relaying'))
check(f1?.status === 'not_ours', 'an account that is not MarketSync\'s is answered "not ours"', f1)
const sf1 = await M.SuspensePayment.findOne({ where: { trans_id: rid('F1') } })
check(sf1?.status === 'foreign' && sf1?.forward_status === 'skipped', 'MarketSync keeps it apart and does not forward it on', sf1?.toJSON?.())
st = await state()
check(st.totals.available === base.available + 50 && st.totals.unclaimed === base.unclaimed + 1200, 'it does not count as rent on hand', st.totals)

// ── 5. Payouts can never exceed rent received ─────────────────────────────
const big = await fetch(`${setup.url}/payout`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${setup.key}` }, body: JSON.stringify({ key: `big-${run}`, amount: 200000, paybill: '247247', account: '0123456789', remarks: 'too much', resultUrl: `${API}/x`, timeoutUrl: `${API}/x` }) })
const bigBody = await big.json()
check(big.status === 409 && bigBody.error === 'FUNDS_SHORT', 'a payout beyond rent on hand is refused (trading money cannot leave this way)', { s: big.status, bigBody })
const elsewhere = await fetch(`${setup.url}/payout`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${setup.key}` }, body: JSON.stringify({ key: `else-${run}`, amount: 10, paybill: '247247', account: '0123456789', remarks: 'x', resultUrl: 'https://attacker.example.net/x', timeoutUrl: `${API}/x` }) })
check(elsewhere.status === 400, 'answers can only go back to the connected MarketSync host', elsewhere.status)
const nokey = await fetch(`${setup.url}/status`)
check(nokey.status === 401, 'the gateway refuses calls without the connect key')

// ── 6. Safaricom refuses a payout: failed, retried later, money stays ─────
await gw('POST', '/__test/mode', { b2b: 'refuse' })
await paybill('P2', 8000, acct)
let p2 = await until(async () => { const p = await payment('P2'); return p && p.payout_status !== 'pending' && p.payout_status !== 'processing' ? p : null })
check(p2?.payout_status === 'failed' && /Invalid Initiator/.test(p2?.payout_error ?? ''), 'a refused payout is failed with Safaricom\'s reason', { s: p2?.payout_status, e: p2?.payout_error })
st = await state()
check(st.totals.available === base.available + 50 + 8000, 'the refused amount stays on hand at FPESA Markets', st.totals)

// resend once Safaricom accepts again: a new attempt, a new key
await gw('POST', '/__test/mode', { b2b: 'ok' })
await call('POST', `/api/admin/platform/payouts/${p2.id}/resend`, { token: admin })
p2 = await until(async () => { const p = await payment('P2'); return /^AG_GW_/.test(p?.payout_ref ?? '') ? p : null })
check(p2?.payout_status === 'processing', 'resent: accepted this time', { s: p2?.payout_status, ref: p2?.payout_ref })
await gw('POST', '/__test/payout-result', { code: 0 })
p2 = await until(async () => { const p = await payment('P2'); return p?.payout_status === 'sent' ? p : null })
check(p2?.payout_status === 'sent', 'and confirmed sent')

// ── 7. Safaricom does not answer: held, settled from the statement ────────
await gw('POST', '/__test/mode', { b2b: 'hang' })
await paybill('P3', 6000, acct)
let p3 = await until(async () => { const p = await payment('P3'); return p?.payout_status === 'unconfirmed' ? p : null })
check(p3?.payout_status === 'unconfirmed', 'no answer: held as unconfirmed, never sent again by itself', p3?.payout_status)
st = await state()
const u3 = st.rows.find(r => r.direction === 'out' && r.status === 'unknown')
check(!!u3 && u3.amount === 5970, 'ledger holds it as "check statement" (still counted out)', u3)
// MarketSync's payout_ref is empty for a request with no answer; the console settles the ledger row
await gw('POST', '/__test/mode', { b2b: 'ok' })
await call('POST', `/api/admin/platform/payouts/${p3.id}/mark-sent`, { token: admin, body: { receipt: 'SXSTATEMENT1' } })
p3 = await payment('P3')
check(p3?.payout_status === 'sent', 'admin marks it sent after checking the statement')
st = await state()
check(st.rows.find(r => r.id === u3?.id)?.status === 'sent', 'and FPESA Markets ledger is settled the same way (matched by the payout key)', st.rows.find(r => r.id === u3?.id))

// ── 8. A payout that timed out in Safaricom's queue is sent again ─────────
await paybill('P4', 4000, acct)
let p4 = await until(async () => { const p = await payment('P4'); return /^AG_GW_/.test(p?.payout_ref ?? '') ? p : null })
await gw('POST', '/__test/payout-result', { timeout: true })
p4 = await until(async () => { const p = await payment('P4'); return p?.payout_status === 'failed' ? p : null })
check(p4?.payout_status === 'failed' && /timed out/i.test(p4?.payout_error ?? ''), 'a queue timeout is relayed: MarketSync will send it again', p4?.payout_error)
st = await state()
check(st.rows.find(r => r.conversation_id === p4.payout_ref)?.status === 'failed', 'and the ledger frees that money')

// ── 9. MarketSync unreachable: rent waits at FPESA Markets, nothing lost ──
await gw('POST', '/__test/marketsync-down', { down: true })
await paybill('P5', 7000, acct)
st = await state()
const w5 = st.rows.find(r => r.receipt === rid('P5'))
check(w5?.status === 'relaying' && /ECONNREFUSED/.test(w5?.relay_error ?? ''), 'MarketSync down: the payment is kept and marked for resending', w5)
check(!(await payment('P5')), 'nothing recorded yet on MarketSync')
await gw('POST', '/__test/marketsync-down', { down: false })
await gw('POST', '/__test/retry')
const p5 = await until(() => payment('P5'))
check(!!p5 && p5.unit_id === units.A1.id, 'back up: the sweep delivers it and it is matched')
st = await state()
check(st.rows.find(r => r.receipt === rid('P5'))?.status === 'claimed', 'ledger: claimed')

// ── 10. Gateway switched off at FPESA Markets: rent waits, then flows ─────
await gw('POST', '/__test/enable', { on: false })
await paybill('P6', 3000, acct)
st = await state()
check(/switched off/.test(st.rows.find(r => r.receipt === rid('P6'))?.relay_error ?? ''), 'gateway off: paybill rent waits at FPESA Markets')
await gw('POST', '/__test/enable', { on: true })
await gw('POST', '/__test/retry')
check(!!(await until(() => payment('P6'))), 'switched on: it is delivered')

// ── 11. Wrong unit, right building: matched by the payer's phone ──────────
await paybill('P7', 10000, `${code}A9`, '254700000071')
const p7 = await until(() => payment('P7'))
check(p7?.unit_id === units.A1.id, 'unit A9 does not exist: matched to A1 by the tenant\'s phone', p7?.unit_id)

// ── 12. Validation: a real pay code with a unit that does not exist ───────
const v = await gw('POST', '/__test/validate', { TransID: rid('V1'), TransAmount: '100', BillRefNumber: `${code}Z99`, MSISDN: '254711111111' })
check(v?.ResultCode === 'C2B00012', 'Safaricom\'s validation is answered by MarketSync: refused before the tenant pays', v)
const v2 = await gw('POST', '/__test/validate', { TransID: rid('V2'), TransAmount: '100', BillRefNumber: 'D3FA9B0C12E', MSISDN: '254711111111' })
check(v2?.ResultCode === '0', 'a trading reference is accepted without asking MarketSync', v2)

// ── 13. Payment prompt (STK) through the gateway ──────────────────────────
const stk = await call('POST', '/api/payments/stk-push', { token: t, body: { unitId: units.A1.id, tenantId: tenant.id, phoneNumber: '254700000071', amount: 2500 } })
st = await state()
const sp = st.sent.stk.at(-1)
check(sp?.account === acct && sp?.amount === 2500 && /\/api\/gateway\/estate\/hook\//.test(sp?.callbackUrl ?? ''), 'the prompt is sent from FPESA Markets\' paybill with the tenant\'s account', { sp, stk })
const stkReceipt = rid('K1')
await gw('POST', '/__test/stk-result', { code: 0, receipt: stkReceipt })
const k1 = await until(() => M.Payment.findOne({ where: { mpesa_receipt: stkReceipt } }))
check(k1?.unit_id === units.A1.id && k1?.payment_method === 'mpesa_stk', 'the tenant paid: recorded as a prompt payment on A1', k1?.payment_method)
// Safaricom also sends the paybill confirmation for the same money
await gw('POST', '/__test/paybill', { TransID: stkReceipt, TransAmount: '2500', BillRefNumber: acct, MSISDN: '254700000071' })
await sleep(800)
st = await state()
check((await M.Payment.count({ where: { mpesa_receipt: stkReceipt } })) === 1 && st.rows.filter(r => r.receipt === stkReceipt).length === 1, 'the prompt and its paybill confirmation count once on both sides')

// ── 14. The 0.5% fee transfer goes through the gateway too ───────────────
await call('PUT', '/api/admin/platform/fees', { token: admin, body: { bank: 'kcb', account: '1122334455', accountName: 'FPESA Owner', auto: false, minAmount: 10, currentPassword: adminPassword } })
await M.Payment.update({ created_at: new Date(Date.now() - 3600_000) }, { where: { mpesa_receipt: { [Op.like]: `G${run}%` } } })
const sweep = await call('POST', '/api/admin/platform/fees/send', { token: admin, expect: [200, 201, 400] })
st = await state()
const feeOut = st.rows.filter(r => r.direction === 'out' && r.paybill === '522522').at(-1)
check(!!feeOut && feeOut.status === 'pending', 'the daily fee transfer to the owner\'s bank went out through FPESA Markets', { sweep, feeOut })

// ── 15. The balance check reads the rent ledger ───────────────────────────
const bal = await call('POST', '/api/admin/platform/mpesa/balance', { token: admin })
check(bal?.status === 'asked', 'the balance check asks Safaricom through FPESA Markets', bal)
await gw('POST', '/__test/balance-result', { working: 0, utility: 10 })
const ms = await until(async () => { const m = await call('GET', '/api/admin/platform/mpesa', { token: admin }); return m?.balance?.status === 'ok' ? m : null })
const accts = Object.fromEntries((ms?.balance?.accounts ?? []).map(x => [x.name, x.available]))
check(accts['Working Account'] === 0 && accts['Utility Account'] === 10 && 'Rent on hand (FPESA Markets ledger)' in accts, 'the M-Pesa page shows the paybill\'s Working and Utility accounts, and the rent ledger', accts)

// ── 17. A payment Safaricom never announced, recovered by its receipt ───
const lost = rid('R1')
const claimed = await call('POST', '/api/admin/platform/mpesa/claim', { token: admin, body: { receipt: lost, account: acct } })
check(claimed?.status === 'verifying', 'a missed receipt is sent to FPESA Markets to check with Safaricom', claimed)
st = await state()
check(st.sent.tx.at(-1)?.receipt === lost && /\/receipt\/result$/.test(st.sent.tx.at(-1)?.resultUrl ?? ''), 'FPESA Markets asks Safaricom about that receipt (Transaction Status)', st.sent.tx.at(-1))
check(!(await payment('R1')), 'nothing is recorded before Safaricom confirms it')
check(st.rows.find(r => r.receipt === lost)?.status === 'verifying' && st.totals.available === (await state()).totals.available, 'and it does not count as rent yet')
await gw('POST', '/__test/receipt-result', { amount: 10 })
const r1 = await until(async () => { const p = await payment('R1'); return p?.payout_ref ? p : null })
check(r1?.gross_amount === 10 && r1?.unit_id === units.A1.id, 'Safaricom confirms: KES 10 recorded on A1 with Safaricom\'s amount', { amt: r1?.gross_amount, unit: r1?.unit_id })
check(r1?.platform_fee === 0 && r1?.agent_amount === 10 && /^AG_GW_/.test(r1?.payout_ref ?? ''), 'fee on KES 10 rounds to 0; the agent\'s KES 10 payout went out', { fee: r1?.platform_fee, agent: r1?.agent_amount })
check((await state()).rows.find(r => r.receipt === lost)?.status === 'claimed', 'ledger: confirmed and claimed')
const okd = await call('GET', `/api/admin/platform/mpesa/claim/${lost}`, { token: admin })
check(okd?.status === 'recorded' && okd?.amount === 10, 'the admin form is told it is on its unit', okd)
const again = await call('POST', '/api/admin/platform/mpesa/claim', { token: admin, body: { receipt: lost, account: acct } })
check(again?.status === 'already' || again?.status === 'claimed', 'asking again for the same receipt changes nothing', again)

// Safaricom says the money went into another paybill: refused
const wrong = rid('R2')
await call('POST', '/api/admin/platform/mpesa/claim', { token: admin, body: { receipt: wrong, account: acct } })
await gw('POST', '/__test/receipt-result', { amount: 500, credit: '600000 - SOMEONE ELSE' })
st = await state()
check(st.rows.find(r => r.receipt === wrong)?.status === 'rejected' && /not paid into paybill 4416792/.test(st.rows.find(r => r.receipt === wrong)?.note ?? ''), 'a receipt paid into another paybill is refused', st.rows.find(r => r.receipt === wrong))
await sleep(500)
check(!(await payment('R2')), 'and never recorded')
const nod = await call('GET', `/api/admin/platform/mpesa/claim/${wrong}`, { token: admin })
check(nod?.status === 'refused' && /not paid into paybill/.test(nod?.note ?? ''), 'the admin form is told why it was refused', nod)
await call('GET', `/api/admin/platform/mpesa/claim/${wrong}`, { token: t, expect: 403 })
// Safaricom cannot find it
const ghost = rid('R3')
await call('POST', '/api/admin/platform/mpesa/claim', { token: admin, body: { receipt: ghost, account: acct } })
await gw('POST', '/__test/receipt-result', { code: 1 })
check((await state()).rows.find(r => r.receipt === ghost)?.status === 'rejected', 'a receipt Safaricom cannot find is refused')
// A trader's deposit cannot be claimed as rent
const tr = await call('POST', '/api/admin/platform/mpesa/claim', { token: admin, body: { receipt: 'TRADERECPT1', account: acct }, expect: 400 })
check(/trading deposit/i.test(JSON.stringify(tr)), 'a trading deposit\'s receipt cannot be claimed as rent', tr)

// ── 18. The agent types the receipt from the tenant's SMS ─────────────────
const typed = rid('M1')
await call('POST', '/api/payments/manual', { token: t, body: { unit_id: units.A1.id, tenant_id: tenant.id, gross_amount: 3000, month, year, payment_method: 'paybill', mpesa_receipt: typed } })
let m1 = await payment('M1')
check(m1?.payout_status === 'none' && (await state()).sent.tx.at(-1)?.receipt === typed, 'a typed-in M-Pesa receipt is recorded and sent to be checked', { s: m1?.payout_status })
await gw('POST', '/__test/receipt-result', { amount: 3000 })
m1 = await until(async () => { const p = await payment('M1'); return p?.payout_ref ? p : null })
check(m1?.platform_fee === 15 && /^AG_GW_/.test(m1?.payout_ref ?? ''), 'confirmed by Safaricom: it becomes a paybill payment, fee kept, agent paid out', { fee: m1?.platform_fee, ref: m1?.payout_ref })

// ── 19. A mistyped account in the recovery form ───────────────────────
const short = acct.slice(0, -1) // e.g. KA441B for KA441B1: one character missing
const typo = await call('POST', '/api/admin/platform/mpesa/claim', { token: admin, body: { receipt: rid('T9'), account: short }, expect: 400 })
check(new RegExp('Did you mean[^"]*' + acct).test(JSON.stringify(typo)), 'a mistyped account is refused before Safaricom is asked, with the right one suggested', typo)
check(!(await state()).rows.some(r => r.receipt === rid('T9')), 'and nothing is sent to Safaricom')

// ── 20. Statement check still brings a wrong account in, to Unmatched ────
const { mpesa: msvc } = req('./services/MpesaService')
const sc = await msvc.claimReceipt({ receipt: rid('W1'), account: short, amount: 0 }, { strict: false })
check(sc?.status === 'verifying', 'a statement row with a wrong account is still checked (not refused)', sc)
// paid from a number that is not a tenant's, so phone matching cannot place it
await gw('POST', '/__test/receipt-result', { amount: 10, debit: '254711111111 - A STRANGER' })
const w1 = await until(() => M.SuspensePayment.findOne({ where: { trans_id: rid('W1') } }))
check(w1?.status === 'open' && w1?.amount === 10, 'confirmed by Safaricom, it waits in Unmatched', w1?.toJSON?.())
const list = await call('GET', '/api/admin/platform/unmatched', { token: admin })
const row = (list ?? []).find(x => x.trans_id === rid('W1'))
check(row?.suggestions?.[0]?.account === acct, `Unmatched suggests ${acct} for "${short}"`, row?.suggestions)
const agentList = await call('GET', '/api/payments/unmatched', { token: t })
check((agentList ?? []).find(x => x.trans_id === rid('W1'))?.suggestions?.length > 0, 'the agent sees the same suggestion')
await call('POST', `/api/admin/platform/unmatched/${row.id}/assign`, { token: admin, body: { account: acct } })
const w1p = await until(async () => { const x = await payment('W1'); return x?.payout_ref ? x : null })
check(w1p?.unit_id === units.A1.id && /^AG_GW_/.test(w1p?.payout_ref ?? ''), 'assigned to the suggested unit: recorded and the agent paid out through FPESA Markets', { unit: w1p?.unit_id, ref: w1p?.payout_ref })

// ── 21. Safaricom's own notice arrives while a receipt is being checked ──
const both = rid('N1')
await call('POST', '/api/admin/platform/mpesa/claim', { token: admin, body: { receipt: both, account: acct } })
await paybill('N1', 2000, acct)
const n1 = await until(() => payment('N1'))
check(n1?.gross_amount === 2000, 'the real notice takes over and is recorded at once', n1?.gross_amount)
await gw('POST', '/__test/receipt-result', { amount: 2000 })
await sleep(600)
st = await state()
check(st.rows.filter(r => r.receipt === both).length === 1 && st.rows.find(r => r.receipt === both)?.status === 'claimed' && (await M.Payment.count({ where: { mpesa_receipt: both } })) === 1, 'and the late check answer changes nothing: counted once')

// ── 22. Bank payouts refused for this API user: a clear way out ─────────
await paybill('X1', 4000, acct)
const x0 = await until(async () => { const x = await payment('X1'); return x?.payout_ref ? x : null })
await gw('POST', '/__test/payout-result', { conv: x0?.payout_ref, code: 2001, desc: 'The initiator is not allowed to initiate this request.' })
const x1 = await until(async () => { const x = await payment('X1'); return x?.payout_status === 'failed' ? x : null })
check(/Business Pay Bill role/.test(x1?.payout_error ?? '') && /M-Pesa number/.test(x1?.payout_error ?? ''), 'a B2B payout this paybill may not make explains what to switch on, or to pay to M-Pesa', x1?.payout_error)

// ── 22b. Bank payout short of money in Utility: explained, retried, never moved to Working ──
await paybill('Y1', 6000, acct)
const y0 = await until(async () => { const x = await payment('Y1'); return x?.payout_ref ? x : null })
await gw('POST', '/__test/payout-result', { conv: y0?.payout_ref, code: 1, desc: 'The balance is insufficient for the transaction.' })
const y1 = await until(async () => { const x = await payment('Y1'); return x?.payout_status === 'failed' ? x : null })
check(/paybill held/.test(y1?.payout_error ?? '') && /charge/.test(y1?.payout_error ?? '') && /5970/.test(y1?.payout_error ?? ''), 'a short payout is explained with its own figures and the charge', y1?.payout_error)
st = await state()
check(!st.sent.b2b.some(x => x.channel === 'move'), 'nothing is moved to the Working account')
await call('POST', `/api/admin/platform/payouts/${y1.id}/resend`, { token: admin })
const y2 = await until(async () => { const x = await payment('Y1'); return x?.payout_status === 'processing' && x.payout_ref !== y0.payout_ref ? x : null })
check(!!y2, 'the payout goes out again (MarketSync also retries it by itself)')

// ── 23. Payouts to an M-Pesa number (B2C) ─────────────────────────────────
await call('PATCH', '/api/agents/profile', { token: t, body: { payout_bank: 'mpesa', payout_account: '0712345678', payout_account_name: 'Gate Way', current_password: password } })
const ag = await M.Agent.findOne({ where: { user_id: (await M.User.findOne({ where: { email: agentEmail } })).id } })
check(ag?.payout_paybill === 'MPESA' && ag?.payout_account === '254712345678', 'the agent chooses M-Pesa: their number is saved as 2547…', { pb: ag?.payout_paybill, acc: ag?.payout_account })
await call('PATCH', '/api/agents/profile', { token: t, body: { payout_bank: 'mpesa', payout_account: '12345', payout_account_name: 'Gate Way', current_password: password }, expect: 400 })
// saving the M-Pesa number resends the failed payout by itself; an admin resend is then refused as already in progress
await call('POST', `/api/admin/platform/payouts/${x1.id}/resend`, { token: admin, expect: [200, 400] })
const x1b = await until(async () => { const x = await payment('X1'); return x?.payout_status === 'processing' && x?.payout_ref ? x : null })
st = await state()
const toPhone = st.sent.b2b.at(-1)
check(toPhone?.channel === 'mpesa' && toPhone?.phone === '254712345678' && toPhone?.amount === x1b?.agent_amount, 'saving the M-Pesa number resends the failed payout to it at once (B2C)', toPhone)
check(st.rows.find(r => r.conversation_id === x1b?.payout_ref)?.paybill === 'MPESA', 'FPESA Markets\' ledger records it as an M-Pesa payout, within rent on hand')
await gw('POST', '/__test/payout-result', { conv: x1b?.payout_ref, code: 0 })
check((await until(async () => { const x = await payment('X1'); return x?.payout_status === 'sent' ? x : null }))?.payout_status === 'sent', 'Safaricom confirms: paid to the phone')

// ── 23b. Phone payout short in Utility: FPESA Markets moves it over and sends again ──
await gw('POST', '/__test/mode', { move: 'ok' })
await paybill('T1', 4000, acct)
const tp0 = await until(async () => { const x = await payment('T1'); return x?.payout_status === 'processing' && x.payout_ref ? x : null })
const sentB4 = (await state()).sent.b2b.length
const refusal = { conv: tp0?.payout_ref, code: 1, desc: 'The balance is insufficient for the transaction.' }
await gw('POST', '/__test/payout-result', refusal)
st = await state()
check(st.sent.moves.length === 1 && st.sent.moves[0].amount === tp0.agent_amount + 50, 'Working to Utility is asked for once, for the payout and its fee', st.sent.moves)
check((await payment('T1')).payout_status === 'processing', 'meanwhile the payout is not failed')
await gw('POST', '/__test/payout-result', refusal)
check((await state()).sent.moves.length === 1, 'a repeated refusal moves nothing more')
await gw('POST', '/__test/move-result', { code: 0 })
await gw('POST', '/__test/move-result', { code: 0 })
st = await until(async () => { const s = await state(); return s.sent.b2b.length > sentB4 ? s : null })
check(st?.sent.b2b.length === sentB4 + 1 && st.sent.b2b.at(-1).phone === '254712345678', 'once moved, the payout is sent again by itself, one time', st?.sent.b2b.length)
await gw('POST', '/__test/payout-result', { conv: st?.sent.b2b.at(-1).ConversationID, code: 0 })
const tp1 = await until(async () => { const x = await payment('T1'); return x?.payout_status === 'sent' ? x : null })
check(tp1?.payout_attempts === 1, 'and the agent is marked paid', { s: (await payment('T1')).payout_status, n: tp1?.payout_attempts })
await gw('POST', '/__test/mode', { move: 'refuse' })
await paybill('T2', 4100, acct)
const tr0 = await until(async () => { const x = await payment('T2'); return x?.payout_status === 'processing' && x.payout_ref ? x : null })
await gw('POST', '/__test/payout-result', { conv: tr0?.payout_ref, code: 1, desc: 'The balance is insufficient for the transaction.' })
const tr1 = await until(async () => { const x = await payment('T2'); return x?.payout_status === 'failed' ? x : null })
check(!!tr1, 'if the move is refused the payout fails as before, to be retried', (await payment('T2')).payout_status)

// your 0.5% to your own phone
await call('PUT', '/api/admin/platform/fees', { token: admin, body: { bank: 'mpesa', account: '0722000000', accountName: 'Owner', auto: false, minAmount: 10, currentPassword: adminPassword } })
await M.FeeSweep.update({ status: 'sent' }, { where: { status: { [Op.in]: ['processing', 'unconfirmed'] } } })
await M.Payment.update({ created_at: new Date(Date.now() - 3600_000) }, { where: { mpesa_receipt: { [Op.like]: `G${run}%` } } })
await call('POST', '/api/admin/platform/fees/send', { token: admin, expect: [200, 201, 400] })
st = await state()
const feePhone = st.sent.b2b.at(-1)
check(feePhone?.channel === 'mpesa' && feePhone?.phone === '254722000000', 'the 0.5% fee transfer can go to your M-Pesa number', feePhone)

// ── 24. No notice from Safaricom: the Pull backup finds the payment ─────
const before24 = (await call('GET', '/api/admin/platform/mpesa', { token: admin }))?.gateway?.status
check(before24?.pull?.on === false && !!before24?.lastNoticeAt, 'the admin page knows the backup is off and when Safaricom last sent a notice', { pull: before24?.pull, at: before24?.lastNoticeAt })
const pr = await gw('POST', '/__test/pull-register')
check(Date.now() - Date.parse(pr?.cursor ?? '') > 46 * 3600_000, 'the first look goes back 47 hours, so rent already paid is found', pr?.cursor)
check(!!pr?.registeredAt, 'Pull is registered with Safaricom', pr)
await gw('POST', '/__test/pull-add', { transactionId: rid('PL1'), trxDate: '2026-12-19T13:26:07+03:00', msisdn: '254700000071', sender: 'JANE TENANT', transactiontype: 'c2b-pay-bill-debit', billreference: acct, amount: '7000' })
await gw('POST', '/__test/pull-add', { transactionId: 'TRADEPULL01', trxDate: '2026-12-19T13:27:00+03:00', msisdn: '254711111111', sender: 'A TRADER', transactiontype: 'c2b-pay-bill-debit', billreference: 'D3FA9B0C12E', amount: '500' })
await gw('POST', '/__test/pull-add', { transactionId: 'B2COUT0001', trxDate: '2026-12-19T13:28:00+03:00', msisdn: '254711111111', sender: 'X', transactiontype: 'b2c-business-payment', billreference: '', amount: '900' })
const run1 = await gw('POST', '/__test/pull-run')
check(run1?.found === 1, 'the pull finds the one rent payment Safaricom never announced', run1)
const pl1 = await until(async () => { const x = await payment('PL1'); return x?.payout_ref ? x : null })
check(pl1?.unit_id === units.A1.id && pl1?.gross_amount === 7000, 'it is matched to its unit and paid out like a notice', { u: pl1?.unit_id, amt: pl1?.gross_amount })
st = await state()
check(!st.rows.some(r => r.receipt === 'TRADEPULL01') && !st.rows.some(r => r.receipt === 'B2COUT0001'), 'trading payments and money going out are left alone')
await gw('POST', '/__test/pull-add', { transactionId: rid('PL1'), trxDate: '2026-12-19T13:26:07+03:00', msisdn: '254700000071', sender: 'JANE TENANT', transactiontype: 'c2b-pay-bill-debit', billreference: acct, amount: '7000' })
const run2 = await gw('POST', '/__test/pull-run')
check(run2?.found === 0 && (await M.Payment.count({ where: { mpesa_receipt: rid('PL1') } })) === 1, 'seen again in the next pull: counted once', run2)

// ── 24b. Paid from a bank app: the payer is the bank's own business number ──
await gw('POST', '/__test/paybill', { TransactionType: 'Pay Bill', TransID: rid('BK1'), TransTime: '20261219130000', TransAmount: '20000.00', BusinessShortCode: '4416792', BillRefNumber: `${acct} JANE TENANT`, MSISDN: '247247', FirstName: 'EQUITY BANK' })
const bk1 = await until(async () => { const x = await payment('BK1'); return x?.payout_ref ? x : null })
check(bk1?.unit_id === units.A1.id && bk1?.platform_fee === 100 && bk1?.agent_amount === 19900 && bk1?.payment_method === 'paybill', 'a bank app payment is recorded, split 0.5% and paid out, even with the bank\'s own words after the account', bk1 && { fee: bk1.platform_fee, share: bk1.agent_amount, how: bk1.payment_method, payout: bk1.payout_status })
check(bk1?.payer_name === 'EQUITY BANK', 'and shows which bank it came from', bk1?.payer_name)
await gw('POST', '/__test/pull-add', { transactionId: rid('BK2'), trxDate: '2026-12-19T14:00:00+03:00', msisdn: '522522', sender: 'KCB BANK', transactiontype: 'business-pay-bill', billreference: acct, amount: '9999' })
await gw('POST', '/__test/pull-add', { transactionId: rid('BKO'), trxDate: '2026-12-19T14:01:00+03:00', msisdn: '247247', sender: 'FPESA', transactiontype: 'business-pay-bill', billreference: '0110000', amount: '800' })
const asked0 = (await state()).sent.tx.length
const run3 = await gw('POST', '/__test/pull-run')
check(run3?.checking === 2 && run3?.found === 0 && !(await payment('BK2')), 'a label Safaricom\'s list does not explain is checked by receipt before it counts', run3)
await gw('POST', '/__test/receipt-result', { i: asked0, amount: 9000, debit: '522522 - KCB BANK' })
await gw('POST', '/__test/receipt-result', { i: asked0 + 1, amount: 800, debit: '4416792 - FPESA MARKETSYNC', credit: '247247 - EQUITY BANK' })
const bk2 = await until(async () => { const x = await payment('BK2'); return x?.payout_ref ? x : null })
check(bk2?.gross_amount === 9000 && bk2?.platform_fee === 45 && bk2?.unit_id === units.A1.id, 'then it is split and paid out, on Safaricom\'s amount', bk2 && { a: bk2.gross_amount, f: bk2.platform_fee })
check((await state()).rows.find(r => r.receipt === rid('BKO'))?.status === 'rejected' && !(await payment('BKO')), 'money that left the paybill under the same label is never taken as rent')
await gw('POST', '/__test/pull-add', { transactionId: rid('BK2'), trxDate: '2026-12-19T14:00:00+03:00', msisdn: '522522', sender: 'KCB BANK', transactiontype: 'business-pay-bill', billreference: acct, amount: '9000' })
const run4 = await gw('POST', '/__test/pull-run')
check(!run4?.checking && !run4?.found && (await M.Payment.count({ where: { mpesa_receipt: rid('BK2') } })) === 1, 'seen again: counted once', run4)
// The agent records it as "bank" with the M-Pesa code on the bank's message
const bankCode = 'U' + rid('BK3').replace(/[^A-Z0-9]/g, '').slice(-9).padStart(9, '0')
await call('POST', '/api/payments/manual', { token: t, expect: [200, 201], body: { unit_id: units.A1.id, gross_amount: 3000, month: 12, year: 2026, payment_method: 'bank', mpesa_receipt: bankCode } })
check((await state()).sent.tx.at(-1)?.receipt === bankCode, 'a bank entry with an M-Pesa code is checked with Safaricom', bankCode)
await gw('POST', '/__test/receipt-result', { amount: 3000, debit: '247247 - EQUITY BANK' })
const bk3 = await until(async () => { const x = await M.Payment.findOne({ where: { mpesa_receipt: bankCode } }); return x?.payout_ref ? x : null })
check(bk3?.payment_method === 'paybill' && bk3?.platform_fee === 15 && bk3?.gross_amount === 3000, 'and becomes a paybill payment: split and paid out', bk3 && { how: bk3.payment_method, f: bk3.platform_fee })
const txBefore = (await state()).sent.tx.length
await call('POST', '/api/payments/manual', { token: t, expect: [200, 201], body: { unit_id: units.A1.id, gross_amount: 3100, month: 12, year: 2026, payment_method: 'bank', mpesa_receipt: `FT${bankCode}X` } })
const ownBank = await M.Payment.findOne({ where: { mpesa_receipt: `FT${bankCode}X` } })
check((await state()).sent.tx.length === txBefore && ownBank?.platform_fee === 0 && ownBank?.payout_status === 'none', 'money sent to the agent\'s own bank account stays theirs: no fee, no payout', ownBank && { f: ownBank.platform_fee, p: ownBank.payout_status })

// ── 25. Safaricom's charge is deducted from the payout (sample tariff) ──
const tariff = await call('PUT', '/api/admin/platform/payout-charges', { token: admin, body: { bank: [{ upTo: 1000, charge: 10 }, { upTo: 250000, charge: 50 }], mpesa: [{ upTo: 1000, charge: 10 }, { upTo: 250000, charge: 50 }] } })
check(tariff?.bank?.length === 2 && tariff?.bank?.[1]?.charge === 50, 'the charge table is saved', tariff)
await paybill('C1', 5000, acct)
const c1 = await until(async () => { const x = await payment('C1'); return x?.payout_ref ? x : null })
st = await state()
const c1b = st.sent.b2b.find(b => b.ConversationID === c1?.payout_ref)
check(c1b?.amount === c1?.agent_amount - 50, 'the payout sends the share less the charge', { sent: c1b?.amount, share: c1?.agent_amount })
check(st.rows.find(r => r.conversation_id === c1?.payout_ref)?.charge === 50, 'FPESA Markets holds the charge back with the payout, so rent never dips into trading money')
await gw('POST', '/__test/payout-result', { conv: c1.payout_ref, charge: 52 })
const c1d = await until(async () => { const x = await payment('C1'); return x?.payout_status === 'sent' ? x : null })
check(c1d?.payout_charge === 50 && c1d?.payout_done === c1d?.agent_amount, 'confirmed: the whole share is paid, the charge recorded', { charge: c1d?.payout_charge, done: c1d?.payout_done })
st = await state()
check(st.rows.find(r => r.conversation_id === c1.payout_ref)?.charge === 52 && st.totals.charges >= 52, 'the ledger keeps the charge Safaricom actually reported', st.totals)

// ── 26. A share over 250,000 goes in parts ────────────────────────────────
await paybill('L1', 300000, acct)
const l1 = await until(async () => { const x = await payment('L1'); return x?.payout_ref ? x : null })
const part1 = (await state()).sent.b2b.find(b => b.ConversationID === l1?.payout_ref)
check(l1?.agent_amount === 298500 && part1?.amount === 250000 - 50, 'first part: 250,000 less its charge', { share: l1?.agent_amount, sent: part1?.amount })
await gw('POST', '/__test/payout-result', { conv: l1.payout_ref })
const l1b = await until(async () => { const x = await payment('L1'); return x?.payout_ref && x.payout_ref !== l1.payout_ref ? x : null })
const part2 = (await state()).sent.b2b.find(b => b.ConversationID === l1b?.payout_ref)
check(part2?.amount === 298500 - 250000 - 50 && l1b?.payout_status === 'processing' && l1b?.payout_done === 250000, 'the rest goes at once as a second part', { sent: part2?.amount, s: l1b?.payout_status, done: l1b?.payout_done })
await gw('POST', '/__test/payout-result', { conv: l1.payout_ref })
check((await payment('L1'))?.payout_status === 'processing', 'a repeated result for the first part changes nothing')
await gw('POST', '/__test/payout-result', { conv: l1b.payout_ref })
const l1c = await until(async () => { const x = await payment('L1'); return x?.payout_status === 'sent' ? x : null })
check(l1c?.payout_done === 298500 && l1c?.payout_charge === 100 && (l1c?.payout_receipt ?? '').includes(','), 'both parts confirmed: the whole share paid, two charges, two receipts', { done: l1c?.payout_done, charge: l1c?.payout_charge, r: l1c?.payout_receipt })
const tooBig = await fetch(`${setup.url}/payout`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${setup.key}` }, body: JSON.stringify({ key: `huge-${run}`, amount: 250001, paybill: '247247', account: '0123456789', remarks: 'x', resultUrl: `${API}/hooks/x`, timeoutUrl: `${API}/hooks/x` }) })
check(tooBig.status === 400, 'FPESA Markets refuses a single payout over 250,000', tooBig.status)

// ── 27. A lost answer: FPESA Markets says what happened ───────────────────
const { paymentEngine } = req('./services/PaymentEngine')
await gw('POST', '/__test/mode', { b2b: 'refuse' })
await paybill('LA1', 3000, acct)
const la = await until(async () => { const x = await payment('LA1'); return x?.payout_status === 'failed' ? x : null })
const old = new Date(Date.now() - 20 * 60_000)
// as if MarketSync was cut off before FPESA Markets' "refused" came back
await la.update({ payout_status: 'processing', payout_last_attempt_at: old, payout_error: null })
await gw('POST', '/__test/mode', { b2b: 'ok' })
await paymentEngine.reconcilePayouts()
let la2 = await payment('LA1')
check(la2?.payout_status === 'failed' && /sent again/.test(la2?.payout_error ?? ''), 'refused at FPESA Markets, answer lost: back to failed and retried automatically, not parked', { s: la2?.payout_status, e: la2?.payout_error })
// a request that never reached FPESA Markets at all
await la2.update({ payout_status: 'unconfirmed', payout_attempts: la2.payout_attempts + 3, payout_via: 'gateway', payout_last_attempt_at: old })
await paymentEngine.reconcilePayouts()
la2 = await payment('LA1')
check(la2?.payout_status === 'failed' && /never reached/.test(la2?.payout_error ?? ''), 'never reached FPESA Markets: nothing was sent, so it is retried', { s: la2?.payout_status, e: la2?.payout_error })
// one sent straight to Safaricom is never guessed at
await la2.update({ payout_status: 'unconfirmed', payout_attempts: la2.payout_attempts + 3, payout_via: 'daraja' })
await paymentEngine.reconcilePayouts()
check((await payment('LA1'))?.payout_status === 'unconfirmed', 'a request that went straight to Safaricom stays for a person to check')
// went through, answer lost: counted as paid
await la2.update({ payout_status: 'failed', payout_via: 'gateway' })
await paymentEngine.payout(la2.id)
const la3 = await payment('LA1')
const laConv = la3.payout_ref
await la3.update({ payout_ref: null, payout_last_attempt_at: old })
// Safaricom's result reaches FPESA Markets, but not MarketSync
await gw('POST', '/__test/marketsync-down', { down: true })
await gw('POST', '/__test/payout-result', { conv: laConv })
await gw('POST', '/__test/marketsync-down', { down: false })
await paymentEngine.reconcilePayouts()
const la4 = await payment('LA1')
check(la4?.payout_status === 'sent' && la4?.payout_done === la4?.agent_amount, 'paid at FPESA Markets, answer lost: marked paid, never sent twice', { s: la4?.payout_status, e: la4?.payout_error })
await call('PUT', '/api/admin/platform/payout-charges', { token: admin, body: { bank: [], mpesa: [] } })

// ── 28. Daily settlement: three payments, one transfer, one charge ───────
await call('PUT', '/api/admin/platform/payout-charges', { token: admin, body: { bank: [{ upTo: 250000, charge: 50 }], mpesa: [{ upTo: 250000, charge: 50 }] } })
await call('PUT', '/api/admin/platform/settlements/schedule', { token: admin, body: { mode: 'daily', hour: 23 } })
const sentBefore = (await state()).sent.b2b.length
await M.Agent.update({ payout_paybill: '247247', payout_account: '0123456789012' }, { where: { id: ag.id } })
for (const [id, amt] of [['Q1', 3000], ['Q2', 4000], ['Q3', 5000]]) await paybill(id, amt, acct)
const qs = await until(async () => { const r = await Promise.all(['Q1', 'Q2', 'Q3'].map(payment)); return r.every(x => x?.payout_status === 'queued') ? r : null })
check(!!qs && (await state()).sent.b2b.length === sentBefore, 'with daily settlements, each rent payment waits: nothing is sent yet', qs?.map(x => x?.payout_status))
const ov = await call('GET', '/api/admin/platform/settlements', { token: admin })
check(ov?.waiting?.amount >= 2985 + 3980 + 4975 && ov?.schedule?.mode === 'daily', 'the admin page shows what is waiting', ov?.waiting)
const ran = await call('POST', '/api/admin/platform/settlements/run', { token: admin })
check(ran?.made >= 1, 'send now: the settlement is made', ran)
const batch = await M.PayoutBatch.findOne({ where: { id: (await payment('Q1')).payout_batch_id } })
const out = (await state()).sent.b2b.find(b => b.ConversationID === batch?.ref)
check(batch?.amount === 2985 + 3980 + 4975 && batch?.payments_count === 3 && out?.amount === batch.amount - 50, 'one transfer for the three shares, less one charge', { amount: batch?.amount, n: batch?.payments_count, sent: out?.amount })
check((await state()).sent.b2b.length === sentBefore + 1, 'exactly one request went to Safaricom')
await gw('POST', '/__test/payout-result', { conv: batch.ref })
const settled = await until(async () => { const r = await Promise.all(['Q1', 'Q2', 'Q3'].map(payment)); return r.every(x => x?.payout_status === 'sent') ? r : null })
check(!!settled && settled.reduce((n, x) => n + x.payout_charge, 0) === 50, 'confirmed: all three paid out, the one charge shared between them', settled?.map(x => [x.payout_status, x.payout_charge]))
check((await batch.reload()).status === 'sent', 'the settlement is marked paid')
await gw('POST', '/__test/payout-result', { conv: batch.ref })
check((await state()).sent.b2b.length === sentBefore + 1, 'a repeated result sends nothing more')

// ── 28b. Same daily setting, agent on M-Pesa: KES 200 goes to the phone at once ──
await paybill('Q4', 1000, acct)
check((await until(async () => { const x = await payment('Q4'); return x?.payout_status === 'queued' ? x : null }))?.payout_status === 'queued', 'a bank share waits for the daily transfer')
await call('PUT', '/api/admin/platform/payout-charges', { token: admin, body: { bank: [{ upTo: 250000, charge: 50 }], mpesa: [{ upTo: 100, charge: 0 }, { upTo: 1500, charge: 5 }, { upTo: 250000, charge: 13 }] } })
await call('PATCH', '/api/agents/profile', { token: t, body: { payout_bank: 'mpesa', payout_account: '0712345678', payout_account_name: 'Gate Way', current_password: password } })
const q4 = await until(async () => { const x = await payment('Q4'); return x?.payout_ref ? x : null })
check(q4?.payout_status === 'processing', 'the agent changes to M-Pesa: the waiting share goes now', q4?.payout_status)
await paybill('Q5', 200, acct)
const q5 = await until(async () => { const x = await payment('Q5'); return x?.payout_ref ? x : null })
const o5 = (await state()).sent.b2b.find(b => b.ConversationID === q5?.payout_ref)
check(q5?.platform_fee === 1 && q5?.agent_amount === 199, 'KES 200: your fee is KES 1, the agent\'s share KES 199', { f: q5?.platform_fee, a: q5?.agent_amount })
check(o5?.channel === 'mpesa' && o5?.amount === 194, 'sent to the phone at once: KES 199 less Safaricom\'s KES 5', o5)
await gw('POST', '/__test/payout-result', { conv: q5.payout_ref })
check((await until(async () => { const x = await payment('Q5'); return x?.payout_status === 'sent' ? x : null }))?.payout_status === 'sent', 'and confirmed')
await call('PUT', '/api/admin/platform/settlements/schedule', { token: admin, body: { mode: 'instant', hour: 18 } })
await call('PUT', '/api/admin/platform/payout-charges', { token: admin, body: { bank: [], mpesa: [] } })

// ── 16. Sign-up emails ────────────────────────────────────────────────────
const { email } = req('./services/EmailService')
const { readSetting, writeSetting } = req('./services/settingsStore')
const html = email['html']({ to: 'x@example.com', subject: 'Welcome', heading: 'Welcome aboard, Gate.', lines: ['Line'], steps: [{ title: 'Add your properties', text: 'Each property gets a pay code.' }], facts: [{ label: 'Sign-in email', value: agentEmail }], button: { label: 'Open your dashboard', url: 'https://ineac.co' }, preheader: 'Pre' }, 'FPESA MarketSync Solutions')
check(/Welcome aboard, Gate\./.test(html) && /Add your properties/.test(html) && /Open your dashboard/.test(html) && /display:none/.test(html), 'the welcome email renders its headline, steps, details and button')
const savedEmail = await readSetting('email')
await writeSetting('email', { ...(savedEmail ?? {}), alertTo: 'alerts@fpesa.test, second@fpesa.test' }, null)
check(JSON.stringify(await email.alertRecipients()) === JSON.stringify(['alerts@fpesa.test', 'second@fpesa.test']), 'sign-up alerts go to the saved addresses')
await writeSetting('email', savedEmail ?? {}, null)

// ── Clean up the test admin's sessions; the test schema is dropped afterwards
console.log(`\n${passed} passed, ${failures} failed`)
process.exit(failures ? 1 : 0)
