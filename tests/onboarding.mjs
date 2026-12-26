// Sign-up to landlord statement: emailed codes, the owner's alert, the welcome
// guide, prepaid electricity, price changes, "how to pay" texts and payouts
// that wait for Safaricom. Emails are caught on this machine (nothing is sent),
// test phone numbers are suppressed, and it runs on a *_test schema only:
//   node .local/run-local.mjs sync nexgen_sms_signin_test
//   node .local/run-local.mjs sim  nexgen_sms_signin_test tests/onboarding.mjs [signin|tokens|prices|texts|links|mail|owner|sms]
// Each part stands alone, so they can run side by side; no part runs them all.
import http from 'http'
import crypto from 'crypto'
import path from 'path'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

if (!/_test$/.test(process.env.DB_SCHEMA ?? '')) throw new Error('Run on a *_test schema only')
const PARTS = ['signin', 'tokens', 'prices', 'texts', 'links', 'mail', 'owner', 'sms']
const only = process.argv[5]
if (only && !PARTS.includes(only)) throw new Error('Part is one of ' + PARTS.join(', '))
const part = (name) => !only || only === name
const slot = Math.max(0, PARTS.indexOf(only)) * 2
const MAIL_PORT = 5400 + slot, PORT = 5401 + slot, API = `http://localhost:${PORT}`
const inbox = []
let mailDown = false
http.createServer((rq, rs) => {
  let b = ''
  rq.on('data', (d) => { b += d }).on('end', () => {
    rs.setHeader('content-type', 'application/json')
    if (mailDown) { rs.statusCode = 500; return rs.end('{"message":"down"}') }
    if (rq.method === 'POST') { const m = JSON.parse(b); inbox.push({ ...m, to: [].concat(m.to)[0] }) }
    rs.end('{"id":"test","data":[]}')
  })
}).listen(MAIL_PORT)
Object.assign(process.env, { RESEND_API_URL: `http://localhost:${MAIL_PORT}`, VERCEL: '1', RATE_LIMIT_MAX: '5000', API_BASE_URL: API })

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const req = createRequire(path.join(root, 'sms-backend/dist/app.js'))
http.createServer(createRequire(import.meta.url)(path.join(root, 'api/index.js'))).listen(PORT)
const M = req('./models/index')
const bcrypt = req('bcrypt')
const { seal } = req('./services/secretBox')
const { writeSetting } = req('./services/settingsStore')
const { sequelize, DB_SCHEMA } = req('./config/db')

let passed = 0, failures = 0
const check = (ok, label, extra) => { if (ok) passed++; else failures++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok || extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 400)}`) }
async function call(method, p, { token, body } = {}) {
  const res = await fetch(API + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })
  const json = await res.json().catch(() => null)
  return { status: res.status, json, data: json?.data }
}
const mailTo = (to, re) => inbox.filter((m) => m.to === to && re.test(m.subject)).at(-1)
const codeIn = (m) => m?.subject.match(/^\d{6}/)?.[0]
const wrong = (c) => String((Number(c) + 1) % 1_000_000).padStart(6, '0')
const skipWait = () => sequelize.query(`UPDATE "${DB_SCHEMA}".kv_store SET expires_at = now() - interval '1 minute' WHERE key LIKE '%:wait'`)

const run = `${only ?? 'all'}${Date.now().toString().slice(-7)}`
const adminEmail = `root+${run}@marketsync-tests.org`, agentEmail = `agent+${run}@marketsync-tests.org`, alertTo = 'alerts@marketsync-tests.org'
const PW = 'Signin!23456'
await writeSetting('email', { provider: 'resend', apiKey: seal('test'), fromAddress: 'info@marketsync-tests.org', fromName: 'FPESA MarketSync', enabled: true, alertTo }, null)
await M.User.create({ email: adminEmail, password_hash: await bcrypt.hash(PW, 10), full_name: 'Root Test', phone: null, role: 'super_admin', is_active: true })

// ── Sign-up ────────────────────────────────────────────────────────────────
const form = { firstName: 'Asha', lastName: 'Tester', businessName: `Asha Homes ${run}`, email: agentEmail, phone: '+254700000041', password: PW,
  officeLocation: 'Westlands', idNumber: '12345678', kraPin: null, payoutBank: 'mpesa', payoutPaybill: null, payoutAccount: '0700000041', payoutAccountName: 'Asha Homes' }
let token, agentId
if (!part('signin')) {
  // The other parts only need an agent who is signed in
  const r = await call('POST', '/api/auth/register', { body: form })
  const v = await call('POST', '/api/auth/verify-code', { body: { ticket: r.data?.ticket, code: codeIn(mailTo(agentEmail, /sign-up code/)) } })
  token = v.data?.accessToken; agentId = v.data?.user.agentId
  check(!!token, 'a test agent signs up')
} else {
const bad = await call('POST', '/api/auth/register', { body: { ...form, email: 'nope' } })
check(bad.status >= 400 && bad.status < 500 && /email/i.test(JSON.stringify(bad.json)), 'a bad email is refused with a reason', bad.json)
const reg = await call('POST', '/api/auth/register', { body: form })
check(reg.status === 202 && reg.data?.codeRequired && !reg.data.accessToken, 'sign-up asks for a code first', reg)
check(reg.data?.devCode === undefined, 'the code is never in the answer')
check(!(await M.User.findOne({ where: { email: agentEmail } })), 'no account exists before the code is entered')
const c1 = codeIn(mailTo(agentEmail, /sign-up code/))
check(!!c1, 'the sign-up code is emailed')
const w1 = await call('POST', '/api/auth/verify-code', { body: { ticket: reg.data.ticket, code: wrong(c1) } })
check(w1.status === 400 && /4 tries left/.test(w1.json.message), 'a wrong code is refused and counted', w1.json)
const early = await call('POST', '/api/auth/resend-code', { body: { ticket: reg.data.ticket } })
check(early.status === 429, 'another code cannot be asked for straight away')
await skipWait()
const again = await call('POST', '/api/auth/resend-code', { body: { ticket: reg.data.ticket } })
const c2 = codeIn(mailTo(agentEmail, /sign-up code/))
check(again.status === 200 && c2 && !again.data.canText, 'after the wait, a new code is emailed', again)
if (c1 !== c2) check((await call('POST', '/api/auth/verify-code', { body: { ticket: reg.data.ticket, code: c1 } })).status === 400, 'the old code stops working')
const both = await Promise.all([0, 1].map(() => call('POST', '/api/auth/verify-code', { body: { ticket: reg.data.ticket, code: c2 } })))
const done = both.find((r) => r.data?.accessToken)
check(!!done && await M.User.count({ where: { email: agentEmail } }) === 1, 'the right code creates one account, even when sent twice at once', both.map((r) => r.status))
token = done?.data?.accessToken
agentId = done?.data?.user?.agentId
check(done?.data?.user?.role === 'agent' && !!done?.data?.user?.agentId, 'and signs the agent in')

// ── Emails after sign-up ───────────────────────────────────────────────────
const alert = mailTo(alertTo, /./)
check(!!alert && alert.html.includes(agentEmail), 'the owner is alerted about the sign-up', alert?.subject)
check(!JSON.stringify(alert ?? {}).includes('12345678'), 'the alert does not carry the ID number')
const welcome = mailTo(agentEmail, /Welcome/)
const guide = (await call('GET', '/api/meta/guide', { token })).data
check(guide?.length >= 10 && guide.every((s) => welcome?.html.includes(s.title.replace(/&/g, '&amp;')) && welcome?.text.includes(s.title.toUpperCase())), 'the welcome email carries every step of the guide', guide?.length)
check(/Add property/.test(welcome?.text ?? '') && /Send to owner/.test(welcome?.text ?? ''), 'from adding a property to sending the report')
check((await call('GET', '/api/meta/guide')).status === 401, 'the guide needs a sign-in')
const mailed = await call('POST', '/api/agents/guide/email', { token })
check(mailed.data?.sentTo === agentEmail && !!mailTo(agentEmail, /guide/i), 'the guide can be emailed again', mailed.json)
check((await call('POST', '/api/agents/guide/email', { token })).status === 429, 'but not over and over')

// ── Sign-in ────────────────────────────────────────────────────────────────
const badPw = await call('POST', '/api/auth/login', { body: { email: agentEmail, password: 'wrong-pass' } })
check(badPw.status === 401 && !badPw.data?.ticket, 'a wrong password gets no code')
const login = await call('POST', '/api/auth/login', { body: { email: agentEmail, password: PW } })
check(login.data?.codeRequired && !login.data.accessToken && login.data.canText, 'the right password asks for a code', login)
const lc = codeIn(mailTo(agentEmail, /sign-in code/))
const ok = await call('POST', '/api/auth/verify-code', { body: { ticket: login.data.ticket, code: lc } })
check(!!ok.data?.accessToken, 'the emailed code signs in', ok)
token = ok.data?.accessToken ?? token
check((await call('POST', '/api/auth/verify-code', { body: { ticket: login.data.ticket, code: lc } })).json?.code === 'CODE_RESTART', 'a code works once')
const l2 = await call('POST', '/api/auth/login', { body: { email: agentEmail, password: PW } })
const l2c = codeIn(mailTo(agentEmail, /sign-in code/))
const guesses = await Promise.all(Array.from({ length: 8 }, () => call('POST', '/api/auth/verify-code', { body: { ticket: l2.data.ticket, code: wrong(l2c) } })))
check(guesses.every((g) => g.status === 400), 'eight wrong guesses at once are all refused', guesses.map((g) => g.status))
check(!(await call('POST', '/api/auth/verify-code', { body: { ticket: l2.data.ticket, code: l2c } })).data?.accessToken, 'after five wrong codes even the right one is refused')
check(!!mailTo(agentEmail, /tried to sign in/), 'and the account holder is warned')
const l3 = await call('POST', '/api/auth/login', { body: { email: agentEmail, password: PW } })
await skipWait()
const sms = await call('POST', '/api/auth/resend-code', { body: { ticket: l3.data.ticket, text: true } })
check(sms.data?.via === 'sms' && /041$/.test(sms.data.sentTo), 'the code can be texted instead', sms)
mailDown = true
const down = await call('POST', '/api/auth/login', { body: { email: agentEmail, password: PW } })
check(down.data?.via === 'sms', 'when email is down the code is texted', down)
const rootIn = await call('POST', '/api/auth/login', { body: { email: adminEmail, password: PW } })
check(!!rootIn.data?.accessToken, 'the owner is never locked out by a broken email (no phone saved)', rootIn)
mailDown = false
const admin = rootIn.data?.accessToken
const rootCode = await call('POST', '/api/auth/login', { body: { email: adminEmail, password: PW } })
check(rootCode.data?.codeRequired && !rootCode.data.accessToken, 'with email working the owner needs the code too', rootCode)
const ph = await call('PATCH', '/api/auth/change-phone', { token: admin, body: { phone: '+254700000042', password: PW } })
check(ph.status === 200 && (await call('GET', '/api/auth/me', { token: admin })).data?.phone === '+254700000042', 'the owner can save a phone for codes', ph)
check((await call('PATCH', '/api/auth/change-phone', { token: admin, body: { phone: '+254700000043', password: 'nope-nope' } })).status >= 400, 'but not without the password')

// Changing the sign-in email: the new address has to answer
const nextEmail = `new+${run}@marketsync-tests.org`
const ce = await call('PATCH', '/api/auth/change-email', { token, body: { email: nextEmail, password: PW } })
check(ce.data?.codeRequired && !!(await M.User.findOne({ where: { email: agentEmail } })), 'a new sign-in email must be confirmed first', ce)
const ced = await call('POST', '/api/auth/verify-code', { body: { ticket: ce.data?.ticket, code: codeIn(mailTo(nextEmail, /code/)) } })
check(!!ced.data?.accessToken && !!(await M.User.findOne({ where: { email: nextEmail } })), 'the code sent to it completes the change', ced)
token = ced.data?.accessToken ?? token
}

// ── Prepaid electricity ────────────────────────────────────────────────────
const owner = (!only || only !== 'signin') && (await call('POST', '/api/owners', { token, body: { full_name: 'Land Lord', phone: '+254700000044', email: `landlord+${run}@marketsync-tests.org` } })).data
const mk = async (name, extra) => {
  const p = (await call('POST', '/api/properties', { token, body: { owner_id: owner.id, name, location: 'Ruaka', rent_due_day: 5, ...extra } }))
  if (!p.data) return p
  await call('POST', `/api/properties/${p.data.id}/rent-groups`, { token, body: { name: 'One Bedroom', rent_amount: 10000, unit_count: 4, unit_prefix: 'A', starting_number: 1 } })
  return (await call('GET', `/api/properties/${p.data.id}`, { token }))
}
const unit = (p, n) => p.units.find((u) => u.unit_number === n)
const tenant = (p, n, phone, x = {}) => call('POST', '/api/tenants', { token, body: { unit_id: unit(p, n).id, full_name: `Tenant ${n}`, phone, lease_start: new Date().toISOString().slice(0, 10), deposit_amount: 10000, deposit_paid: true, ...x } })
const board = async (p) => (await call('GET', `/api/billing/board/${p.id}`, { token })).data
const nairobi = () => { const [year, month] = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' }).split('-').map(Number); return { year, month } }
const row = async (p, n) => (await board(p))?.units.find((u) => u.unit_number === n)
const put = (p, units) => call('PUT', `/api/units/property/${p.id}/meters`, { token, body: { units } })
const tokenCourt = async () => (await mk('Token Court', { water_billing: 'flat', water_rate: 300, electricity_billing: 'token' })).data
if (part('tokens')) {
check((await mk('Bad Water', { water_billing: 'token' })).status === 400, 'water cannot be set to tokens')
const tok = await tokenCourt()
check(tok?.electricity_billing === 'token', 'a property can be set to prepaid tokens', tok)
const t1 = (await tenant(tok, 'A1', '+254700000045')).data
let a1 = await row(tok, 'A1')
check(a1?.rent_due === 10300 && !a1.breakdown?.electricity && a1.power_token === true, 'a tenant on tokens is billed rent and water, never electricity', a1)
check((await put(tok, [{ unit_id: unit(tok, 'A1').id, electricity_meter: '3712 0045 678' }, { unit_id: unit(tok, 'A2').id, electricity_meter: '37120045679' }])).data?.saved === 2, 'meter numbers are saved for the building')
check((await row(tok, 'A1')).electricity_meter === '37120045678', 'and shown on the rent board')
const dup = await put(tok, [{ unit_id: unit(tok, 'A3').id, electricity_meter: '37120045678' }])
check(dup.status === 400 && /same meter/.test(dup.json.message), 'the same meter number on two units is refused', dup.json)
check((await put(tok, [{ unit_id: unit(tok, 'A3').id, electricity_meter: '<b>' }])).status === 400, 'and so is one that is not a meter number')
const rd = await call('POST', `/api/billing/readings/${tok.id}`, { token, body: { utility: 'electricity', rate: 25, readings: [{ unit_id: unit(tok, 'A1').id, previous_reading: 0, current_reading: 100 }] } })
check(rd.status === 400 && (await call('GET', `/api/properties/${tok.id}`, { token })).data.electricity_billing === 'token', 'readings cannot bill a token building by accident', rd.json)
await call('POST', '/api/billing/charges', { token, body: { tenant_id: t1.id, amount: 500, description: 'Electricity tokens: 20 units' } })
check((await row(tok, 'A1')).rent_due === 10800, 'tokens the agent bought can be put on the tenant’s account')
const lp = await call('POST', '/api/leases/preview', { token, body: { tenant_id: t1.id } })
check(/tokens for meter number 37120045678/.test(JSON.stringify(lp.json)), 'the lease says the tenant buys tokens, with the meter number', lp.json)

}

// ── Price changes and mixed buildings ──────────────────────────────────────
if (part('prices')) {
const mix = (await mk('Mixed Court', { electricity_billing: 'flat', electricity_rate: 800 })).data
const m1 = (await tenant(mix, 'A1', '+254700000046')).data
await tenant(mix, 'A2', '+254700000047')
check((await row(mix, 'A1')).rent_due === 10800, 'fixed electricity is billed')
await put(mix, [{ unit_id: unit(mix, 'A2').id, electricity_token: true, electricity_meter: '14200011122' }])
check((await row(mix, 'A2')).rent_due === 10000 && (await row(mix, 'A1')).rent_due === 10800, 'one unit on tokens loses its electricity bill, the rest keep theirs', [(await row(mix, 'A2')).rent_due, (await row(mix, 'A1')).rent_due])
const group = mix.unit_type_groups[0].id
check((await call('PATCH', `/api/rent-groups/${group}`, { token, body: { rent_amount: 12000 } })).status === 200 && (await row(mix, 'A1')).rent_due === 12800, 'a new rent is on this month’s bill, as the screen says', await row(mix, 'A1'))
check((await call('PATCH', `/api/rent-groups/${group}`, { token, body: { rent_amount: 'abc' } })).status === 400, 'a rent that is not a number is refused')
const last = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 15))
const [ly, lm] = [last.getUTCFullYear(), last.getUTCMonth() + 1]
await M.Tenant.update({ lease_start: `${ly}-${String(lm).padStart(2, '0')}-01` }, { where: { id: m1.id } })
await sequelize.query(`UPDATE "${DB_SCHEMA}".tenants SET created_at = '${ly}-${String(lm).padStart(2, '0')}-02' WHERE id = '${m1.id}'`)
await board(mix)
const lastMonth = () => M.Charge.findAll({ where: { tenant_id: m1.id, year: ly, month: lm }, raw: true })
const before = (await lastMonth()).reduce((n, c) => n + c.amount, 0)
await call('PATCH', `/api/properties/${mix.id}`, { token, body: { service_charge: 700 } })
await board(mix)
const after = await lastMonth()
check(before > 0 && after.reduce((n, c) => n + c.amount, 0) === before, 'a service charge added today is not billed for months already closed', after.map((c) => [c.type, c.amount]))
check((await row(mix, 'A1')).breakdown?.service === 700, 'only from this month')
const el = await M.Charge.findOne({ where: { tenant_id: m1.id, type: 'electricity', year: new Date().getUTCFullYear(), month: new Date().getUTCMonth() + 1 } })
await call('POST', `/api/billing/charges/${el.id}/waive`, { token })
await call('PATCH', `/api/properties/${mix.id}`, { token, body: { electricity_rate: 900 } })
check((await el.reload()).amount === 0, 'a waived bill stays waived after a price change')

}

// ── How to pay, by SMS ─────────────────────────────────────────────────────
if (part('texts')) {
const tok = await tokenCourt()
const t1 = (await tenant(tok, 'A1', '+254700000045')).data
await put(tok, [{ unit_id: unit(tok, 'A1').id, electricity_meter: '37120045678' }])
check((await call('POST', '/api/tenants/pay-details', { token, body: { propertyId: tok.id } })).status === 400, 'without a paybill there is nothing to text')
const { mpesa } = req('./services/MpesaService')
const realConfig = mpesa.config.bind(mpesa)
mpesa.config = async () => ({ ...(await realConfig()), source: 'console', shortcode: '4416792' })
const texts = []
const { NotificationService } = req('./services/NotificationService')
const realSms = NotificationService.prototype.sendSms
NotificationService.prototype.sendSms = async function (to, m) { texts.push({ to, m }); return { messageId: 'test', status: 'Success' } }
const t3 = await tenant(tok, 'A3', '+254700000048', { send_pay_details: true })
check(t3.json?.payDetailsSent === true && texts.at(-1)?.m.includes(`Account ${tok.pay_code}A3`) && texts.at(-1).m.includes('4416792'), 'a new tenant is texted the paybill and their account', texts.at(-1))
const all = await call('POST', '/api/tenants/pay-details', { token, body: { propertyId: tok.id } })
check(all.data?.sent === 1 && all.data.skipped === 1, 'texting the building leaves out anyone just told', all.json)
check(texts.at(-1).m.includes('37120045678'), 'the text includes the token meter')
const other = await M.Agent.create({ user_id: (await M.User.create({ email: `o+${run}@marketsync-tests.org`, password_hash: 'x', full_name: 'Other', role: 'agent', is_active: true })).id, business_name: 'Other' })
const { TenantService } = req('./services/TenantService')
check(await new TenantService().sendPayDetails(other.id, { tenantId: t1.id }).then(() => false, (e) => e.status === 404 || e.statusCode === 404), 'another agent cannot text these tenants')

// ── The landlord's statement, by SMS and email ─────────────────────────────
const { nairobiDate } = req('./jobs/time')
const n = nairobiDate()
const rep = (await call('POST', '/api/reports/generate', { token, body: { propertyId: tok.id, monthYear: `${n.year}-${n.month}` } })).data
const sent = await call('POST', `/api/reports/${rep?.id}/send`, { token })
const st = mailTo(`landlord+${run}@marketsync-tests.org`, /statement/)
check(sent.status === 200 && !!st && /owner\/report/.test(st.html) && texts.some((x) => /statement/.test(x.m)), 'the landlord gets the statement by SMS and email', [sent.json, st?.subject])
NotificationService.prototype.sendSms = realSms

// ── Payouts that wait for Safaricom keep trying ────────────────────────────
const { retryPause, waitingOnSafaricom, shortOfMoney } = req('./services/PaymentEngine')
const short = shortOfMoney({ payout_part: 1000, payout_part_charge: 10, agent_amount: 1000 })
check(retryPause(1, short) === 600_000 && retryPause(40, short) === 1_800_000 && retryPause(40, 'other') === 6 * 3600_000, 'short of money: retried every half hour, not every six')
await M.PayoutBatch.bulkCreate([{ agent_id: agentId, amount: 1000, status: 'failed', attempts: 60, error: short }, { agent_id: agentId, amount: 1000, status: 'failed', attempts: 60, error: 'Account does not exist' }])
const { Op } = req('sequelize')
const keep = await M.PayoutBatch.findAll({ where: { agent_id: agentId, [Op.or]: [{ status: 'failed', attempts: { [Op.lt]: 10 } }, { status: 'failed', [Op.or]: waitingOnSafaricom('error') }] } })
check(keep.length === 1 && keep[0].error === short, 'after many tries only the ones waiting on Safaricom are still tried', keep.length)

}
// ── A mailbox that may only send as itself ─────────────────────────────────
if (part('mail')) {
const { email: mailer } = req('./services/EmailService')
const { readSetting } = req('./services/settingsStore')
const smtp = { provider: 'smtp', host: 'mail.marketsync-tests.org', port: 465, secure: true, username: 'info@marketsync-tests.org', password: seal('x'), fromAddress: 'no-reply@marketsync-tests.org', fromName: 'FPESA MarketSync', enabled: true, alertTo }
await writeSetting('email', smtp, null)
const tries = [], realTransport = mailer.transport
let refuse = (from) => !from.includes('<info@') && Object.assign(new Error("Can't send mail - all recipients were rejected: 553 5.7.1 <no-reply@marketsync-tests.org>: Sender address rejected: not owned by user info@marketsync-tests.org"), { responseCode: 553, code: 'EENVELOPE' })
mailer.transport = () => ({ sendMail: async (m) => { tries.push(m); const e = refuse(m.from); if (e) throw e } })
const login = () => call('POST', '/api/auth/login', { body: { email: agentEmail, password: PW } })
const l1 = await login()
check(l1.status === 200 && l1.data?.codeRequired && l1.data.via === 'email', 'the sign-in code still goes out by email', l1.json)
check(tries.length === 2 && tries[1].from === 'FPESA MarketSync <info@marketsync-tests.org>', 'sent from the mailbox itself when the chosen address is refused', tries.map((x) => x.from))
const v1 = await call('POST', '/api/auth/verify-code', { body: { ticket: l1.data?.ticket, code: tries.at(-1).subject.match(/^\d{6}/)?.[0] } })
check(!!v1.data?.accessToken, 'and the code in it signs the agent in', v1.json)
tries.length = 0; await login()
check(tries.length === 1 && (await readSetting('email')).sendAs === 'info@marketsync-tests.org', 'the next email goes out at the first try')
await writeSetting('email', smtp, null); refuse = () => Object.assign(new Error('Invalid login: 535 refused'), { responseCode: 535, code: 'EAUTH' }); tries.length = 0
check(await mailer.send({ to: agentEmail, subject: 'x', lines: ['x'] }) === false && tries.length === 1 && !(await readSetting('email')).sendAs, 'a wrong password is not mistaken for this')
mailer.transport = realTransport
}

// ── The payment link in a reminder, and the nudge before rent is due ───────
if (part('links')) {
const court = await tokenCourt()
const a1 = (await tenant(court, 'A1', '+254700000045')).data
const a3 = (await tenant(court, 'A3', '+254700000048')).data
const { mpesa } = req('./services/MpesaService')
const { NotificationService } = req('./services/NotificationService')
const { ReminderService, renderReminder, DEFAULT_UNPAID_TEMPLATE } = req('./services/ReminderService')
const { paymentEngine } = req('./services/PaymentEngine')
const { nairobiDate } = req('./jobs/time')
const conf = mpesa.config.bind(mpesa), stkPush = mpesa.stkPush, stkQuery = mpesa.stkQuery, sms = NotificationService.prototype.sendSms
mpesa.config = async () => ({ ...(await conf()), source: 'console', shortcode: '4416792' })
const prompts = [], texts = []
mpesa.stkPush = async (i) => { prompts.push(i); return { checkoutRequestId: `ws_${run}_${prompts.length}`, msisdn: i.phone.replace('+', '') } }
mpesa.stkQuery = async () => ({ resultCode: '', resultDesc: 'processing' })
NotificationService.prototype.sendSms = async (to, m) => { texts.push({ to, m }); return { messageId: 'test', status: 'Success' } }

const sentNow = await call('POST', '/api/reminders/send', { token, body: { tenantId: a1.id, channel: 'sms' } })
const link = texts.at(-1)?.m.match(/https?:\S+\/pay\/(\S+)$/)?.[1]
check(sentNow.status < 300 && !!link && link.startsWith(`${court.pay_code}A1-`), 'a reminder ends with the tenant\'s own payment link', [sentNow.json, texts.at(-1)?.m])
check((texts.at(-1)?.m ?? '').length <= 306, 'and still fits in two SMS', texts.at(-1)?.m.length)
const nameTo = (v) => call('PATCH', '/api/agents/profile', { token, body: { reminder_name: v } })
const agencyName = (await M.Agent.findByPk(agentId)).business_name
check(texts.at(-1).m.startsWith(`${agencyName.slice(0, 25).trim()}: `), 'a reminder starts with the agency name when no other name was chosen', texts.at(-1).m)
const posed = await Promise.all(['Safaricom', 'M-PESA', 'KCB Bank', 'x', 'A'.repeat(26), 'Homes <b>', 'pay.co.ke'].map(nameTo))
check(posed.every((r) => r.status === 400), 'a reminder name cannot pose as a bank or carry a link', posed.map((r) => r.status))
const named = await nameTo('  Amani   Homes ')
check(named.status === 200 && (await M.Agent.findByPk(agentId)).reminder_name === 'Amani Homes', 'the agent chooses the name on their reminders', named.json)
await call('POST', '/api/reminders/send', { token, body: { tenantId: a1.id, channel: 'sms' } })
check(texts.at(-1).m.startsWith('Amani Homes: ') && texts.at(-1).m.length <= 306, 'and the next reminder goes out in that name', texts.at(-1).m)
const open = async (c) => { const r = await fetch(`${API}/pay/${c}`); return { status: r.status, html: await r.text() } }
const p1 = await open(link)
const owed = (await req('./services/BillingService').billing.tenantTotals({ tenantId: a1.id }, nairobiDate().year, nairobiDate().month)).get(a1.id).balance
check(p1.status === 200 && p1.html.includes(`KES ${owed.toLocaleString('en-KE')}`) && p1.html.includes('4416792') && p1.html.includes(`${court.pay_code}A1`), 'the page shows what is owed, and the paybill as a second way', p1.status)
check(!p1.html.includes('700000045') && !p1.html.includes(a1.full_name), 'without the full phone number or full name')
check((await open(link + '.')).status === 200, 'a full stop caught at the end of the link does no harm')
const flip = link.slice(0, -1) + (link.endsWith('a') ? 'b' : 'a')
check((await open(flip)).status === 404 && (await open(link.replace('A1-', 'A3-'))).status === 404 && (await open('x')).status === 404, 'a guessed or swapped link opens nothing')
const pay = await call('POST', `/pay/${link}/prompt`, { body: { amount: 1500 } })
check(pay.status === 200 && prompts.at(-1)?.amount === 1500 && prompts.at(-1).account === `${court.pay_code}A1` && /700000045$/.test(prompts.at(-1).phone), 'one tap sends the M-Pesa prompt to the tenant\'s phone', [pay.json, prompts.at(-1)])
const st = (id, c = link) => call('GET', `/pay/${c}/status/${id}`)
check((await st(pay.data.id)).data?.status === 'pending', 'the page waits for M-Pesa')
const { payLinkFor } = req('./services/payLink')
const link3 = payLinkFor(a3.id, court.pay_code, 'A3').split('/').pop()
check((await st(pay.data.id, link3)).status === 404, 'another tenant\'s link cannot look at this payment')
await paymentEngine.handleStkCallback({ CheckoutRequestID: pay.data.id, ResultCode: 0, ResultDesc: 'ok', CallbackMetadata: { Item: [{ Name: 'Amount', Value: 1500 }, { Name: 'MpesaReceiptNumber', Value: `L${run.slice(-7)}`.toUpperCase() }, { Name: 'PhoneNumber', Value: 254700000045 }] } })
const paid = (await st(pay.data.id)).data
check(paid?.status === 'success' && !!paid.receipt, 'then shows the receipt', paid)
check((await open(link)).html.includes(`KES ${(owed - 1500).toLocaleString('en-KE')}`), 'and the balance comes down')
const bad = await call('POST', `/pay/${link}/prompt`, { body: { amount: 0 } })
check(bad.status === 400 && /Amount/.test(bad.json.message), 'a zero amount is refused with a reason', bad.json)
const other = await call('POST', `/pay/${link}/prompt`, { body: { amount: 10, phone: '0700000049' } })
check(other.status === 200 && /700000049$/.test(prompts.at(-1).phone), 'someone else can pay for them from another number')
const many = []; for (let i = 0; i < 4; i++) many.push((await call('POST', `/pay/${link}/prompt`, { body: { amount: 10 } })).status)
check(many.at(-1) === 429, 'prompts cannot be sent over and over', many)
mpesa.stkPush = async () => { throw new Error('secret detail') }
const down = await call('POST', `/pay/${link3}/prompt`, { body: { amount: 10 } })
check(down.status === 500 && /paybill/i.test(down.json.message) && !/secret/.test(down.json.message), 'if M-Pesa is down the page points to the paybill', down.json)
check(renderReminder(DEFAULT_UNPAID_TEMPLATE, { tenantName: 'A B', unitNumber: 'A1', propertyName: 'X', month: 'May', paybill: '1', account: 'Z', amountDue: 1, amountPaid: 0, arrears: 0, monthCharge: 1 }).endsWith('Account Z'), 'with no link the sentence still reads right')

// Before rent is due
const now = nairobiDate(), svc = new ReminderService()
const soon = new Date(Date.UTC(now.year, now.month, 3)) // the 3rd of next month
const days = Math.round((soon - Date.UTC(now.year, now.month - 1, now.day)) / 86400_000)
await M.Property.update({ rent_due_day: 3 }, { where: { id: court.id } })
await M.ReminderLog.destroy({ where: { property_id: court.id } })
texts.length = 0
check((await svc.sendUpcoming(agentId, days - 1)).sent === 0 && !texts.length, 'nobody is nudged on another day')
const early = await svc.sendUpcoming(agentId, days)
check(early.sent === 2 && texts.every((x) => /is due on 3 /.test(x.m) && /\/pay\//.test(x.m)), 'tenants are nudged before rent is due, with the date and the link', [early, texts[0]?.m])
check((await svc.sendUpcoming(agentId, days)).skipped === 2, 'once, not again the same day')
await M.ReminderLog.destroy({ where: { property_id: court.id } })
await call('POST', '/api/payments/manual', { token, body: { unit_id: unit(court, 'A3').id, tenant_id: a3.id, gross_amount: 900000, month: now.month, year: now.year, payment_method: 'cash' } })
const ahead = (await req('./services/BillingService').billing.tenantTotals({ tenantId: a3.id }, now.year, now.month)).get(a3.id).balance
const after = await svc.sendUpcoming(agentId, days)
check(ahead < 0 && after.sent === 1, 'a tenant who has paid ahead is left alone', [ahead, after])
const set = await call('PATCH', '/api/agents/profile', { token, body: { reminder_schedule: { day1: 1, day2: 7, day3: 15, before: 3, channels: ['sms'] } } })
const old = await call('PATCH', '/api/agents/profile', { token, body: { reminder_schedule: { day1: 2, day2: 7, day3: 15, channels: ['sms'] } } })
const kept = (await M.Agent.findByPk(agentId)).reminder_schedule
check(set.status === 200 && old.status === 200 && kept.before === 3 && kept.day1 === 2, 'the setting is saved, and an older app does not wipe it', [set.json?.message, old.json?.message, kept])
Object.assign(mpesa, { config: conf, stkPush, stkQuery }); NotificationService.prototype.sendSms = sms
}

// ── The owner portal: private link, isolation, and the agent's own figures ──
if (part('owner')) {
const { NotificationService } = req('./services/NotificationService')
const sms = NotificationService.prototype.sendSms, sent = []
NotificationService.prototype.sendSms = async (to, m) => { sent.push({ to, m }); return { messageId: 't', status: 'Success' } }
const O = '/api/owner-auth', mail = owner.email, pw = 'Landlord!2345'
const phone = `+25471${run.replace(/\D/g, '').slice(-7)}`
await call('PATCH', `/api/owners/${owner.id}`, { token, body: { phone } })
const home = (await mk('Owner Court')).data
const second = (await call('POST', '/api/owners', { token, body: { full_name: 'Other Lord', phone: '+254700000048' } })).data
const theirs = (await call('POST', '/api/properties', { token, body: { owner_id: second.id, name: 'Not Yours', location: 'Ruaka', rent_due_day: 5 } })).data
const t1 = (await tenant(home, 'A1', '+254700000049')).data
check(!!home && !!t1 && !('temporaryPassword' in (owner ?? {})), 'a building with a tenant; no password is ever shown to the agent')
check((await call('POST', `${O}/login`, { body: { phone, password: 'anything1' } })).status === 401, 'nobody can sign in before they are invited')

const inv = (await call('POST', `/api/owners/${owner.id}/invite`, { token })).data
const jt = inv?.link.split('/owner/join/')[1]
check(!!jt && inv.sent.email && inv.sent.sms && sent.at(-1).m.includes(inv.link) && mailTo(mail, /rent as it comes in/)?.html.includes('/owner/join/'), 'the invite goes by email and SMS, and to the agent', inv?.sent)
const otherAgent = await call('POST', `/api/owners/${crypto.randomUUID()}/invite`, { token })
check(otherAgent.status === 404, 'an agent can only invite their own landlords')
const info = await call('POST', `${O}/link`, { body: { token: jt } })
check(info.data?.fullName === 'Land Lord' && info.data.phone === phone, 'the link greets the landlord by name')
check((await call('POST', `${O}/join`, { body: { token: jt, password: 'short' } })).status === 400 && (await call('POST', `${O}/join`, { body: { token: jt, password: '12345678' } })).status === 400, 'weak passwords are refused')
const joined = await call('POST', `${O}/join`, { body: { token: jt, password: pw } })
let ot = joined.data?.accessToken
check(!!ot && !/password|hash/i.test(JSON.stringify(joined.data.owner)), 'they choose a password and are in', joined.json)
check((await call('POST', `${O}/join`, { body: { token: jt, password: 'Another!234' } })).status === 410, 'the link works once')
check((await call('GET', `${O}/live`, { token })).status === 401 && (await call('GET', '/api/properties', { token: ot })).status === 401, 'an agent session cannot open the portal, nor a landlord session the agent app')

const live = async (since) => (await call('GET', `${O}/live${since ? `?since=${since}` : ''}`, { token: ot })).data
const l0 = await live()
check(l0?.properties.length === 1 && l0.properties[0].name === 'Owner Court' && !JSON.stringify(l0).includes('Not Yours'), 'they see their own building and nobody else’s', l0?.properties)
const v1 = (await live(l0.version)); const at = v1.unchanged ? l0.version : v1.version
check((await live(at)).unchanged === true, 'with nothing new the answer says only that')
let paidAt = 0
const pay = await call('POST', '/api/payments/manual', { token, body: { unit_id: unit(home, 'A1').id, tenant_id: t1.id, gross_amount: 6000, month: nairobi().month, year: nairobi().year, payment_method: 'cash' } })
paidAt = Date.now(); const l1 = await live(at)
check(pay.status === 201 && !l1.unchanged && l1.totals.collected === 6000 && l1.latest[0]?.amount === 6000 && l1.latest[0].unit === 'A1', `a payment is on the landlord’s screen at the next look (${Date.now() - paidAt} ms)`, l1.totals)
await sequelize.query(`UPDATE "${DB_SCHEMA}".payments SET platform_fee = 30, agent_amount = 5970, updated_at = now() WHERE id = :id`, { replacements: { id: pay.data.id } })
const same = async (label) => {
  const b = await board(home), l = await live(), d = (await call('GET', `${O}/properties/${home.id}`, { token: ot })).data
  const keys = Object.keys(b.summary)
  check(keys.every((k) => l.properties[0][k] === b.summary[k] && d.summary[k] === b.summary[k]) && b.units.every((u, i) => d.units[i].paid === u.amount_paid && d.units[i].balance === u.balance && d.units[i].status === u.status), label, [b.summary, l.properties[0]])
  return d
}
const d1 = await same('landlord and agent see the same figures, unit by unit')
check(d1.money.net === d1.money.collected - d1.money.fees - d1.money.expenses && d1.money.fees === 630, 'the money adds up down to what is theirs', d1.money)
check((await call('GET', `${O}/properties/${theirs.id}`, { token: ot })).status === 404 && (await call('GET', `${O}/properties/x`, { token: ot })).status === 404, 'another landlord’s building does not open')
await call('PATCH', `/api/payments/${pay.data.id}/void`, { token, body: { reason: 'typed twice' } })
const d2 = await same('and still the same after the agent voids it')
check(d2.summary.total_collected === 0 && !d2.payments.length, 'the voided payment is gone from the landlord’s list')
await call('POST', '/api/reports/generate', { token, body: { propertyId: home.id, monthYear: `${nairobi().year}-${nairobi().month}` } })
const st = (await call('GET', `${O}/statements`, { token: ot })).data
const pg = await fetch(API + new URL(st[0].url).pathname), html = await pg.text()
check(st.length === 1 && pg.status === 200 && /Owner Court/.test(html), 'their statement opens')
check(!/platform fee|0\.5%/i.test(html), 'the statement does not name the platform fee')
const all = JSON.stringify([l1, d1, (await call('GET', `${O}/payments`, { token: ot })).data, (await call('GET', '/api/payments', { token })).json, (await call('GET', '/api/payments/summary', { token })).json, (await call('GET', '/api/agents/profile', { token })).json, (await call('GET', '/api/agents/stats', { token })).json, (await call('GET', '/api/reports', { token })).json])
check(!/platform_?fee|platform_?commission/i.test(all), 'neither the landlord nor the agent is sent the platform fee', all.match(/.{30}platform_?(fee|commission).{30}/i)?.[0])
check((await call('GET', '/api/agents/commission', { token })).status === 404, 'the old commission page is gone')

const li = await call('POST', `${O}/login`, { body: { phone: `0${phone.slice(4)}`, password: pw } })
check(!!li.data?.accessToken, 'they sign in with phone and password')
const ch = await call('POST', `${O}/change-password`, { token: ot, body: { currentPassword: pw, newPassword: 'NewLandlord!9' } })
check(!!ch.data?.accessToken && (await call('GET', `${O}/live`, { token: ot })).status === 401 && (await call('GET', `${O}/live`, { token: ch.data.accessToken })).status === 200, 'a new password ends every older session')
sent.length = 0
const f1 = await call('POST', `${O}/forgot`, { body: { phone } }), f2 = await call('POST', `${O}/forgot`, { body: { phone: '+254700000099' } })
check(f1.status === 200 && JSON.stringify(f1.json) === JSON.stringify(f2.json) && sent.length === 1 && !!mailTo(mail, /new password/), 'forgot password sends a link, and does not say who has an account')
const tries = []
for (let i = 0; i < 14; i++) tries.push((await call('POST', `${O}/login`, { body: { phone, password: 'wrong-one-1' } })).status)
check(tries[0] === 401 && tries.at(-1) === 429, 'guessing the password is stopped', tries)
NotificationService.prototype.sendSms = sms
}
// ── When the SMS account itself is refused, and paying from a bank app ─────
if (part('sms')) {
const axios = req('axios'), { Op } = req('sequelize')
const realAdapter = axios.defaults.adapter, prefixes = process.env.SMS_SUPPRESS_PREFIXES
const at = { user: 200, balance: 'KES 250.00', key: 200, answer: () => ({ status: 'Success', messageId: 'AT1' }) }, posts = []
// Every request to Africa's Talking stops here: nothing leaves this machine
axios.defaults.adapter = async (config) => {
  const url = String(config.url)
  if (!url.includes('africastalking.com')) return axios.getAdapter(realAdapter)(config)
  const isUser = url.includes('/version1/user'), code = isUser ? at.user : at.key
  const out = (data) => ({ data, status: 200, statusText: 'OK', headers: {}, config })
  if (code !== 200) throw new axios.AxiosError('Request failed with status code ' + code, 'ERR_BAD_REQUEST', config, null, { status: code, data: 'The supplied authentication is invalid', headers: {}, config, statusText: '' })
  if (isUser) return out({ UserData: { balance: at.balance } })
  const b = Object.fromEntries(new URLSearchParams(String(config.data)))
  posts.push(b)
  const r = at.answer(b)
  return out({ SMSMessageData: typeof r === 'string' ? { Message: r, Recipients: [] } : { Message: 'Sent', Recipients: [r] } })
}
process.env.SMS_SUPPRESS_PREFIXES = '+254799999'
await writeSetting('sms', { username: 'marketsync', apiKey: seal('test-key'), senderId: 'FPESA' }, null)
const { mpesa } = req('./services/MpesaService')
const conf = mpesa.config.bind(mpesa)
mpesa.config = async () => ({ ...(await conf()), source: 'console', shortcode: '4416792' })
const { smsPublicStatus } = req('./services/NotificationService')
const { runReminders } = req('./jobs/reminderCron')
const { nairobiDate } = req('./jobs/time')
const { paymentEngine } = req('./services/PaymentEngine')
const court = await tokenCourt()
const a1 = (await tenant(court, 'A1', '+254700000045')).data, a3 = (await tenant(court, 'A3', '+254700000048')).data
const mine = { tenant_id: [a1.id, a3.id] }
posts.length = 0

at.user = at.key = 401
const dead = await smsPublicStatus()
check(dead.health.state === 'refused' && /refuses the API key/.test(dead.health.reason) && !JSON.stringify(dead).includes('test-key'), 'the admin sees that Africa\'s Talking refuses the key', dead)
const bulk = () => call('POST', '/api/reminders/bulk', { token, body: { group: 'owing' } })
const b1 = await bulk()
check(b1.status === 503 && /not working/.test(b1.json.message) && (await M.ReminderLog.count({ where: mine })) === 0, 'the agent is told plainly, and no tenant is marked as reminded', b1.json)
await M.Agent.update({ reminder_schedule: { day1: nairobiDate().day, day2: 0, day3: 0, channels: ['sms'] } }, { where: { id: agentId } })
const c1 = await runReminders()
check(c1.sms === 'refused' && c1.sent === 0 && (await M.ReminderLog.count({ where: mine })) === 0, 'the daily run waits instead of using up the day', c1)
at.user = 200; at.balance = 'KES 0.0000'
check((await smsPublicStatus()).health.state === 'no_credit', 'an empty account is shown too')

at.balance = 'KES 250.00'; at.key = 200
await runReminders()
const auto = await M.ReminderLog.findAll({ where: { ...mine, status: 'delivered' } })
check(auto.length === 2 && posts.some((p) => p.to === '+254700000045' && p.from === 'FPESA' && p.username === 'marketsync'), 'once the key works, the same day\'s reminders go out by themselves', auto.length)
check(/Pay by M-Pesa or bank app: Paybill 4416792, Account \w+A1/.test(posts.find((p) => p.to === '+254700000045')?.message ?? ''), 'and say it can be paid from a bank app', posts[0]?.message)
const n0 = posts.length
await runReminders(); const b2 = await bulk()
check(posts.length === n0 && b2.data?.sent === 0 && b2.data.skipped === 2, 'nobody is reminded twice in a day', b2.json)

await M.ReminderLog.destroy({ where: mine })
at.answer = (b) => (b.to === '+254700000048' ? { status: 'InvalidPhoneNumber' } : { status: 'Success', messageId: 'AT2' })
const b3 = await bulk()
check(b3.data?.sent === 1 && b3.data.failed === 1, 'one wrong number does not stop the others', b3.json)
at.answer = () => ({ status: 'Success', messageId: 'AT3' })
const b4 = await bulk()
check(b4.data?.sent === 1 && b4.data.skipped === 1, 'a text that failed can be sent again at once', b4.json)

await M.ReminderLog.destroy({ where: mine }); posts.length = 0
at.answer = (b) => (b.from ? 'InvalidSenderId' : { status: 'Success', messageId: 'AT4' })
const b5 = await bulk()
check(b5.data?.sent === 2 && posts.at(-1).from === undefined, 'a sender name that is not approved does not block the text', b5.json)

// Accounts as bank apps send them
const acct = `${court.pay_code}A1`, unitOf = async (ref) => (await paymentEngine.resolveAccount(ref)).unit?.unit_number ?? null
const refs = [acct, `${acct} JANE W`, `RENT/${acct}`, `${court.pay_code} A1 JANE`, `JANE ${acct} DEC`]
const got = []; for (const r of refs) got.push(await unitOf(r))
check(got.every((u) => u === 'A1'), 'the unit is found with a bank\'s own words around the account', got)
check((await unitOf(`${acct} ${court.pay_code}A3`)) === null && (await unitOf('EQUITY BANK 2026')) === null, 'two units in one reference, or none, is never guessed')
Object.assign(process.env, { SMS_SUPPRESS_PREFIXES: prefixes })
axios.defaults.adapter = realAdapter; mpesa.config = conf
}
console.log(`\n${only ?? 'all'}: ${passed} passed, ${failures} failed`)
process.exit(failures ? 1 : 0)
