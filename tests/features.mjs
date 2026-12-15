// Tests for: fee on paybill money only, months paid ahead, part payments,
// tailored reminders, lease agreements (send, sign, signed PDF), tenant
// documents, deposit billing, notice to vacate, tenant import, password reset.
//   API=... ADMIN_EMAIL=... ADMIN_PASSWORD=... node tests/features.mjs
// Uses made-up 07000000xx numbers (no SMS is sent when SMS_SUPPRESS_PREFIXES
// covers them) and deletes the agent it creates.
import zlib from 'zlib'
import { PDFDocument } from 'pdf-lib'

const API = (process.env.API ?? 'http://localhost:5370').replace(/\/$/, '')
let failures = 0
const check = (ok, label) => { if (!ok) failures++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`) }
async function call(method, path, { token, body, expect = [200, 201] } = {}) {
  const res = await fetch(API + path, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}),
      // The signing page posts back to the API it was served from, as a browser does
      ...(path.startsWith('/lease/') ? { origin: API } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  let data = null
  try { data = await res.json() } catch { /* not json */ }
  const ok = [].concat(expect).includes(res.status)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${res.status} ${method} ${path.replace(/\/lease\/[^/]+/, '/lease/••••').replace(/\/hooks\/pay\/[^/]+/, '/hooks/pay/••••')}${ok ? '' : '  ' + JSON.stringify(data).slice(0, 300)}`)
  return data
}
/** Signing links name the public domain; open them on the server under test. */
const local = (link) => API + '/lease/' + String(link ?? '').split('/lease/')[1]
async function raw(path, token) {
  const r = await fetch(API + path, { headers: token ? { authorization: `Bearer ${token}` } : {} })
  return { status: r.status, buf: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') ?? '' }
}

/** A real PNG (white, with a dark stroke) as a data URL — stands in for a drawn signature. */
function signaturePng(w = 300, h = 100) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = crcTable[(c ^ x) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0 }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]) }
  const rows = []
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3, 255); row[0] = 0
    for (let x = 20; x < w - 20; x++) { const yy = Math.round(h / 2 + Math.sin(x / 15) * 20); if (Math.abs(yy - y) < 2) row.fill(20, 1 + x * 3, 4 + x * 3) }
    rows.push(row)
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
  return 'data:image/png;base64,' + png.toString('base64')
}

const nairobi = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const [year, month] = nairobi.split('-').map(Number)
const monthStr = `${year}-${String(month).padStart(2, '0')}`
const plus = (n) => { const i = year * 12 + month - 1 + n; return `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}` }
const run = Date.now().toString().slice(-7)

const admin = (await call('POST', '/api/auth/login', { body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } }))?.data?.accessToken
const hook = ((await call('GET', '/api/admin/platform/mpesa', { token: admin }))?.data?.confirmationUrl ?? '').replace(/^https?:\/\/[^/]+/, '').replace(/\/c2b\/confirm$/, '')

// ── Agent, property with 8 units at KES 10,000 ──────────────────────────────
const email = `feat+${run}@example.com`
let password = 'FeatureTest!2345'
await call('POST', '/api/auth/register', { body: {
  firstName: 'Feature', lastName: 'Test', email, password, phone: '0700000011', businessName: 'Feature Lettings',
  officeLocation: 'Kilimani', payoutBank: 'equity', payoutAccount: '0123456789', payoutAccountName: 'Feature Lettings',
} })
let t = (await call('POST', '/api/auth/login', { body: { email, password } }))?.data?.accessToken
const owner = (await call('POST', '/api/owners', { token: t, body: { full_name: 'Feature Owner', phone: '0700000012' } }))?.data
const prop = (await call('POST', '/api/properties', { token: t, body: { owner_id: owner?.id, name: 'Feature Gardens', location: 'Nairobi', default_rent: 10000, rent_due_day: 5, late_fee: 500 } }))?.data
const propId = prop?.id
await call('POST', `/api/properties/${propId}/rent-groups`, { token: t, body: { name: 'Bedsitter', rent_amount: 10000, unit_count: 8, unit_prefix: 'B', starting_number: 1 } })
const units = ((await call('GET', `/api/units/property/${propId}`, { token: t }))?.data ?? []).sort((a, b) => a.unit_number.localeCompare(b.unit_number, undefined, { numeric: true }))
const [uA, uB, uC, uD, uE, uF] = units
const addTenant = async (unit, name, phone, extra = {}) => (await call('POST', '/api/tenants', { token: t, body: { unit_id: unit.id, full_name: name, phone, lease_start: `${monthStr}-01`, deposit_amount: 10000, deposit_paid: true, ...extra } }))?.data
const A = await addTenant(uA, 'Alice Advance', '0700000013', { national_id: '12345678' })
const B = await addTenant(uB, 'Brian Partial', '0700000014')
const C = await addTenant(uC, 'Carol Unpaid', '0700000015')
const D = await addTenant(uD, 'Dan Deposit', '0700000016', { deposit_amount: 10000, deposit_paid: false })
const acct = (u) => `${prop?.pay_code}${u.unit_number}`
const pay = (id, amount, u) => call('POST', `${hook}/c2b/confirm`, { body: { TransID: `FT${run}${id}`, TransAmount: String(amount), BillRefNumber: acct(u), MSISDN: '254700000013', TransTime: `${monthStr.replace('-', '')}10120000` } })

// ── Six months paid at once ──────────────────────────────────────────────────
await pay('A', 60000, uA)
let board = (await call('GET', `/api/billing/board/${propId}?month=${monthStr}`, { token: t }))?.data
let row = board?.units?.find(r => r.unit_id === uA.id)
check(row?.status === 'paid' && row?.months_ahead === 5 && row?.paid_through === plus(5), `6 months paid: paid, 5 months ahead, paid through ${row?.paid_through} (want ${plus(5)})`)
{
  const m = (await call('GET', `/api/billing/months/${A?.id}`, { token: t }))?.data
  const ahead = (m?.months ?? []).filter(x => x.status === 'ahead').length
  check(m?.months_paid === 6 && ahead === 5 && m?.paid_through === plus(5), `month by month: ${m?.months_paid} months paid, ${ahead} ahead`)
  check(m?.months?.[0]?.status === 'paid' && m?.months?.some(x => x.status === 'upcoming'), 'this month paid, later months upcoming')
}

// ── Part payment and nothing paid ───────────────────────────────────────────
await pay('B', 4000, uB)
board = (await call('GET', `/api/billing/board/${propId}?month=${monthStr}`, { token: t }))?.data
row = board?.units?.find(r => r.unit_id === uB.id)
check(row?.status === 'partial' && row?.balance === 6000 && row?.amount_paid === 4000, `part payment: partial, balance ${row?.balance}`)
check(board?.units?.find(r => r.unit_id === uC.id)?.status === 'unpaid', 'no payment: unpaid')

// ── Fee only on paybill money ───────────────────────────────────────────────
const cash = (await call('POST', '/api/payments/manual', { token: t, body: { unit_id: uE.id, gross_amount: 3000, month, year, payment_method: 'cash' } }))?.data
// ── Recorded offline, synced later (twice) ──────────────────────────────────
{
  const ref = `off-${run}-0001`
  const at = new Date(Date.now() - 3 * 3600_000).toISOString()
  const body = { unit_id: uC.id, gross_amount: 1500, month, year, payment_method: 'cash', client_ref: ref, received_at: at }
  const first = (await call('POST', '/api/payments/manual', { token: t, body, expect: 201 }))?.data
  const again = (await call('POST', '/api/payments/manual', { token: t, body, expect: 200 }))?.data
  check(first?.id && again?.id === first.id, 'offline payment synced twice is saved once')
  check(Math.abs(new Date(first?.created_at).getTime() - new Date(at).getTime()) < 2000, `offline payment keeps the time it was received (${first?.created_at})`)
  await call('POST', '/api/payments/manual', { token: t, body: { ...body, client_ref: `off-${run}-0002`, received_at: new Date(Date.now() + 86400_000).toISOString() }, expect: 400 })
  const v = await call('PATCH', `/api/payments/${first?.id}/void`, { token: t, body: { reason: 'test entry' } })
  check(v?.data?.is_voided === true, 'offline test payment voided')
}
check(cash?.platform_fee === 0 && cash?.agent_amount === 3000, `cash payment carries no platform fee (fee ${cash?.platform_fee})`)
{
  const pays = (await call('GET', `/api/payments?month=${monthStr}`, { token: t }))?.data ?? []
  const pb = pays.find(p => p.mpesa_receipt === `FT${run}A`)
  check(pb?.platform_fee === 300 && pb?.agent_amount === 59700, `paybill payment keeps 0.5% (fee ${pb?.platform_fee})`)
}

// ── Deposit billed to the tenant's account ──────────────────────────────────
row = board?.units?.find(r => r.unit_id === uD.id)
check(row?.rent_due === 20000 && row?.breakdown?.deposit === 10000, `unpaid deposit is owed with the rent (${row?.rent_due})`)

// ── Reminders tailored by status ────────────────────────────────────────────
{
  const p = (await call('GET', '/api/reminders/preview?group=partial', { token: t }))?.data
  const b = p?.tenants?.find(x => x.tenant_id === B?.id)
  check(p?.tenants?.length === 1 && b && /KES 4,000/.test(b.message) && /KES 6,000/.test(b.message), `part-paid reminder quotes paid 4,000 and balance 6,000: "${b?.message}"`)
  const u = (await call('GET', '/api/reminders/preview?group=unpaid', { token: t }))?.data
  const c = u?.tenants?.find(x => x.tenant_id === C?.id)
  check(u?.tenants?.every(x => x.status === 'unpaid') && c && /KES 10,000/.test(c.message) && !u.tenants.some(x => x.tenant_id === A?.id || x.tenant_id === B?.id),
    `unpaid group excludes paid and part-paid tenants: "${c?.message}"`)
  const all = (await call('GET', '/api/reminders/preview?group=owing', { token: t }))?.data
  check(all?.counts?.total === 3 && all?.counts?.partial === 1 && all?.counts?.unpaid === 2, `everyone who owes: ${JSON.stringify(all?.counts)}`)
}
{
  const r = (await call('POST', '/api/reminders/bulk', { token: t, body: { group: 'unpaid' } }))?.data
  check(r?.sent === 2 && r?.remaining === 0, `unpaid group sent (${r?.sent})`)
  const again = (await call('POST', '/api/reminders/bulk', { token: t, body: { group: 'owing' } }))?.data
  check(again?.sent === 1 && again?.skipped === 2, `second send skips those reminded today (sent ${again?.sent}, skipped ${again?.skipped})`)
  await call('POST', '/api/reminders/send', { token: t, body: { tenantId: A?.id, channel: 'sms' }, expect: 400 }) // owes nothing
  const logs = (await call('GET', '/api/reminders/logs', { token: t }))?.data ?? []
  check(logs.length === 3 && logs.some(l => /thank you for your payment of KES 4,000/i.test(l.message_body)), 'reminder log keeps each tailored message')
}

// ── Lease agreements ─────────────────────────────────────────────────────────
const def = (await call('GET', '/api/leases/default-template', { token: t }))?.data
check((def?.body ?? '').includes('[Tenant Name]'), 'default agreement available')
await call('POST', '/api/leases/templates', { token: t, body: { name: 'x', kind: 'text', body: 'short' }, expect: 400 })
const tpl = (await call('POST', '/api/leases/templates', { token: t, body: { name: 'Standard residential', kind: 'text', body: def?.body } }))?.data
const pv = (await call('POST', '/api/leases/preview', { token: t, body: { tenant_id: A?.id, template_id: tpl?.id, end_date: `${year + 1}-${monthStr.slice(5)}-01` } }))?.data
check(/Alice Advance/.test(pv?.body ?? '') && /KES 10,000/.test(pv?.body ?? '') && /12345678/.test(pv?.body ?? '') && !/\[Tenant Name\]/.test(pv?.body ?? ''), 'preview fills the tenant, ID and rent')
await call('POST', '/api/leases', { token: t, body: { tenant_id: A?.id, template_id: tpl?.id, end_date: `${monthStr}-01` }, expect: 400 }) // ends before it starts
const sent = (await call('POST', '/api/leases', { token: t, body: { tenant_id: A?.id, template_id: tpl?.id, end_date: `${year + 1}-${monthStr.slice(5)}-01` } }))?.data
const link = sent?.link ?? ''
const token = link.split('/lease/')[1]
check(/\/lease\/[A-Za-z0-9_-]{30,}$/.test(link) && sent?.sms_sent === true, 'lease saved and the link texted')
{
  const r = await fetch(`${API}/lease/${token}`)
  const html = await r.text()
  check(r.status === 200 && html.includes('Alice Advance') && html.includes('Sign the lease') && /Lease starts/.test(html), `${r.status} tenant signing page`)
  const doc = await raw(`/lease/${token}/document.pdf`)
  check(doc.status === 200 && doc.buf.subarray(0, 4).toString() === '%PDF', `${doc.status} agreement PDF for the tenant`)
  const bad = await fetch(`${API}/lease/not-a-real-token-1234567890`)
  check(bad.status === 404, `${bad.status} wrong link refused`)
}
check(((await call('GET', `/api/leases?tenantId=${A?.id}`, { token: t }))?.data?.rows?.[0]?.status) === 'viewed', 'opening the link marks it viewed')
await call('POST', `/lease/${token}/sign`, { body: { name: 'Alice Advance', signature: 'data:image/png;base64,AAAA', agree: true }, expect: 400 })
await call('POST', `/lease/${token}/sign`, { body: { name: 'Alice Advance', signature: signaturePng(), agree: false }, expect: 400 })
await call('POST', `/lease/${token}/sign`, { body: { name: 'Alice W. Advance', signature: signaturePng(), agree: true } })
await call('POST', `/lease/${token}/sign`, { body: { name: 'Alice', signature: signaturePng(), agree: true }, expect: 409 })
{
  const l = (await call('GET', `/api/leases?tenantId=${A?.id}`, { token: t }))?.data?.rows?.[0]
  check(l?.status === 'signed' && l?.signer_name === 'Alice W. Advance' && !!l?.signed_at, 'lease signed by the tenant')
  const pdf = await raw(`/api/leases/${l?.id}/pdf`, t)
  check(pdf.status === 200 && pdf.buf.subarray(0, 4).toString() === '%PDF' && pdf.buf.length > 3000, `${pdf.status} signed lease PDF (${pdf.buf.length} bytes)`)
  const docs = (await call('GET', `/api/tenants/${A?.id}/documents`, { token: t }))?.data
  check(docs?.leases?.some(x => x.status === 'signed'), 'signed lease is on the tenant record')
  const ten = (await call('GET', `/api/tenants/${A?.id}`, { token: t }))?.data
  check(ten?.lease_end === `${year + 1}-${monthStr.slice(5)}-01` && ten?.lease_start === `${monthStr}-01`, `tenant record: lease ${ten?.lease_start} to ${ten?.lease_end}`)
  const page = await fetch(`${API}/lease/${token}`).then(r => r.text())
  check(/Signed by Alice W\. Advance/.test(page), 'link shows the signed copy afterwards')
  const copy = await raw(`/lease/${token}/signed.pdf`)
  check(copy.status === 200 && copy.buf.subarray(0, 4).toString() === '%PDF', `${copy.status} tenant downloads the signed copy`)
}

// The agency's own PDF agreement
{
  const src = await PDFDocument.create()
  src.addPage([595, 842]).drawText('Feature Lettings tenancy agreement — page 1', { x: 50, y: 780, size: 14 })
  const b64 = Buffer.from(await src.save()).toString('base64')
  await call('POST', '/api/leases/templates', { token: t, body: { name: 'Not a pdf', kind: 'pdf', file_base64: Buffer.from('hello world').toString('base64') }, expect: 400 })
  const ptpl = (await call('POST', '/api/leases/templates', { token: t, body: { name: 'Our own lease (PDF)', kind: 'pdf', file_base64: b64, file_name: 'our-lease.pdf' } }))?.data
  check(ptpl?.kind === 'pdf' && !ptpl?.file, 'PDF agreement saved (file not echoed back)')
  const list = (await call('GET', '/api/leases/templates', { token: t }))?.data ?? []
  check(list.length === 2 && !JSON.stringify(list).includes('"file":'), 'templates list leaves file bytes out')
  const s2 = (await call('POST', '/api/leases', { token: t, body: { tenant_id: B?.id, template_id: ptpl?.id } }))?.data
  const tok2 = (s2?.link ?? '').split('/lease/')[1]
  await call('POST', `/lease/${tok2}/sign`, { body: { name: 'Brian Partial', signature: signaturePng(), agree: true } })
  const pdf = await raw(`/api/leases/${s2?.lease?.id}/pdf`, t)
  const pages = pdf.status === 200 ? (await PDFDocument.load(pdf.buf)).getPageCount() : 0
  check(pages === 2, `signed PDF lease = their pages + a signature page (${pages} pages)`)
  // Resend a fresh link: the old one stops working
  const rs = (await call('POST', `/api/leases/${s2?.lease?.id}/resend`, { token: t }))?.data
  check((await fetch(`${API}/lease/${tok2}`)).status === 404 && (await fetch(local(rs?.link))).status === 200, 'resending replaces the link')
  await call('DELETE', `/api/leases/templates/${ptpl?.id}`, { token: t })
  check(((await call('GET', '/api/leases/templates', { token: t }))?.data ?? []).length === 1, 'used PDF agreement hidden, lease keeps its document')
  check((await raw(`/api/leases/${s2?.lease?.id}/pdf`, t)).status === 200, 'signed lease still downloads after its template is removed')
}
// Cancel an unsigned lease: its link stops working
{
  const s3 = (await call('POST', '/api/leases', { token: t, body: { tenant_id: C?.id } }))?.data
  await call('POST', `/api/leases/${s3?.lease?.id}/cancel`, { token: t })
  check((await fetch(local(s3?.link))).status === 404, 'cancelled lease link stops working')
}

// ── Files on the tenant record ──────────────────────────────────────────────
{
  const png = signaturePng().split(',')[1]
  await call('POST', `/api/tenants/${A?.id}/documents`, { token: t, body: { title: 'Bad', file_base64: Buffer.from('MZ-not-allowed').toString('base64') }, expect: 400 })
  const up = (await call('POST', `/api/tenants/${A?.id}/documents`, { token: t, body: { title: 'ID copy', kind: 'id', file_base64: png, file_name: 'id.png' } }))?.data
  check(up?.mime === 'image/png' && !up?.data, 'ID copy uploaded to the tenant')
  const f = await raw(`/api/tenants/${A?.id}/documents/${up?.id}`, t)
  check(f.status === 200 && f.type.includes('image/png'), `${f.status} file downloads`)
  await call('GET', `/api/tenants/${B?.id}/documents/${up?.id}`, { token: t, expect: 404 }) // not that tenant's file
  await call('DELETE', `/api/tenants/${A?.id}/documents/${up?.id}`, { token: t })
}

// ── Notice to vacate ─────────────────────────────────────────────────────────
await call('PATCH', `/api/tenants/${C?.id}`, { token: t, body: { notice_date: nairobi, planned_move_out: `${plus(1)}-28` } })
{
  const o = (await call('GET', '/api/billing/overview', { token: t }))?.data
  check(o?.moving_out?.some(x => x.id === C?.id), 'dashboard lists tenants who gave notice')
  check(o?.fees === 320 && o?.tenants_partial >= 1, `dashboard fees: 0.5% of the two paybill payments, none on cash (${o?.fees})`)
}

// ── Import tenants from a spreadsheet ───────────────────────────────────────
{
  const rows = [
    { unit: uF.unit_number, full_name: 'Imported One', phone: '0700000017', lease_start: `${monthStr}-01`, deposit_amount: '10000', deposit_paid: 'yes' },
    { unit: units[6].unit_number.toLowerCase(), full_name: 'Imported Two', phone: '+254 700 000 018', lease_start: `${monthStr}-01`, opening_balance: '2500', deposit_amount: '10000', deposit_paid: 'yes' },
    { unit: units[7].unit_number, full_name: 'No Deposit', phone: '0700000021', lease_start: `${monthStr}-01` },
    { unit: uA.unit_number, full_name: 'Taken Unit', phone: '0700000019', lease_start: `${monthStr}-01` },
    { unit: units[7].unit_number, full_name: 'Bad Phone', phone: '12345', lease_start: `${monthStr}-01` },
    { unit: 'Z99', full_name: 'No Such Unit', phone: '0700000020', lease_start: `${monthStr}-01` },
  ]
  const dry = (await call('POST', '/api/tenants/import', { token: t, body: { propertyId: propId, rows, dryRun: true } }))?.data
  check(dry?.ready === 2 && dry?.errors?.length === 4 && dry?.created === 0 && dry?.errors?.some(e => /deposit/i.test(e.message)), `import check: 2 ready, 4 rejected incl. no deposit (${dry?.errors?.map(e => e.message).join(' | ')})`)
  const imp = (await call('POST', '/api/tenants/import', { token: t, body: { propertyId: propId, rows } }))?.data
  check(imp?.created === 2, `imported ${imp?.created} tenants`)
  board = (await call('GET', `/api/billing/board/${propId}?month=${monthStr}`, { token: t }))?.data
  const two = board?.units?.find(r => r.unit_id === units[6].id)
  check(two?.tenant?.name === 'Imported Two' && two?.rent_due === 12500, `imported tenant billed rent + opening balance (${two?.rent_due})`)
  await call('POST', '/api/tenants/import', { token: t, body: { propertyId: propId, rows: Array.from({ length: 501 }, () => rows[0]) }, expect: 400 })
}

// ── Field limits ─────────────────────────────────────────────────────────────
await call('POST', '/api/tenants', { token: t, body: { unit_id: units[7].id, full_name: 'X', phone: '0700000021', lease_start: `${monthStr}-01` }, expect: 400 })
await call('POST', '/api/tenants', { token: t, body: { unit_id: units[7].id, full_name: 'No Deposit Here', phone: '0700000021', lease_start: `${monthStr}-01` }, expect: 400 })
await call('POST', '/api/tenants', { token: t, body: { unit_id: units[7].id, full_name: 'Zero Deposit', phone: '0700000021', lease_start: `${monthStr}-01`, deposit_amount: 0 }, expect: 400 })
await call('PATCH', `/api/tenants/${A?.id}`, { token: t, body: { deposit_amount: 0 }, expect: 400 })
await call('POST', '/api/tenants', { token: t, body: { unit_id: units[7].id, full_name: 'Date Wrong', phone: '0700000021', lease_start: '1890-01-01' }, expect: 400 })
await call('POST', '/api/tenants', { token: t, body: { unit_id: units[7].id, full_name: 'Big Deposit', phone: '0700000021', lease_start: `${monthStr}-01`, deposit_amount: 99999999999 }, expect: 400 })
await call('POST', '/api/payments/manual', { token: t, body: { unit_id: uE.id, gross_amount: -5, month, year, payment_method: 'cash' }, expect: 400 })
await call('POST', '/api/billing/charges', { token: t, body: { tenant_id: A?.id, amount: 0, description: 'Zero' }, expect: 400 })

// ── Forgot password ─────────────────────────────────────────────────────────
await call('POST', '/api/auth/forgot-password', { body: { identifier: `nobody+${run}@example.com` }, expect: 404 })
{
  const f = (await call('POST', '/api/auth/forgot-password', { body: { identifier: email } }))?.data
  check(f?.phoneHint === '•••• 011', `code texted to the phone on the account (${f?.phoneHint})`)
  await call('POST', '/api/auth/forgot-password', { body: { identifier: email }, expect: 429 }) // wait a minute
  await call('POST', '/api/auth/reset-password', { body: { identifier: email, code: '000000', newPassword: 'NewPassword!234' }, expect: 400 })
  await call('POST', '/api/auth/reset-password', { body: { identifier: email, code: f?.devCode, newPassword: 'short' }, expect: 400 })
  if (f?.devCode) {
    await call('POST', '/api/auth/reset-password', { body: { identifier: email, code: f.devCode, newPassword: 'NewPassword!234' } })
    await call('POST', '/api/auth/reset-password', { body: { identifier: email, code: f.devCode, newPassword: 'Another!2345' }, expect: 400 }) // used up
    await call('POST', '/api/auth/login', { body: { email, password }, expect: 401 })
    password = 'NewPassword!234'
    t = (await call('POST', '/api/auth/login', { body: { email, password } }))?.data?.accessToken
  } else console.log('     (reset code not exposed on this server — reset step skipped)')
}

// ── Clean up ─────────────────────────────────────────────────────────────────
const agents = await call('GET', `/api/admin/agents?search=${encodeURIComponent(email)}`, { token: admin })
const mine = agents?.data?.find(a => a.email === email)
if (mine) await call('DELETE', `/api/admin/agents/${mine.agentId}`, { token: admin })
await call('POST', '/api/auth/login', { body: { email, password }, expect: 401 })
console.log(failures ? `${failures} FAILED` : 'ALL PASSED')
process.exit(failures ? 1 : 0)
