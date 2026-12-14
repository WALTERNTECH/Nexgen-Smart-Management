import { AppError } from '@middleware/errorHandler'

/**
 * Kenyan mobile numbers: +254 followed by 9 digits starting with 7 or 1.
 * Accepts the forms people actually type — 0712345678, 712345678,
 * 254712345678, +254 712 345 678 — and returns +254712345678.
 */
export function toKePhone(input: unknown): string | null {
  if (typeof input !== 'string') return null
  let d = input.replace(/\D/g, '')
  if (d.startsWith('254')) d = d.slice(3)
  else if (d.startsWith('0')) d = d.slice(1)
  if (!/^[71]\d{8}$/.test(d)) return null
  return `+254${d}`
}

/** Same as toKePhone but throws a 400 naming the field. */
export function requireKePhone(input: unknown, field = 'Phone number'): string {
  const phone = toKePhone(input)
  if (!phone) {
    throw new AppError(`${field} must be a Kenyan mobile number: +254 followed by 9 digits (7XXXXXXXX or 1XXXXXXXX)`, 400)
  }
  return phone
}

/** For Daraja: 2547XXXXXXXX without the plus. */
export function toMsisdn(input: string): string {
  const phone = toKePhone(input)
  return phone ? phone.slice(1) : input.replace(/\D/g, '')
}
