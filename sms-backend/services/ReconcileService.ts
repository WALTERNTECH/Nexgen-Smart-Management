import { Op } from 'sequelize'
import { logger } from '@config/logger'
import { AppError } from '@middleware/errorHandler'
import { Payment, SuspensePayment, FeeSweep } from '@models/index'
import { paymentEngine } from './PaymentEngine'
import { mpesa } from './MpesaService'

/**
 * Checks the paybill's M-Pesa statement (the CSV exported from the M-Pesa
 * business portal) against what FPESA recorded.
 *
 * - Money in that FPESA never heard of (Safaricom's callback was lost, or the
 *   paybill URLs were not registered yet) is added, exactly as if the callback
 *   had arrived: matched to its unit by the account number, or held.
 * - Amounts that differ, reversals, and payouts that are waiting for an
 *   answer are listed for the admin.
 *
 * Running it twice changes nothing the second time: the M-Pesa receipt
 * number is the key.
 */
export interface StatementRow {
  receipt: string
  time: string | null
  details: string
  status: string
  paidIn: number
  withdrawn: number
  account: string | null
  otherParty: string | null
  linked: string | null
}

const HEADERS: Record<keyof StatementRow, RegExp> = {
  receipt: /^(receipt( no\.?| number)?|transaction id|trans(action)? ?id)$/i,
  time: /^(completion time|completed|transaction time|date)$/i,
  details: /^details|description$/i,
  status: /^(transaction status|status)$/i,
  paidIn: /^paid in$/i,
  withdrawn: /^withdrawn?$/i,
  account: /^(a\/c no\.?|account( no\.?| number| reference)?|bill ?ref( number)?)$/i,
  otherParty: /^(other party( info)?|opposite party|customer)$/i,
  linked: /^linked transaction id$/i,
}

/** Splits CSV text into rows, with quoted fields and commas inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const src = text.replace(/^﻿/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',' || ch === ';' || ch === '\t') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += ch
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  return rows.map(r => r.map(c => c.trim())).filter(r => r.some(Boolean))
}

const money = (v: string | undefined) => {
  const n = Number(String(v ?? '').replace(/[^0-9.-]/g, ''))
  return Number.isFinite(n) ? Math.abs(n) : 0
}

/** Statement times come as 16-12-2026 14:03:22, 2026-12-16 14:03:22 or 16/12/2026 2:03 PM: to M-Pesa's yyyyMMddHHmmss. */
export function toTransTime(v: string | null | undefined): string | null {
  const s = String(v ?? '').trim()
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i)
  let y: number, mo: number, d: number
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3] }
  else {
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i)
    if (!m) return null
    d = +m[1]; mo = +m[2]; y = +m[3]
  }
  let h = +m[4]
  if (m[7]) { const pm = /pm/i.test(m[7]); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0 }
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23) return null
  const p = (n: number) => String(n).padStart(2, '0')
  return `${y}${p(mo)}${p(d)}${p(h)}${m[5]}${m[6] ?? '00'}`
}

/** Finds the header line (statements start with a few lines about the account) and reads the rows. */
export function readStatement(text: string): StatementRow[] {
  const rows = parseCsv(text)
  const headerAt = rows.findIndex(r => r.some(c => HEADERS.receipt.test(c)) && r.some(c => HEADERS.paidIn.test(c) || HEADERS.withdrawn.test(c)))
  if (headerAt < 0) throw new AppError('This does not look like an M-Pesa statement: no "Receipt No." and "Paid In" columns were found', 400)
  const header = rows[headerAt]
  const col = (k: keyof StatementRow) => header.findIndex(c => HEADERS[k].test(c))
  const at = Object.fromEntries((Object.keys(HEADERS) as (keyof StatementRow)[]).map(k => [k, col(k)])) as Record<keyof StatementRow, number>
  const get = (r: string[], k: keyof StatementRow) => (at[k] >= 0 ? r[at[k]] ?? '' : '')
  return rows.slice(headerAt + 1)
    .map(r => ({
      receipt: get(r, 'receipt').toUpperCase().replace(/\s/g, ''),
      time: get(r, 'time') || null,
      details: get(r, 'details'),
      status: get(r, 'status') || 'Completed',
      paidIn: money(get(r, 'paidIn')),
      withdrawn: money(get(r, 'withdrawn')),
      account: get(r, 'account') || null,
      otherParty: get(r, 'otherParty') || null,
      linked: get(r, 'linked').toUpperCase() || null,
    }))
    .filter(r => /^[A-Z0-9]{8,20}$/.test(r.receipt))
}

/** "254712***678 - JANE W" → phone part and name part */
function party(v: string | null): { msisdn: string | null; name: string | null } {
  if (!v) return { msisdn: null, name: null }
  const [a, ...rest] = v.split(/\s+-\s+/)
  const isPhone = /^[0-9*]{9,15}$/.test(a.trim())
  return { msisdn: isPhone ? a.trim() : null, name: (isPhone ? rest.join(' - ') : v).trim().slice(0, 120) || null }
}

export type ReconcileLine = {
  receipt: string; amount: number; account: string | null; when: string | null
  result: 'recorded' | 'held' | 'other_business' | 'added' | 'would_add' | 'amount_differs' | 'reversed' | 'not_completed'
  note?: string
}

export class ReconcileService {
  async run(input: { csv?: unknown; apply?: unknown }, userId: string) {
    const csv = typeof input.csv === 'string' ? input.csv : ''
    if (csv.length < 20) throw new AppError('Choose the statement file (CSV) exported from the M-Pesa business portal', 400)
    const apply = input.apply === true
    const viaGateway = (await mpesa.config()).mode === 'gateway'
    const rows = readStatement(csv)
    if (!rows.length) throw new AppError('No transactions were found in this statement', 400)
    if (rows.length > 20000) throw new AppError('This statement is too long — export one month at a time', 400)

    const receipts = rows.map(r => r.receipt)
    const linked = rows.map(r => r.linked).filter(Boolean) as string[]
    const all = [...new Set([...receipts, ...linked])]
    const [payments, held, sweeps] = await Promise.all([
      Payment.findAll({ where: { [Op.or]: [{ mpesa_receipt: { [Op.in]: all } }, { payout_receipt: { [Op.in]: all } }] }, attributes: ['id', 'mpesa_receipt', 'payout_receipt', 'gross_amount', 'agent_amount', 'is_voided', 'payout_status'] }),
      SuspensePayment.findAll({ where: { trans_id: { [Op.in]: all } }, attributes: ['id', 'trans_id', 'amount', 'status'] }),
      FeeSweep.findAll({ where: { receipt: { [Op.in]: all } }, attributes: ['id', 'receipt'] }),
    ])
    const byReceipt = new Map(payments.filter(p => p.mpesa_receipt && !p.is_voided).map(p => [p.mpesa_receipt!, p]))
    const payoutReceipts = new Set(payments.map(p => p.payout_receipt).filter(Boolean) as string[])
    sweeps.forEach(s => s.receipt && payoutReceipts.add(s.receipt))
    const heldBy = new Map(held.map(h => [h.trans_id, h]))

    const lines: ReconcileLine[] = []
    const totals = { moneyIn: 0, moneyInCount: 0, recorded: 0, added: 0, missing: 0, held: 0, otherBusiness: 0, issues: 0 }

    for (const r of rows) {
      const isReversal = /revers/i.test(r.details)
      const done = /complete|success/i.test(r.status)
      if (isReversal) {
        // A reversal names the payment it undoes in Linked Transaction ID or in its details
        const original = r.linked ?? r.details.toUpperCase().match(/\b([A-Z0-9]{10})\b/)?.[1] ?? null
        const p = original ? byReceipt.get(original) : undefined
        if (p) {
          totals.issues++
          lines.push({ receipt: r.receipt, amount: r.withdrawn || r.paidIn, account: r.account, when: r.time, result: 'reversed',
            note: `Reverses ${original}, which FPESA recorded as rent (payout ${p.payout_status}). Void that payment and recover the payout from the agent if it was sent.` })
        }
        continue
      }
      if (!(r.paidIn > 0)) continue // money out: payouts and charges, handled below
      totals.moneyIn += r.paidIn
      totals.moneyInCount++
      if (!done) {
        lines.push({ receipt: r.receipt, amount: r.paidIn, account: r.account, when: r.time, result: 'not_completed', note: r.status })
        continue
      }
      const p = byReceipt.get(r.receipt)
      if (p && p.payout_status === 'none') {
        // Typed in by the agent, never confirmed: the statement proves it reached the paybill
        totals.missing++
        if (!apply) {
          lines.push({ receipt: r.receipt, amount: r.paidIn, account: r.account, when: r.time, result: 'would_add', note: 'The agent recorded it by hand; it will be confirmed as a paybill payment and paid out' })
          continue
        }
        const who = party(r.otherParty)
        if (viaGateway) {
          const c = await mpesa.claimReceipt({ receipt: r.receipt, account: r.account, amount: r.paidIn, msisdn: who.msisdn, payerName: who.name, transTime: toTransTime(r.time) }, { strict: false }).catch((e: Error) => ({ status: 'failed', note: e.message }))
          totals.added++
          lines.push({ receipt: r.receipt, amount: r.paidIn, account: r.account, when: r.time, result: 'added', note: c.status === 'failed' ? `FPESA Markets could not check it: ${c.note}` : 'Sent to FPESA Markets to confirm with Safaricom; it is confirmed and paid out within a minute' })
          continue
        }
        const out = await paymentEngine.recordMpesa({ source: 'paybill', transId: r.receipt, amount: r.paidIn, billRef: r.account, msisdn: who.msisdn, payerName: who.name, transTime: toTransTime(r.time), noForward: true })
        totals.added++
        lines.push({ receipt: r.receipt, amount: r.paidIn, account: r.account, when: r.time, result: 'added', note: out.payment ? 'Hand-entered payment confirmed — the agent will be paid out' : 'Held for an admin: the account belongs to another agent' })
        continue
      }
      if (p) {
        totals.recorded++
        if (Math.round(p.gross_amount) !== Math.round(r.paidIn)) {
          totals.issues++
          lines.push({ receipt: r.receipt, amount: r.paidIn, account: r.account, when: r.time, result: 'amount_differs', note: `FPESA has KES ${p.gross_amount}, the statement KES ${r.paidIn}` })
        }
        continue
      }
      const h = heldBy.get(r.receipt)
      if (h) {
        if (h.status === 'foreign') totals.otherBusiness++
        else if (h.status === 'open') totals.held++
        else totals.recorded++
        if (h.status !== 'assigned') lines.push({ receipt: r.receipt, amount: r.paidIn, account: r.account, when: r.time, result: h.status === 'foreign' ? 'other_business' : 'held' })
        continue
      }
      // Never reached FPESA
      totals.missing++
      if (!apply) {
        const m = await paymentEngine.resolveAccount(r.account)
        lines.push({ receipt: r.receipt, amount: r.paidIn, account: r.account, when: r.time, result: 'would_add',
          note: m.kind === 'unit' ? `Will be recorded on ${m.property!.name} ${m.unit!.unit_number}` : m.kind === 'property' ? `${m.property!.name}: the unit does not exist, so it will wait in Unmatched (or go to the tenant whose phone paid)` : 'Not an FPESA account: will be kept apart as another business’s' })
        continue
      }
      const who = party(r.otherParty)
      if (viaGateway) {
        // Through FPESA Markets: confirmed with Safaricom there first, then it arrives here
        const c = await mpesa.claimReceipt({ receipt: r.receipt, account: r.account, amount: r.paidIn, msisdn: who.msisdn, payerName: who.name, transTime: toTransTime(r.time) }, { strict: false }).catch((e: Error) => ({ status: 'failed', note: e.message }))
        totals.added++
        lines.push({ receipt: r.receipt, amount: r.paidIn, account: r.account, when: r.time, result: 'added', note: c.status === 'failed' ? `FPESA Markets could not check it: ${c.note}` : 'Sent to FPESA Markets to confirm with Safaricom; it appears on its unit within a minute' })
        continue
      }
      const { payment, suspense } = await paymentEngine.recordMpesa({
        source: 'paybill', transId: r.receipt, amount: r.paidIn, billRef: r.account,
        msisdn: who.msisdn, payerName: who.name, transTime: toTransTime(r.time), noForward: true,
      })
      totals.added++
      lines.push({ receipt: r.receipt, amount: r.paidIn, account: r.account, when: r.time, result: 'added',
        note: payment ? 'Recorded on its unit — the agent will be paid out' : suspense?.status === 'foreign' ? 'Kept apart as another business’s' : 'Waiting in Unmatched for a unit' })
    }

    // Payouts sent with no answer from Safaricom: does the statement show the money leaving?
    const waiting = await Payment.findAll({ where: { is_voided: false, payout_status: { [Op.in]: ['unconfirmed', 'processing'] } }, attributes: ['id', 'agent_amount', 'payout_last_attempt_at', 'mpesa_receipt'], limit: 500 })
    const outs = rows.filter(r => r.withdrawn > 0 && !/revers|charge/i.test(r.details) && !payoutReceipts.has(r.receipt))
    const payoutHints = waiting.map(p => {
      const match = outs.filter(o => Math.round(o.withdrawn) === Math.round(p.agent_amount))
      return { paymentId: p.id, rentReceipt: p.mpesa_receipt, amount: p.agent_amount, statementMatches: match.slice(0, 3).map(o => ({ receipt: o.receipt, when: o.time, details: o.details.slice(0, 80) })) }
    })

    if (apply) logger.info(`Statement reconciled by ${userId}: ${rows.length} rows, ${totals.added} added`)
    return {
      applied: apply,
      rows: rows.length,
      from: rows[rows.length - 1]?.time ?? null,
      to: rows[0]?.time ?? null,
      totals,
      lines: lines.slice(0, 1000),
      payoutHints,
    }
  }
}

export const reconcile = new ReconcileService()
