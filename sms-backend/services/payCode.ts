import crypto from 'crypto'
import { Op } from 'sequelize'
import { Property } from '@models/index'

/**
 * Every property has a 4-character pay code. A tenant pays to the platform
 * paybill with the account "<pay code><unit number>", e.g. "SU42A1", which
 * identifies the unit across all agents.
 */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ' // no I, L, O: they read as 1 and 0

function candidate(name: string, attempt: number): string {
  const letters = (name.toUpperCase().replace(/[^A-Z]/g, '').replace(/[ILO]/g, '') + 'XX').slice(0, 2)
  const pick = (n: number) => Array.from({ length: n }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('')
  const digits = String(crypto.randomInt(10, 100))
  // First attempts keep the name's initials; later ones are fully random
  return attempt < 6 ? `${letters}${digits}` : `${pick(2)}${digits}`
}

export async function newPayCode(name: string): Promise<string> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const code = candidate(name, attempt)
    const taken = await Property.count({ where: { pay_code: code } })
    if (!taken) return code
  }
  throw new Error('Could not allocate a property pay code')
}

export async function assignMissingPayCodes(): Promise<void> {
  const missing = await Property.findAll({ where: { pay_code: { [Op.is]: null } }, attributes: ['id', 'name'] })
  for (const p of missing) {
    await Property.update({ pay_code: await newPayCode(p.name) }, { where: { id: p.id } })
  }
}

/** Uppercase letters and digits only: "a 1" → "A1". */
export function normalizeRef(ref: string): string {
  return (ref ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export function accountFor(payCode: string | null | undefined, unitNumber: string): string {
  return `${payCode ?? ''}${normalizeRef(unitNumber)}`
}
