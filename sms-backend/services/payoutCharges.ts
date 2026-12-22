import { AppError } from '@middleware/errorHandler'
import { readSetting, writeSetting } from './settingsStore'

/**
 * Safaricom charges the paybill for every payout, out of the same Utility
 * account the payout comes from. That charge is deducted from what is sent,
 * so the payout and its charge together equal the agent's share.
 *
 * The admin enters Safaricom's tariff as bands ("up to KES X: charge Y"),
 * one table for bank payouts (BusinessPayBill) and one for M-Pesa numbers.
 */
export interface ChargeBand { upTo: number; charge: number }
export interface PayoutChargeSettings { bank: ChargeBand[]; mpesa: ChargeBand[] }
export type Channel = keyof PayoutChargeSettings

/** One M-Pesa payout at most; a larger share is sent in parts. */
export const MAX_PAYOUT = 250_000

const KEY = 'payout_charges'

function clean(input: unknown): ChargeBand[] {
  if (!Array.isArray(input)) return []
  return input
    .map((b) => ({ upTo: Math.round(Number((b as ChargeBand)?.upTo)), charge: Math.round(Number((b as ChargeBand)?.charge)) }))
    .filter((b) => b.upTo >= 1 && b.upTo <= MAX_PAYOUT && b.charge >= 0 && b.charge <= 5_000)
    .sort((a, b) => a.upTo - b.upTo)
    .filter((b, i, all) => i === 0 || all[i - 1].upTo !== b.upTo)
}

export async function chargeSettings(): Promise<PayoutChargeSettings> {
  const s = await readSetting<PayoutChargeSettings>(KEY)
  return { bank: clean(s.bank), mpesa: clean(s.mpesa) }
}

export async function saveChargeSettings(input: Record<string, unknown>, userId: string): Promise<PayoutChargeSettings> {
  for (const k of ['bank', 'mpesa'] as const) {
    if (input[k] !== undefined && !Array.isArray(input[k])) throw new AppError(`${k} must be a list of bands`, 400)
    const rows = (input[k] as unknown[] | undefined) ?? []
    if (rows.length > 40) throw new AppError('Up to 40 bands', 400)
    if (clean(rows).length !== rows.length) throw new AppError('Each band needs "up to" between 1 and 250,000 and a charge between 0 and 5,000, with no repeats', 400)
  }
  const next = { bank: clean(input.bank), mpesa: clean(input.mpesa) }
  await writeSetting(KEY, next, userId)
  return next
}

/** The band for an amount; past the last band, the last band's charge. */
export function bandCharge(bands: ChargeBand[], amount: number): number {
  if (!bands.length) return 0
  return (bands.find((b) => amount <= b.upTo) ?? bands[bands.length - 1]).charge
}

/**
 * Splits a gross amount into what is sent and Safaricom's charge on it.
 * The tariff goes by the amount sent, so the charge is looked up twice.
 */
export function splitCharge(bands: ChargeBand[], gross: number): { send: number; charge: number } {
  const first = bandCharge(bands, gross)
  const charge = Math.min(gross, bandCharge(bands, Math.max(1, gross - first)))
  return { send: gross - charge, charge }
}

/** "DebitPartyCharges" in Safaricom's result, e.g. "Business Pay Bill Charge|KES|52.00". */
export function reportedCharge(result: { ResultParameters?: { ResultParameter?: unknown } } | undefined): number | null {
  const v = result?.ResultParameters?.ResultParameter
  const list = (Array.isArray(v) ? v : v ? [v] : []) as Array<{ Key?: string; Value?: unknown }>
  const raw = list.find((x) => x?.Key === 'DebitPartyCharges')?.Value
  if (raw === undefined || raw === null || raw === '') return null
  const nums = String(raw).match(/\d+(?:\.\d+)?/g)
  if (!nums) return null
  const n = Number(nums[nums.length - 1])
  return Number.isFinite(n) && n >= 0 && n < 10_000 ? Math.round(n) : null
}
